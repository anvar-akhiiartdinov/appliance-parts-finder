// Access-code sessions: one shared code (the ACCESS_CODE secret), redeemed once
// per device for a signed cookie.
//
// The cookie is HMAC-signed with SESSION_SECRET, so checking it costs no
// database call. It also carries `cv`, an HMAC of the current access code:
// rotating ACCESS_CODE changes that value, which signs every device out without
// touching SESSION_SECRET. Keyed with SESSION_SECRET rather than a bare hash,
// so a leaked cookie gives nothing to brute-force the code against offline.
//
// A cookie rather than a bearer token because <img> requests for diagram images
// cannot send headers.

import type { Context } from 'hono';
import { deleteCookie, getSignedCookie, setSignedCookie } from 'hono/cookie';

export const SESSION_COOKIE = 'parts_session';
const SESSION_DAYS = 30;

export interface AuthEnv {
  ACCESS_CODE?: string;
  SESSION_SECRET?: string;
}

interface SessionPayload {
  /** Random per redeem; the daily chat/scan caps count against it. */
  sid: string;
  /** Code version: hex HMAC of the access code it was redeemed with. */
  cv: string;
  /** Unix seconds. */
  exp: number;
}

/** Case and separators don't matter: "abcde fghjk" redeems XXXXX-XXXXX. */
export function normalizeCode(code: string): string {
  return code.toUpperCase().replace(/[^A-Z0-9]/g, '');
}

async function hmac(secret: string, message: string): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  return new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(message)));
}

function toHex(bytes: Uint8Array): string {
  return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function codeVersion(env: Required<AuthEnv>): Promise<string> {
  return toHex(await hmac(env.SESSION_SECRET, `cv:${normalizeCode(env.ACCESS_CODE)}`)).slice(0, 16);
}

/** Both secrets present and non-trivial. Every gate fails closed without them. */
export function authConfigured(env: AuthEnv): env is Required<AuthEnv> {
  return normalizeCode(env.ACCESS_CODE ?? '').length >= 8 && (env.SESSION_SECRET ?? '').length >= 32;
}

/**
 * Constant-time check of a submitted code. Both sides are HMACed first, so the
 * comparison always runs over two 32-byte digests regardless of input length.
 */
export async function codeMatches(env: Required<AuthEnv>, submitted: string): Promise<boolean> {
  const [a, b] = await Promise.all([
    hmac(env.SESSION_SECRET, `code:${normalizeCode(submitted)}`),
    hmac(env.SESSION_SECRET, `code:${normalizeCode(env.ACCESS_CODE)}`),
  ]);
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

/**
 * Secure only over https: browsers refuse a Secure cookie on plain-http hosts
 * other than localhost, and test clients refuse it on localhost too.
 * Production is always https.
 */
function cookieSecurity(c: Context) {
  return { path: '/', secure: new URL(c.req.url).protocol === 'https:' };
}

/** The session id of a valid cookie, or null. */
export async function readSession(c: Context, env: Required<AuthEnv>): Promise<string | null> {
  const raw = await getSignedCookie(c, env.SESSION_SECRET, SESSION_COOKIE);
  if (!raw) return null;
  try {
    const p = JSON.parse(raw) as Partial<SessionPayload>;
    if (typeof p.sid !== 'string' || typeof p.cv !== 'string' || typeof p.exp !== 'number') return null;
    if (p.exp * 1000 < Date.now()) return null;
    return p.cv === (await codeVersion(env)) ? p.sid : null;
  } catch {
    return null;
  }
}

export async function writeSession(c: Context, env: Required<AuthEnv>): Promise<void> {
  const payload: SessionPayload = {
    sid: crypto.randomUUID(),
    cv: await codeVersion(env),
    exp: Math.floor(Date.now() / 1000) + SESSION_DAYS * 86400,
  };
  await setSignedCookie(c, SESSION_COOKIE, JSON.stringify(payload), env.SESSION_SECRET, {
    ...cookieSecurity(c),
    httpOnly: true,
    sameSite: 'Lax',
    maxAge: SESSION_DAYS * 86400,
  });
}

export function clearSession(c: Context): void {
  deleteCookie(c, SESSION_COOKIE, cookieSecurity(c));
}
