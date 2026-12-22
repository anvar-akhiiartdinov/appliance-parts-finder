// Appliance Parts Dashboard API.
//
// One Worker serves both this API and the built SPA (see [assets] in
// wrangler.toml), so the frontend calls relative /api/* paths — no API base
// URL to configure and no CORS.
//
// Data sources: Postgres for parts/prices/hierarchy, R2 for callout
// coordinates and diagram images.

import { Hono } from 'hono';
import { connect, fetchDiagramMeta, fetchIndexRows, fetchModel, fetchParts, type PartRow, type Sql } from './db';
import { buildCallouts } from './callouts';
import { readDiagramImage, readHotspots, resolveDiagramKey } from './r2';
import { brandKey, brandLabel } from './keys';
import { DEFAULT_GROQ_MODEL, streamGroq, type ChatMessage } from './chat';
import { DEFAULT_GROQ_VISION_MODEL, readPlate } from './scan';
import { base64ByteLength, isImageSignature, sniffContentType } from './image';
import { authConfigured, clearSession, codeMatches, readSession, writeSession } from './session';
import { buildSystemPrompt, type PromptContext } from './prompt';

interface Env {
  ASSETS: Fetcher;
  BUCKET: R2Bucket;
  DATABASE_URL: string;
  SEARCH_API_KEY?: string;
  GROQ_API_KEY?: string;
  GROQ_MODEL?: string;
  GROQ_VISION_MODEL?: string;
  /** The shared access code (XXXXX-XXXXX). Rotating it signs every device out. */
  ACCESS_CODE?: string;
  /** Signs the session cookie; at least 32 characters. */
  SESSION_SECRET?: string;
  /** Whose listings to show: retailer_listings.retailer. Required. */
  RETAILER?: string;
  /** Local development only: the Neon HTTP proxy in front of docker Postgres. */
  NEON_HTTP_ENDPOINT?: string;
  /** "false" turns /api/search off and drops the search tool from chat. */
  SEARCH_ENABLED?: string;
  /** Per-session daily caps, enforced only where the USAGE namespace is bound. */
  CHAT_DAILY_CAP?: string;
  SCAN_DAILY_CAP?: string;
  USAGE?: KVNamespace;
  /** Limits code attempts per IP, where bound. */
  AUTH_LIMITER?: RateLimit;
}

const app = new Hono<{ Bindings: Env; Variables: { sid: string } }>();

const db = (env: Env) => connect(env.DATABASE_URL, env.NEON_HTTP_ENDPOINT);
const searchEnabled = (env: Env) => env.SEARCH_ENABLED !== 'false';

/**
 * Counts one use of `kind` against the session's daily cap; true when the cap
 * is already reached. A no-op without the USAGE namespace or a cap value, which
 * is how the private deployment runs uncapped. KV is eventually consistent, so
 * a burst can overshoot by a few; good enough for a cost guard.
 */
async function overDailyCap(env: Env, sid: string, kind: 'chat' | 'scan'): Promise<boolean> {
  const cap = Number(kind === 'chat' ? env.CHAT_DAILY_CAP : env.SCAN_DAILY_CAP);
  if (!env.USAGE || !Number.isFinite(cap) || cap <= 0) return false;
  const key = `cap:${sid}:${new Date().toISOString().slice(0, 10)}:${kind}`;
  const used = Number((await env.USAGE.get(key)) ?? 0);
  if (used >= cap) return true;
  await env.USAGE.put(key, String(used + 1), { expirationTtl: 2 * 86400 });
  return false;
}

// Every data response sits behind the access code, so only the signed-in
// browser may cache it; never a shared cache.
const DATA_CACHE = 'private, max-age=300';
const IMAGE_CACHE = 'private, max-age=86400';

/** A wrong code waits this long before the 401, to slow down guessing. */
const FAILED_CODE_DELAY_MS = 1000;

