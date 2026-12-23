# Appliance Parts Finder

A web app that helps appliance technicians find the right replacement part. A
computer-vision pipeline reads the numbered callouts on exploded-view parts diagrams
and turns them into clickable hotspots. Each hotspot shows the part's current number,
price, stock and a buy link, from a Postgres catalog. A chat assistant answers questions
about the diagram on screen.

**Live demo:** https://appliance-parts-demo.appliance-helper.workers.dev, on a synthetic
catalog. For an access code, email anvar.akhi@fixappai.dev.

Everything in the catalog (brands, models, parts, diagrams) is invented by
[`data/generator`](data/generator), so the repo runs end to end without any third-party
data.

## What it does

- **Find the model**: browse Brand → Model → Diagram, search a model number (look-alike
  characters such as 0/O and 1/I are forgiven), or photograph the rating plate and let a
  vision model read it.
- **Find the part**: click a callout on the diagram, or filter the parts list. If a part
  has been replaced, you see both numbers: the current one, and the old one that's
  stamped on the part in your hand.
- **Ask about it**: the assistant knows the parts on the diagram and the one selected,
  and is told to say when a question needs information it doesn't have.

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
| Catalog | Postgres on Neon, a synthetic catalog generator, seed scripts | [`data/`](data) |
| API | Cloudflare Workers, Hono, R2, KV, rate limiting | [`worker/`](worker) |
| Dashboard | React 19, Vite, TypeScript | [`web/`](web) |
| LLM | Groq: `gpt-oss-20b` for chat, a vision model for plates | [`worker/src/chat.ts`](worker/src/chat.ts), [`worker/src/scan.ts`](worker/src/scan.ts) |

## Results: callout detection

No detector is trained and nothing is annotated: PaddleOCR finds the text on the page,
and a chain of filters (callout shape, a size band calibrated per page, periodic-run and
page-number rejection) keeps only the callout numbers. [`cv/README.md`](cv/README.md)
describes the filters, their thresholds and the YOLO approach this replaced.

| Test set | Callouts | Detection recall | Read correctly | Precision | F1 |
|---|---|---|---|---|---|
| Real manufacturer diagrams, 16 hand-reviewed pages (3 manufacturers) | 495 | 93.1% | 92.3% | 97.9% | **95.0%** |
| Synthetic diagrams, 32 pages, exact ground truth ([`data/`](data)) | 868 | 98.4% | 98.2% | 99.8% | **99.0%** |

Detection recall counts a callout as found whatever number was read. "Read correctly"
also requires the right number, and F1 combines it with precision.

The real-diagram ground truth is pipeline output corrected by a reviewer, which can
flatter the score. Those diagrams belong to their manufacturers and are not in this repo.

The synthetic ground truth is exact and independent (the generator records where it drew
every label), and anyone can regenerate it. But the sheets are clean renders, so that
score says little about poor scans.

Most of the synthetic errors come from two numbers printed side by side, which the OCR
returns as one region; the real diagrams show the same problem. It accounts for 13 of
the 14 missed labels (the filters reject a region read as `120 110`) and one of the two
misreads (`4` and `8` came back as `48`).

The demo shows all 868 callouts, but the detector only got 852 of them right.
[`data/seed/build_r2.py`](data/seed/build_r2.py) fills in the other 16 from the ground
truth. The two misread hotspots are also left in, unmatched, as the real pipeline would
leave them.

## Engineering notes

- **Replaced part numbers.** A callout points at the part printed on the diagram, which
  may have been replaced, sometimes more than once. `fetchParts` in
  [`worker/src/db.ts`](worker/src/db.ts) follows the chain with a recursive CTE, capped
  at 8 steps so a cycle can't hang the query, and returns the newest number. That number
  can be discontinued too.
- **Chat.** The browser sends the conversation and which model, diagram and callout are
  on screen. The Worker reads those parts from Postgres and builds the system prompt
  itself. Client `system` messages are dropped and client turns are capped in number and
  length. That limits using the endpoint as a general LLM relay but doesn't prevent it.
- **Access and cost controls.** Every API route sits behind a shared access code,
  exchanged for an HMAC-signed, HttpOnly session cookie; rotating the code signs every
  device out. Wrong codes are slowed down and rate-limited per IP. The demo caps chat
  and plate scans per session per day in KV and turns the chat's web search off. Data
  responses are `Cache-Control: private`.
- **Deployments.** `worker/wrangler.toml` defines the demo (synthetic catalog, caps on)
  and a private deployment on real data. Both run the same code with different bindings
  and secrets. The deploy steps are in [`worker/README.md`](worker/README.md).
- **Plate scans.** `/api/scan` accepts only base64 image data URLs. It doesn't take
  links, because the model provider would fetch them (an SSRF risk). It checks the file
  signature and size before decoding, and returns candidate strings; the fuzzy match
  against the catalog runs in the browser.

## Run it locally

You need Docker, Node 24, and Python 3.12 with Poetry. The commands are tested on macOS;
on Windows, run them in WSL, because they need a Unix shell.

With Docker running, set everything up once:

```sh
git clone https://github.com/anvar-akhiiartdinov/appliance-parts-finder.git
cd appliance-parts-finder
docker compose up -d

cd data
poetry install --with dev
DATABASE_URL=postgres://postgres:postgres@localhost:5432/main \
  poetry run python seed/load_db.py --schema

cd ../web
npm install
npm run build

cd ../worker
npm install
cp .dev.vars.example .dev.vars
../data/seed/load_r2.sh --local
npx wrangler dev
```

Then open http://localhost:8787 and enter the code `LOCAL-DEV01`.

Docker runs Postgres and a proxy that lets the Worker's Neon driver talk to it.
`load_db.py` loads the synthetic catalog into Postgres. `load_r2.sh` puts the diagrams in
a local bucket; it takes about a minute and prints nothing until it finishes.

To start the app again later, from the repo folder:

```sh
docker compose up -d
cd worker
npx wrangler dev
```

`docker compose down` stops the database and keeps its data.

For live reload on the frontend, also run `npm run dev` in `web/` and open
http://localhost:5173. Chat and plate scanning need a `GROQ_API_KEY` in
`worker/.dev.vars`; everything else works without one.

Run the tests with `npm test` in `worker/` and `poetry run pytest` in `data/`. To
regenerate the synthetic catalog or re-run detection, see
[`data/README.md`](data/README.md).

## License

You may read the code and run it locally to test and evaluate it. Any other use, such as
hosting or redistributing it, needs written permission; see [LICENSE](LICENSE).
