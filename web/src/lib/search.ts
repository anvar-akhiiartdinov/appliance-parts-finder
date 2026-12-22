import { notifyIfExpired } from './auth';

export interface SearchResult {
  title: string;
  url: string;
  description: string;
}

export async function searchWeb(query: string, signal: AbortSignal): Promise<SearchResult[]> {
  const res = await fetch(`/api/search?q=${encodeURIComponent(query)}`, { signal });
  notifyIfExpired(res);
  const data = await res.json();

  if (!res.ok || data.error) {
    throw new Error(data.error ?? `Search failed (${res.status})`);
  }

  return data.results ?? [];
}

export function formatSearchResults(results: SearchResult[]): string {
  if (results.length === 0) return 'No results found.';
  return results.map((r, i) => `${i + 1}. ${r.title} — ${r.description}\n   ${r.url}`).join('\n\n');
}
