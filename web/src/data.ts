import { useEffect, useState } from 'react';
import type { DashboardIndex, Diagram } from './types';
import { notifyIfExpired } from './lib/auth';

// Relative paths: in production one Worker serves both the SPA and the API, and
// in development vite.config.ts proxies /api to `wrangler dev`. Either way there
// is no base URL to configure and no CORS.

export type LoadState<T> =
  | { status: 'loading' }
  | { status: 'error'; error: string }
  | { status: 'ready'; data: T };

async function getJson<T>(url: string, signal: AbortSignal): Promise<T> {
  const res = await fetch(url, { signal });
  if (!res.ok) {
    notifyIfExpired(res);
    // The API reports failures as {error}; fall back to the status line.
    const detail = await res.json().catch(() => null);
    throw new Error(detail?.error ?? `${res.status} ${res.statusText}`);
  }
  return res.json() as Promise<T>;
}

function useFetched<T>(url: string | null): LoadState<T> | null {
  const [state, setState] = useState<LoadState<T> | null>(url ? { status: 'loading' } : null);

  useEffect(() => {
    if (!url) {
      setState(null);
      return;
    }

    const controller = new AbortController();
    setState({ status: 'loading' });

    getJson<T>(url, controller.signal)
      .then((data) => setState({ status: 'ready', data }))
      .catch((err: Error) => {
        if (err.name !== 'AbortError') setState({ status: 'error', error: err.message });
      });

    return () => controller.abort();
  }, [url]);

  return state;
}

/** The Brand -> Model -> Diagram nav tree. Carries no callouts. */
export function useDashboardData(): LoadState<DashboardIndex> {
  return useFetched<DashboardIndex>('/api/index') ?? { status: 'loading' };
}

/**
 * Callouts for one diagram, fetched on demand. Keeping these out of the index
 * matters: there are ~10,600 callouts across the corpus, and a diagram needs
 * only its own.
 */
export function useDiagram(diagramId: string | null): LoadState<Diagram> | null {
  return useFetched<Diagram>(diagramId ? `/api/diagrams/${encodeURIComponent(diagramId)}` : null);
}