/**
 * Access gate. The login page and the JS bundle are static assets served
 * before this Worker runs, so they load for anyone; every /api/* route except
 * the three auth routes needs a valid session cookie. Fails closed when the
 * secrets are missing.
 */
app.use('/api/*', async (c, next) => {
  if (c.req.path.startsWith('/api/auth/')) return next();
  const env = c.env;
  if (!authConfigured(env) || !env.RETAILER) return c.json({ error: 'Access is not configured' }, 503);
  const sid = await readSession(c, env);
  if (!sid) return c.json({ error: 'Enter the access code to continue' }, 401);
  c.set('sid', sid);
  return next();
});

/** Trades the access code for a 30-day session cookie. */
app.post('/api/auth/redeem', async (c) => {
  const env = c.env;
  c.header('Cache-Control', 'no-store');
  if (!authConfigured(env)) return c.json({ error: 'Access is not configured' }, 503);

  let code: unknown;
  try {
    ({ code } = await c.req.json<{ code?: unknown }>());
  } catch {
    return c.json({ error: 'Body must be JSON' }, 400);
  }
  if (typeof code !== 'string' || !code.trim() || code.length > 64) {
    return c.json({ error: 'code must be a non-empty string' }, 400);
  }

  if (env.AUTH_LIMITER) {
    const { success } = await env.AUTH_LIMITER.limit({ key: c.req.header('cf-connecting-ip') ?? 'unknown' });
    if (!success) return c.json({ error: 'Too many attempts. Wait a minute and try again.' }, 429);
  }

  if (!(await codeMatches(env, code))) {
    await new Promise((resolve) => setTimeout(resolve, FAILED_CODE_DELAY_MS));
    return c.json({ error: "That code isn't valid." }, 401);
  }

  await writeSession(c, env);
  return c.json({ ok: true });
});

app.get('/api/auth/me', async (c) => {
  const env = c.env;
  c.header('Cache-Control', 'no-store');
  if (!authConfigured(env)) return c.json({ error: 'Access is not configured' }, 503);
  return (await readSession(c, env)) ? c.json({ ok: true }) : c.json({ error: 'Not signed in' }, 401);
});

app.post('/api/auth/logout', (c) => {
  clearSession(c);
  return c.body(null, 204);
});

/**
 * Navigation tree: Brand -> Model -> Diagram, plus a flat model index for the
 * search box. Deliberately carries no callouts — those are fetched per diagram
 * so this response stays small.
 *
 * Brands are folded by brandKey(), which collapses the 'Whirlpool compact' and
 * 'Whirlpool electric' rows (appliance type that leaked into the scraped CSV's
 * brand column) into a single Whirlpool entry.
 */
app.get('/api/index', async (c) => {
  const sql = db(c.env);
  const rows = await fetchIndexRows(sql);

  const brands = new Map<
    string,
    { key: string; label: string; models: Map<number, { key: string; model_number: string; brand: string; diagrams: { diagram_id: string; page_name: string }[] }> }
  >();

  for (const row of rows) {
    const bKey = brandKey(row.brand_name);
    let brand = brands.get(bKey);
    if (!brand) {
      brand = { key: bKey, label: brandLabel(row.brand_name), models: new Map() };
      brands.set(bKey, brand);
    }

    let model = brand.models.get(row.model_id);
    if (!model) {
      model = {
        key: String(row.model_id),
        model_number: row.model_number,
        brand: brand.label,
        diagrams: [],
      };
      brand.models.set(row.model_id, model);
    }

    // LEFT JOIN: a model with no diagrams yields a single null-diagram row.
    if (row.diagram_id) {
      model.diagrams.push({ diagram_id: row.diagram_id, page_name: row.page_name ?? row.diagram_id });
    }
  }

  const brandList = [...brands.values()].map((b) => ({
    key: b.key,
    label: b.label,
    models: [...b.models.values()],
  }));

  const modelIndex = brandList.flatMap((b) =>
    b.models.map((m) => ({
      model_number: m.model_number,
      brandKey: b.key,
      brandLabel: b.label,
      modelKey: m.key,
    })),
  );

  c.header('Cache-Control', DATA_CACHE);
  return c.json({ generatedAt: new Date().toISOString(), brands: brandList, modelIndex });
});

