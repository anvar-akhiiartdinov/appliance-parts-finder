// Access-code session. The Worker keeps the session in an HttpOnly cookie, so
// the browser never sees a token: it only asks whether it is signed in.

/** Fired when an API call comes back 401 mid-session (e.g. the code was rotated). */
export const SESSION_EXPIRED = 'parts:session-expired';

export function notifyIfExpired(res: Response): void {
  if (res.status === 401) window.dispatchEvent(new Event(SESSION_EXPIRED));
}

export async function isSignedIn(): Promise<boolean> {
  const res = await fetch('/api/auth/me');
  if (res.status === 401) return false;
  if (!res.ok) {
    const detail = await res.json().catch(() => null);
    throw new Error(detail?.error ?? `Could not check access (${res.status})`);
  }
  return true;
}

export async function redeem(code: string): Promise<void> {
  const res = await fetch('/api/auth/redeem', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code }),
  });
  if (!res.ok) {
    const detail = await res.json().catch(() => null);
    throw new Error(detail?.error ?? `Sign-in failed (${res.status})`);
  }
}
