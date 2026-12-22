import type { Callout } from '../types';

// A callout number can have several hotspot positions on the diagram (the
// same physical part drawn twice), which produces one entry per position
// upstream. Collapse those back to one row per distinct part here — the
// diagram overlay still uses the un-deduped list so every dot still draws —
// while keeping the shared `number` so selecting a row still highlights
// every matching hotspot.
export function distinctParts(callouts: Callout[]): Callout[] {
  const seen = new Set<string>();
  return callouts.filter((c) => {
    if (!c.part_number) return false;
    const key = `${c.number}|${c.part_number}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/**
 * Callout numbers that have at least one hotspot on the image.
 *
 * Must be given the un-deduped `diagram.callouts`: a multi-position callout
 * collapses to a single row in `distinctParts`, and the entry that survives
 * dedupe is not necessarily the one carrying coordinates.
 */
export function positionedNumbers(callouts: Callout[]): Set<string> {
  const numbers = new Set<string>();
  for (const c of callouts) {
    if (c.x_pct != null && c.y_pct != null) numbers.add(c.number);
  }
  return numbers;
}

/** Drops everything a user might punctuate a part number with. */
function alnum(s: string): string {
  return s.replace(/[^a-z0-9]/g, '');
}

/**
 * Filters by description and part number — deliberately not by callout
 * number, since a user who can already read a number off the diagram does not
 * need this. Every whitespace-separated term must match, so "door seal" finds
 * a part titled "Seal, Door" too. Each term is also tried against a
 * punctuation-stripped copy of the text, so `wpw-10195416` matches the stored
 * `WPW10195416`.
 *
 * Synchronous and undebounced: a diagram carries tens of parts, the same way
 * SearchBar filters the whole model index in a useMemo.
 */
export function filterParts(parts: Callout[], query: string): Callout[] {
  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (terms.length === 0) return parts;
  return parts.filter((c) => {
    const text =
      `${c.title ?? ''} ${c.part_number ?? ''} ${c.replaced_part_number ?? ''}`.toLowerCase();
    const squashed = alnum(text);
    return terms.every((t) => {
      const squashedTerm = alnum(t);
      return text.includes(t) || (squashedTerm !== '' && squashed.includes(squashedTerm));
    });
  });
}
