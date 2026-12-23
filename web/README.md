# web: the dashboard

React + Vite SPA. Navigate **Brand → Model → Diagram**, search by model number, or
scan a rating plate; click a numbered callout to see the part, its current number
(superseded numbers resolve forward), price, stock and a buy link. A chat assistant
answers questions about the diagram on screen.

The Worker in `../worker` serves this app and its API from one origin, so the
frontend calls relative `/api/*` paths: no base URL, no CORS. Nothing secret lives
here; that is why no value may use a `VITE_` prefix (it would be inlined into the
bundle).

| Path | What it does |
|---|---|
| `src/App.tsx` | layout, selection state, desktop and phone views |
| `src/components/AccessGate.tsx` | the access-code screen (the API enforces it; this is the UI half) |
| `src/components/DiagramViewer.tsx` | diagram with pan/zoom and the hotspot overlay |
| `src/components/ChatWidget.tsx` | chat; sends what is on screen, the Worker builds the prompt |
| `src/components/PlateScanner.tsx` | rating-plate photo → model candidates |
| `src/lib/modelMatch.ts` | fuzzy model matching that forgives look-alike characters (0/O, 1/I, 5/S) |

```sh
npm install
npm run dev
```

`npm run dev` serves the app on :5173 and proxies `/api` to `wrangler dev` on :8787 (see
`../README.md`). `npm run build` type-checks and writes the production build to `dist/`,
which the Worker serves.

The scanner's file input opens the rear camera only in a secure context, so to try
it on a phone, tunnel the dev server (`cloudflared tunnel --url http://localhost:5173`;
`vite.config.ts` allows `.trycloudflare.com` hosts). On desktop it opens a file
picker: `../data/synthetic/plates/` has a plate image for every demo model.