/** One diagram: parts from Postgres joined with hotspot positions from R2. */
app.get('/api/diagrams/:id', async (c) => {
  const id = c.req.param('id');
  const sql = db(c.env);

  const meta = await fetchDiagramMeta(sql, id);
  if (!meta) return c.json({ error: `Unknown diagram ${id}` }, 404);

  const key = await resolveDiagramKey(c.env.BUCKET, meta.brand_name, meta.model_number, id);

  // Parts and hotspots are independent reads; overlap them.
  const [parts, hotspots] = await Promise.all([
    fetchParts(sql, id, c.env.RETAILER!),
    key ? readHotspots(c.env.BUCKET, key) : Promise.resolve([]),
  ]);

  c.header('Cache-Control', DATA_CACHE);
  return c.json({
    diagram_id: id,
    page_name: meta.page_name ?? id,
    model_number: meta.model_number,
    // 17 of 409 diagrams have no R2 artifacts (the OCR pipeline never processed
    // them). The UI still renders their parts table; it just has no image and
    // no clickable overlay.
    has_image: key !== null,
    image: key ? `/api/diagrams/${encodeURIComponent(id)}/image` : null,
    callouts: buildCallouts(parts, hotspots),
  });
});

/**
 * The diagram image, extracted from the data URI inlined in the generated
 * HTML. This is the source diagram the hotspot percentages were computed
 * against — deliberately NOT the .overlay.png sitting beside it, which is the
 * OCR review artifact with reject boxes drawn on it.
 */
app.get('/api/diagrams/:id/image', async (c) => {
  const id = c.req.param('id');
  const sql = db(c.env);

  const meta = await fetchDiagramMeta(sql, id);
  if (!meta) return c.notFound();

  const key = await resolveDiagramKey(c.env.BUCKET, meta.brand_name, meta.model_number, id);
  if (!key) return c.notFound();

  const image = await readDiagramImage(c.env.BUCKET, key);
  if (!image) return c.notFound();

  return new Response(image.bytes, {
    headers: { 'Content-Type': image.contentType, 'Cache-Control': IMAGE_CACHE },
  });
});

/**
 * Brave web search proxy, moved here from the searchApiPlugin in
 * dashboard/vite.config.ts. That plugin is dev-server middleware and does not
 * exist in a production build, so this route is what makes src/lib/search.ts
 * work once deployed. The key stays server-side either way.
 */
app.get('/api/search', async (c) => {
  if (!searchEnabled(c.env)) return c.json({ error: 'Web search is turned off here' }, 404);
  const query = c.req.query('q');
  if (!query) return c.json({ error: 'Missing q parameter' }, 400);
  if (!c.env.SEARCH_API_KEY) return c.json({ error: 'SEARCH_API_KEY is not configured' }, 500);

  try {
    const res = await fetch(
      `https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(query)}&count=5`,
      { headers: { Accept: 'application/json', 'X-Subscription-Token': c.env.SEARCH_API_KEY } },
    );
    if (!res.ok) return c.json({ error: `Search provider returned ${res.status}` }, 502);

    const data = (await res.json()) as {
      web?: { results?: { title: string; url: string; description: string }[] };
    };
    const results = (data.web?.results ?? []).slice(0, 5).map((r) => ({
      title: r.title,
      url: r.url,
      description: r.description,
    }));
    return c.json({ results });
  } catch (err) {
    return c.json({ error: err instanceof Error ? err.message : 'Search request failed' }, 502);
  }
});

/** Bounds on what a client can put in front of the model per request. */
const MAX_CHAT_TURNS = 40;
const MAX_TURN_CHARS = 8000;
const CALLOUT_NUMBER = /^[A-Za-z0-9-]{1,16}$/;

