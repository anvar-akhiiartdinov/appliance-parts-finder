// Fuzzy matching of a query string against the model index.
//
// Shared by the two things that produce a model number: the search box (a
// partial string, typed live) and the plate scanner (one full string, read off
// a photo). Both want "which known models does this look like", so both call
// rankModels(); they differ only in the thresholds they pass.
//
// The whole index is already in memory from /api/index (88 models today), so
// this runs client-side with no round trip.

import type { ModelIndexEntry } from '../types';

/**
 * Character pairs that get read as one another: OCR misreads them off a
 * stamped plate, and people mistype them off a sticker. Substituting within a
 * group is charged a fraction of a normal edit, so 'WDT750SAHZO' still lands
 * on 'WDT750SAHZ0' while genuinely different models stay apart.
 *
 * Folding these to a canonical character instead would be simpler but would
 * make the two indistinguishable, which is wrong for the typed path: there the
 * user knows which character they meant and an exact match should still win.
 */
const CONFUSABLE_GROUPS = ['0O', '1IL', '5S', '8B', '2Z', '6G'];

const CONFUSABLE: Set<string> = new Set();
for (const group of CONFUSABLE_GROUPS) {
  for (const a of group) {
    for (const b of group) {
      if (a !== b) CONFUSABLE.add(a + b);
    }
  }
}

/**
 * Chosen so that several confusable slips still outrank one genuinely wrong
 * character. A plate photo plausibly yields three or four of them at once
 * (glare across a row of digits), and every one of those readings is still the
 * right model; a candidate differing by one real character is a different
 * model. At 0.2, four slips on an 11-character number score 0.927 and a single
 * real error scores 0.909, so the ordering holds with room to spare.
 */
const CONFUSABLE_SUB_COST = 0.2;

/**
 * Model numbers are written with inconsistent separators — 'WDT750SAHZ0',
 * 'WDT750SAHZ-0' and 'wdt750 sahz0' are the same model — so comparison happens
 * on the letters and digits only. Display always uses the original string.
 */
export function canon(value: string): string {
  return value.toUpperCase().replace(/[^A-Z0-9]/g, '');
}

function subCost(a: string, b: string): number {
  if (a === b) return 0;
  return CONFUSABLE.has(a + b) ? CONFUSABLE_SUB_COST : 1;
}

/**
 * Weighted edit distance from `query` to the *best-matching substring* of
 * `candidate`.
 *
 * The first row is zeroed so a match may start at any offset, and the result
 * is the minimum over the last row so it may end at any offset. That free
 * start/end is what lets one function serve both callers: a typed 'WDT750' is
 * a clean window inside 'WDT750SAHZ0' (distance 0), while a scanned
 * 'WDT750SAHZO' is the near-whole string with one confusable slip (a fraction
 * of one edit). A plain end-to-end Levenshtein would score the typed fragment as five
 * deletions and bury the model the user is halfway through typing.
 */
function infixDistance(query: string, candidate: string): number {
  const n = query.length;
  const m = candidate.length;

  // Free start: reaching any position in the candidate costs nothing.
  let prev = new Float64Array(m + 1);
  let curr = new Float64Array(m + 1);

  for (let i = 1; i <= n; i++) {
    curr[0] = i; // every query character still has to be accounted for
    for (let j = 1; j <= m; j++) {
      const sub = prev[j - 1] + subCost(query[i - 1], candidate[j - 1]);
      const del = prev[j] + 1; // query character absent from the candidate
      const ins = curr[j - 1] + 1; // candidate character absent from the query
      curr[j] = Math.min(sub, del, ins);
    }
    const swap = prev;
    prev = curr;
    curr = swap;
  }

  // Free end: stop at whichever offset matched best.
  let best = prev[0];
  for (let j = 1; j <= m; j++) {
    if (prev[j] < best) best = prev[j];
  }
  return best;
}

export interface ModelMatch {
  entry: ModelIndexEntry;
  /** 0..1, where 1 is a clean containment or an exact hit. */
  score: number;
  /** The query is the model number in full, ignoring case and separators. */
  exact: boolean;
}

