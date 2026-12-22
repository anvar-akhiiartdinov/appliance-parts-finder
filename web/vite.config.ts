import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// The Brave Search proxy that used to live here as dev-server middleware now
// lives in the Worker (api/src/index.ts). It had to move: a Vite plugin only
// exists while `vite dev` is running, so /api/search would have 404'd in any
// production build.
//
// In production a single Worker serves both this SPA and the API, so relative
// /api/* paths just work. In development the SPA is on :5173 and the Worker on
// `wrangler dev` :8787, so proxy across.
export default defineConfig({
  plugins: [react()],
  build: {
    // Without a floor here the CSS minifier rewrites `max-width: 768px` to the
    // range syntax `(width <= 768px)`, which Safari only understands from 16.4.
    // On an older iPhone that silently drops the entire mobile stylesheet and
    // serves the desktop layout — the exact devices this work is for.
    cssTarget: ['safari14', 'chrome87', 'firefox78'],
  },
  server: {
    // `npm run dev` passes --host so a phone on the same LAN can reach the SPA.
    // The proxy below still runs on the dev machine, so localhost:8787 resolves
    // correctly no matter which device loaded the page.
    //
    // Camera capture needs a secure context, which a LAN IP over plain HTTP is
    // not. The simplest fix is `cloudflared tunnel --url http://localhost:5173`
    // — but Vite rejects requests carrying an unrecognised Host header, so the
    // tunnel hostname has to be allowed here or every request 403s.
    allowedHosts: ['.trycloudflare.com'],
    proxy: {
      '/api': {
        target: 'http://localhost:8787',
        changeOrigin: true,
      },
    },
  },
})