interface ChatContext {
  model_key?: unknown;
  diagram_id?: unknown;
  callout?: unknown;
}

/** Only user and assistant turns are taken from the client; never `system`. */
function clientTurns(raw: unknown): ChatMessage[] | null {
  if (!Array.isArray(raw)) return null;
  const turns: ChatMessage[] = [];
  for (const m of raw as { role?: unknown; content?: unknown }[]) {
    if (!m || (m.role !== 'user' && m.role !== 'assistant') || typeof m.content !== 'string') continue;
    turns.push({ role: m.role, content: m.content.slice(0, MAX_TURN_CHARS) });
  }
  return turns.length ? turns.slice(-MAX_CHAT_TURNS) : null;
}

/** What is on screen, read from Postgres rather than trusted from the client. */
async function promptContext(sql: Sql, retailer: string, ctx: ChatContext | undefined): Promise<PromptContext> {
  const diagramId = typeof ctx?.diagram_id === 'string' ? ctx.diagram_id : null;
  const calloutNo = typeof ctx?.callout === 'string' && CALLOUT_NUMBER.test(ctx.callout) ? ctx.callout : null;

  if (diagramId) {
    const meta = await fetchDiagramMeta(sql, diagramId);
    if (meta) {
      const parts = await fetchParts(sql, diagramId, retailer);
      // A callout the OCR placed but no part row matches is still worth naming.
      const unmatched: PartRow | null = calloutNo
        ? { callout_number: calloutNo, part_number: '', replaced_part_number: null, title: null, price: null, availability_status: null, part_url: null }
        : null;
      return {
        model: { brand: brandLabel(meta.brand_name), model_number: meta.model_number },
        diagram: { page_name: meta.page_name ?? diagramId, parts },
        callout: calloutNo ? (parts.find((p) => p.callout_number === calloutNo) ?? unmatched) : null,
      };
    }
  }

  const modelKey = typeof ctx?.model_key === 'string' && /^\d{1,9}$/.test(ctx.model_key) ? Number(ctx.model_key) : null;
  if (modelKey !== null) {
    const model = await fetchModel(sql, modelKey);
    if (model) {
      return { model: { brand: brandLabel(model.brand_name), model_number: model.model_number }, diagram: null, callout: null };
    }
  }

  return { model: null, diagram: null, callout: null };
}

/**
 * Chat inference, proxied to Groq so the API key stays server-side.
 *
 * The client sends which model/diagram/callout is on screen plus its user and
 * assistant turns; the system prompt is built here (prompt.ts). Responds with
 * NDJSON token frames; see chat.ts for the framing.
 */
app.post('/api/chat', async (c) => {
  if (!c.env.GROQ_API_KEY) return c.json({ error: 'GROQ_API_KEY is not configured' }, 500);

  let body: { context?: ChatContext; messages?: unknown } | null;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: 'Body must be JSON' }, 400);
  }

  const turns = clientTurns(body?.messages);
  if (!turns) return c.json({ error: 'messages must be a non-empty array of user/assistant turns' }, 400);

  if (await overDailyCap(c.env, c.get('sid'), 'chat')) {
    return c.json({ error: 'The daily chat limit for this demo is reached. Try again tomorrow.' }, 429);
  }

  try {
    const webSearch = searchEnabled(c.env);
    const context = await promptContext(db(c.env), c.env.RETAILER!, body?.context);
    // chat.ts pins the model; the client controls only its own turns.
    return await streamGroq(
      c.env.GROQ_API_KEY,
      [{ role: 'system', content: buildSystemPrompt(context, webSearch) }, ...turns],
      c.req.raw.signal,
      c.env.GROQ_MODEL || DEFAULT_GROQ_MODEL,
      webSearch,
    );
  } catch (err) {
    return c.json({ error: err instanceof Error ? err.message : 'Chat request failed' }, 502);
  }
});