export interface RankOptions {
  /** Maximum matches returned. Default 10. */
  limit?: number;
  /**
   * Matches scoring below this are dropped. Default 0.6, which tolerates
   * roughly one bad character in six — right for a list of suggestions, and
   * the level both callers should use for what they *display*.
   *
   * It is not the bar for acting without asking. A reading whose only defects
   * are confusable characters scores at or above SCAN_CONFIDENT; one real
   * wrong character on an 11-character model scores 0.909, below it. So the
   * scanner can auto-select above that line and must show a confirm step
   * below it, rather than filtering those candidates out here.
   */
  minScore?: number;
}

/**
 * The score above which a match is safe to act on without confirmation.
 *
 * Sits in the gap between a reading corrupted only by confusable characters
 * (0.927 and up, still the right model) and one differing by a genuine
 * character (0.909, a different model). See CONFUSABLE_SUB_COST.
 */
export const SCAN_CONFIDENT = 0.92;

/**
 * Ranks the index against one query string, best first.
 *
 * Score is 1 - distance/queryLength, so it reads as "share of the query that
 * matched". Ties are broken toward a prefix match and then the shorter model
 * number, which keeps ordering stable as the user types: every model
 * containing a two-character query scores 1.0, and without the tiebreak their
 * order would be arbitrary.
 */
export function rankModels(
  query: string,
  index: ModelIndexEntry[],
  options: RankOptions = {},
): ModelMatch[] {
  const { limit = 10, minScore = 0.6 } = options;

  const q = canon(query);
  if (!q) return [];

  const scored: { match: ModelMatch; prefix: boolean; length: number }[] = [];

  for (const entry of index) {
    const candidate = canon(entry.model_number);
    if (!candidate) continue;

    let score: number;
    let exact = false;

    // Containment is the common case on the typed path and costs nothing to
    // detect, so it skips the DP entirely.
    if (candidate.includes(q)) {
      score = 1;
      exact = candidate === q;
    } else {
      const distance = infixDistance(q, candidate);
      score = 1 - distance / q.length;
    }

    if (score < minScore) continue;

    scored.push({
      match: { entry, score, exact },
      prefix: candidate.startsWith(q),
      length: candidate.length,
    });
  }

  scored.sort((a, b) => {
    if (a.match.exact !== b.match.exact) return a.match.exact ? -1 : 1;
    if (b.match.score !== a.match.score) return b.match.score - a.match.score;
    if (a.prefix !== b.prefix) return a.prefix ? -1 : 1;
    if (a.length !== b.length) return a.length - b.length;
    return a.match.entry.model_number.localeCompare(b.match.entry.model_number);
  });

  return scored.slice(0, limit).map((s) => s.match);
}

/**
 * Ranks the index against several readings of the same plate, keeping each
 * model's best score.
 *
 * A vision model asked to read a rating plate returns its best guess plus the
 * strings it nearly chose — the plate carries a serial and a catalogue number
 * alongside the model, and glare decides some characters. Scoring every
 * reading and merging is strictly better than committing to the first one.
 */
export function rankModelCandidates(
  candidates: string[],
  index: ModelIndexEntry[],
  options: RankOptions = {},
): ModelMatch[] {
  const { limit = 10 } = options;
  const best = new Map<string, ModelMatch>();

  for (const candidate of candidates) {
    // No limit per candidate: a model that only surfaces on the second reading
    // should not be cut before the merge.
    for (const match of rankModels(candidate, index, { ...options, limit: Infinity })) {
      const existing = best.get(match.entry.modelKey);
      if (!existing || match.score > existing.score) best.set(match.entry.modelKey, match);
    }
  }

  return [...best.values()]
    .sort((a, b) => {
      if (a.exact !== b.exact) return a.exact ? -1 : 1;
      if (b.score !== a.score) return b.score - a.score;
      return a.entry.model_number.localeCompare(b.entry.model_number);
    })
    .slice(0, limit);
}
