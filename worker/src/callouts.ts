// Merges scraped parts (Postgres) with OCR'd hotspot positions (R2) by callout
// number.
//
// Ported unchanged in behaviour from the buildCallouts() of the retired
// build-time ingest script, which did this join before the API existed. The
// three cases it handles are all real in this corpus and all must survive:
//
//   - a callout number with several positions (the same part drawn twice on
//     one sheet) -> one entry per position, so every dot still draws
//   - a part with no matching hotspot -> kept with null coordinates, so it
//     still appears in the parts table below the diagram
//   - a hotspot with no matching part -> kept with null part fields, so an
//     OCR'd number the scraper never listed still shows as an (unmatched) dot
//
// PartList.tsx re-collapses the duplicate-position rows for its table.

import type { PartRow } from './db';
import type { Hotspot } from './r2';

export interface Callout {
  number: string;
  x_pct: number | null;
  y_pct: number | null;
  part_number: string | null;
  /**
   * The superseded number the scraper listed for this callout, when
   * part_number is the replacement it resolves to (see fetchParts). Null for a
   * current part, and for a hotspot with no part at all.
   */
  replaced_part_number: string | null;
  title: string | null;
  price: number | null;
  availability_status: string | null;
  part_url: string | null;
}

function partFields(part: PartRow) {
  return {
    part_number: part.part_number,
    replaced_part_number: part.replaced_part_number,
    title: part.title,
    price: part.price,
    availability_status: part.availability_status,
    part_url: part.part_url,
  };
}

export function buildCallouts(parts: PartRow[], hotspots: Hotspot[]): Callout[] {
  const byNumber = new Map<string, { x_pct: number; y_pct: number }[]>();
  for (const h of hotspots) {
    const arr = byNumber.get(h.number) ?? [];
    arr.push({ x_pct: h.x_pct, y_pct: h.y_pct });
    byNumber.set(h.number, arr);
  }

  const matched = new Set<string>();
  const callouts: Callout[] = [];

  for (const part of parts) {
    const positions = byNumber.get(part.callout_number);
    if (positions?.length) {
      matched.add(part.callout_number);
      for (const pos of positions) {
        callouts.push({ number: part.callout_number, ...pos, ...partFields(part) });
      }
    } else {
      callouts.push({
        number: part.callout_number,
        x_pct: null,
        y_pct: null,
        ...partFields(part),
      });
    }
  }

  for (const [number, positions] of byNumber) {
    if (matched.has(number)) continue;
    for (const pos of positions) {
      callouts.push({
        number,
        ...pos,
        part_number: null,
        replaced_part_number: null,
        title: null,
        price: null,
        availability_status: null,
        part_url: null,
      });
    }
  }

  return callouts;
}
