# worker: the API

A Cloudflare Worker (Hono) that serves the built SPA from `../web/dist` and the API:

| Route | What it does |
|---|---|
| `POST /api/auth/redeem` · `GET /api/auth/me` · `POST /api/auth/logout` | access code → signed 30-day session cookie |
| `GET /api/index` | Brand → Model → Diagram tree and a flat model index |
| `GET /api/diagrams/:id` | parts (supersession resolved in SQL) joined with hotspot positions from R2 |
| `GET /api/diagrams/:id/image` | the diagram image |
| `POST /api/chat` | streaming chat on Groq; the system prompt is built here from the diagram's parts |
| `POST /api/scan` | rating-plate photo → model-number candidates (Groq vision) |
| `GET /api/search` | Brave web search for the chat (off in the demo) |

Every `/api/*` route except the auth routes needs a session; without the secrets
it fails closed with 503. Code attempts are rate-limited per IP, and in the demo
chat and scans have a daily cap per session (KV). Data responses are
`Cache-Control: private`.

| File | |
|---|---|
| `src/index.ts` | routes, the access gate, caps |
| `src/session.ts` | cookie signing; rotating `ACCESS_CODE` signs every device out |
| `src/db.ts` | Postgres over Neon's HTTP driver; the recursive supersession query |
| `src/prompt.ts` | the chat system prompt |
| `src/chat.ts`, `src/scan.ts` | Groq streaming and plate reading |
| `src/r2.ts`, `src/keys.ts` | locate a diagram's objects in the bucket |

Copy `.dev.vars.example` to `.dev.vars` once, then:

```sh
npm install
npm test
npm run typecheck
npx wrangler dev
```

The tests run on vitest, with Groq and Brave stubbed. `wrangler dev` serves :8787 and uses
docker compose's Postgres.

`wrangler.toml` holds three configurations (local, `demo`, `private`). Local setup is in
`../README.md`.

## Deploy

Always pass `--env`. From this folder:

```sh
(cd ../web && npm run build)
npx wrangler secret put ACCESS_CODE --env demo
npx wrangler deploy --env demo
```

Set `SESSION_SECRET`, `DATABASE_URL` and `GROQ_API_KEY` the same way as `ACCESS_CODE`.

The demo also needs its R2 bucket (`npx wrangler r2 bucket create appliance-parts-demo`,
then `../data/seed/load_r2.sh --remote`), a KV namespace for the caps (its id goes in
`wrangler.toml`), and a Postgres database loaded with `../data/seed/load_db.py`.