/**
 * Only base64 data URLs, and only the four types the signature check can vouch
 * for. A remote https:// URL is deliberately not accepted: Groq fetches
 * whatever it is given, so taking a URL from the client would make this
 * endpoint an SSRF proxy pointed at anything on the internet.
 */
const IMAGE_DATA_URL = /^data:image\/(png|jpe?g|webp|avif);base64,([A-Za-z0-9+/]+={0,2})$/;

/**
 * 4MB decoded. Groq's own ceiling is 20MB for the whole request, but the client
 * downscales to ~1600px at q0.8, which lands under 500KB. Anything an order of
 * magnitude over that is not a photo this feature took.
 */
const MAX_IMAGE_BYTES = 4 * 1024 * 1024;

/**
 * Reads a model number off a photo of an appliance's rating plate.
 *
 * Returns candidate *strings*, not catalogue hits: the whole model index is
 * already in the browser from /api/index, so the fuzzy match runs there
 * (lib/modelMatch.ts) and this route stays a pure OCR proxy.
 *
 * An empty candidates array is a 200, not an error — "I looked and found
 * nothing legible" is a result the confirm UI renders. Only a genuine upstream
 * failure is a 502.
 *
 * The photo is held in memory for the length of the request and is never
 * written to R2.
 */
app.post('/api/scan', async (c) => {
  if (!c.env.GROQ_API_KEY) return c.json({ error: 'GROQ_API_KEY is not configured' }, 500);

  let image: string;
  try {
    ({ image } = await c.req.json<{ image: string }>());
  } catch {
    return c.json({ error: 'Body must be JSON' }, 400);
  }

  if (typeof image !== 'string' || !image) {
    return c.json({ error: 'image must be a base64 image data URL' }, 400);
  }

  const match = IMAGE_DATA_URL.exec(image);
  if (!match) return c.json({ error: 'image must be a base64 image data URL' }, 400);

  const [, declared, base64] = match;

  // Checked before the decode, not after: decoding first to measure would let
  // an oversized body allocate its full size in the isolate before being
  // rejected, which is the thing this cap exists to prevent.
  if (base64ByteLength(base64) > MAX_IMAGE_BYTES) {
    return c.json({ error: 'Image is larger than the 4 MB limit' }, 413);
  }

  // The header alone is enough: 32 base64 characters decode to 24 bytes, well
  // past the furthest signature this checks (ftypavif ends at byte 12).
  // Decoding the whole payload to inspect four bytes would double the memory.
  const header = Uint8Array.from(atob(base64.slice(0, 32)), (ch) => ch.charCodeAt(0));
  if (!isImageSignature(header)) {
    return c.json({ error: 'image is not a recognisable PNG, JPEG, WebP or AVIF' }, 400);
  }

  if (await overDailyCap(c.env, c.get('sid'), 'scan')) {
    return c.json({ error: 'The daily scan limit for this demo is reached. Try again tomorrow.' }, 429);
  }

  try {
    // The declared type is replaced by the sniffed one for the same reason
    // r2.ts sniffs: a declared type is a claim, and Groq rejects a mislabelled
    // payload with an opaque 400.
    const reading = await readPlate(
      c.env.GROQ_API_KEY,
      `data:${sniffContentType(header, declared)};base64,${base64}`,
      c.req.raw.signal,
      c.env.GROQ_VISION_MODEL || DEFAULT_GROQ_VISION_MODEL,
    );
    c.header('Cache-Control', 'no-store');
    return c.json(reading);
  } catch (err) {
    return c.json({ error: err instanceof Error ? err.message : 'Scan request failed' }, 502);
  }
});

// Anything that is not an API route is the SPA's. Without this, Hono answers
// unmatched paths with its own 404 before the asset handler's
// single-page-application fallback can serve index.html.
app.all('*', (c) => {
  if (c.req.path.startsWith('/api/')) return c.json({ error: 'Not found' }, 404);
  return c.env.ASSETS.fetch(c.req.raw);
});

app.onError((err, c) => {
  console.error(err);
  return c.json({ error: err.message }, 500);
});

export default app;
