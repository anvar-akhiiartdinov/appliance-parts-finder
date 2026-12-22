# Appliance Parts Finder

A web app that helps appliance technicians find the right replacement part. A
computer-vision pipeline reads the numbered callouts on exploded-view parts diagrams
and turns them into clickable hotspots. Behind each hotspot is a Postgres catalog that
resolves superseded part numbers to the one you can still order, with price, stock and
a buy link. A chat assistant answers questions about the diagram on screen.

**Live demo:** https://appliance-parts-demo.appliance-helper.workers.dev, on a synthetic
catalog (access code on request). Everything in it (brands, models, parts, diagrams) is
invented by [`data/generator`](data/generator), so the repo runs end to end without any
third-party data.

## What it does

- **Find the model**: browse Brand → Model → Diagram, search a model number (look-alike
  characters such as 0/O and 1/I are forgiven), or photograph the rating plate and let a
  vision model read it.
- **Find the part**: click a callout on the diagram, or filter the parts list. Each part
  shows its current number (a replaced number resolves forward, and the old one is kept
  because it is what's stamped on the part in your hand), price, availability and a link.
- **Ask about it**: the assistant knows the parts on the diagram and the one selected,
  and says when a question needs information it doesn't have.

## How it works

```mermaid
flowchart LR
  subgraph offline["Offline (Python)"]
    gen["data/generator<br/>diagrams + catalog"] --> cv["cv/<br/>PaddleOCR + filter chain"]
    cv --> r2[("R2<br/>diagram + hotspot files")]
    gen --> seed["data/seed<br/>load_db.py"] --> pg[("Postgres (Neon)<br/>catalog")]
  end
  web["web/<br/>React SPA"] -- "/api/*" --> worker["worker/<br/>Cloudflare Worker (Hono)"]
  worker --> pg
  worker --> r2
  worker --> groq["Groq<br/>chat + plate reading"]
```

| Part | Stack | Where |
|---|---|---|
| Callout detection | PaddleOCR (PP-OCRv6), OpenCV, a heuristic filter chain | [`cv/`](cv) |
| Catalog | Postgres on Neon; recursive SQL for supersession | [`data/`](data), [`worker/src/db.ts`](worker/src/db.ts) |
| API + gateway | Cloudflare Workers, Hono, R2, KV, rate limiting | [`worker/`](worker) |
| Dashboard | React 19, Vite, TypeScript | [`web/`](web) |
| LLM | Groq: `gpt-oss-20b` for chat, a vision model for plates | [`worker/src/chat.ts`](worker/src/chat.ts), [`worker/src/scan.ts`](worker/src/scan.ts) |

## Results: callout detection

No detector is trained and nothing is annotated: PaddleOCR finds every text region on
the page, and a chain of filters (callout shape, a size band calibrated per page,
periodic-run and page-number rejection) keeps only the callout numbers. The whole
story, including the YOLO approach it replaced, is in [`cv/README.md`](cv/README.md).

| Test set | Callouts | Recall | Digit accuracy | Precision | F1 |
|---|---|---|---|---|---|
| Real manufacturer diagrams, 16 hand-reviewed pages (3 manufacturers) | 495 | 93.1% | 92.3% | 97.9% | **95.9%** |
| Synthetic diagrams, 32 pages, exact ground truth ([`data/`](data)) | 868 | 98.4% | 98.2% | 99.8% | **99.0%** |

Read the two rows differently. The real-diagram ground truth is pipeline output
corrected by a reviewer, which can flatter the score; those diagrams belong to their
manufacturers and are not in this repo. The synthetic ground truth is exact and
independent (the generator records where it drew every label), but the sheets are clean
renders, so that row shows the pipeline works end to end on data anyone can regenerate,
not that it is harder to fool. Its errors are the same kind the real diagrams show: 13 of
the 14 missed labels, and one of the two misreads, are two numbers printed side by side
that the OCR detector returns as a single region (`120 110`), which the filter chain then
rejects or reads as one number (`4` and `8` as `48`). In the demo, those 16 callouts are filled in from
the ground truth by [`data/seed/build_r2.py`](data/seed/build_r2.py); the two misread
hotspots are left in place, unmatched, as the real pipeline would leave them.

## Engineering notes

- **Supersession in SQL.** A callout points at the part printed on the diagram, which
  may have been replaced, possibly more than once. `fetchParts` walks the chain with a
  recursive CTE (bounded, so a cycle can't hang it) and returns the orderable number,
  keeping the old one for display.
- **Grounded chat.** The browser sends only which model, diagram and callout are on
  screen; the Worker reads those parts from Postgres and builds the system prompt
  itself. Client `system` messages are dropped and client turns are capped in number
  and length, so the endpoint can't be used as a general LLM relay.
- **Access and cost controls.** Every API route sits behind a shared access code,
  exchanged for an HMAC-signed, HttpOnly session cookie; rotating the code signs every
  device out. Wrong codes are slowed down and rate-limited per IP. The demo caps chat
  and plate scans per session per day in KV and turns web search off. Data responses
  are `Cache-Control: private`.
- **One codebase, two deployments.** `worker/wrangler.toml` defines the public demo
  (synthetic catalog, caps on) and a private deployment on real data; only bindings
  and secrets differ.
- **Plate scanning without an SSRF.** `/api/scan` accepts only base64 image data URLs,
  checks the file signature and size before decoding, and returns candidate strings;
  the fuzzy match against the catalog runs in the browser.

## Repo layout

```
web/      React dashboard
worker/   Cloudflare Worker: API, access gate, caps (vitest)
cv/       callout detection pipeline and its evaluation
data/     schema, ingest, synthetic catalog generator (pytest), seed scripts
```

## Run it locally

Needs Node 24, Python 3.12 with Poetry, and Docker.

```sh
docker compose up -d                                   # Postgres + a Neon HTTP proxy

cd data && poetry install --with dev
DATABASE_URL=postgres://postgres:postgres@localhost:5432/main \
  poetry run python seed/load_db.py --schema           # tables + synthetic catalog
./seed/load_r2.sh --local                              # diagrams into the local bucket

cd ../web && npm install && npm run build
cd ../worker && npm install && cp .dev.vars.example .dev.vars
npx wrangler dev                                       # http://localhost:8787, code LOCAL-DEV01
```

For live reload on the frontend, also run `npm run dev` in `web/` and open
http://localhost:5173. Chat and plate scanning need a `GROQ_API_KEY` in
`worker/.dev.vars`; everything else works without one.

To regenerate the synthetic catalog or re-run detection, see
[`data/README.md`](data/README.md).

## Deploy

```sh
cd web && npm run build && cd ../worker
npx wrangler secret put ACCESS_CODE --env demo         # also SESSION_SECRET, DATABASE_URL, GROQ_API_KEY
npx wrangler deploy --env demo
```

The demo also needs its R2 bucket (`npx wrangler r2 bucket create appliance-parts-demo`,
then `data/seed/load_r2.sh --remote`), a KV namespace for the caps (its id goes in
`wrangler.toml`), and a Postgres database loaded with `data/seed/load_db.py`.

## License

All rights reserved; see [LICENSE](LICENSE). The code is published to be read.
