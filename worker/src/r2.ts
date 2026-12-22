// R2 access: resolving diagram keys, reading hotspot coordinates, and pulling
// the source image back out of the generated HTML.

import { modelDirKey } from './keys';
import { sniffContentType } from './image';

/**
 * Maps normalized 'brand/MODEL/diagramId' -> that diagram's actual R2 key
 * prefix (the key without its extension).
 *
 * The bucket's brand dirs are inconsistently cased ('GE' but 'maytag') and
 * Samsung model dirs keep a colon where Postgres has a slash, so the spelling
 * cannot be reconstructed from database values alone. Listing the bucket once
 * and indexing what is actually there is both simpler and more robust than
 * trying to encode every quirk as a rule.
 *
 * Indexing individual objects rather than just directories matters: a model
 * directory can exist while a particular diagram was never processed by the
 * OCR pipeline. Keying on the directory alone reported has_image: true for
 * those, and the image endpoint then 404'd, so the UI drew a broken image
 * instead of its "no diagram image" fallback.
 *
 * Only `.html` keys are indexed, since that is the object the image is
 * extracted from; `.hotspots.json` is looked up under the same prefix and is
 * allowed to be absent.
 *
 * The bucket holds ~1,200 objects, so this is two list calls. It is cached for
 * the lifetime of the isolate; a new deploy or a recycled isolate rebuilds it.
 */
let dirIndex: Map<string, string> | null = null;
let dirIndexBuiltAt = 0;
const DIR_INDEX_TTL_MS = 10 * 60 * 1000;

async function getDirIndex(bucket: R2Bucket): Promise<Map<string, string>> {
  if (dirIndex && Date.now() - dirIndexBuiltAt < DIR_INDEX_TTL_MS) return dirIndex;

  const index = new Map<string, string>();
  let cursor: string | undefined;
  do {
    const page = await bucket.list({ limit: 1000, cursor });
    for (const obj of page.objects) {
      if (!obj.key.endsWith('.html')) continue;
      const parts = obj.key.split('/');
      if (parts.length < 3) continue; // stray root objects (.DS_Store)
      const [brandDir, modelDir, file] = parts;
      const diagramId = file.slice(0, -'.html'.length);
      index.set(
        `${modelDirKey(brandDir, modelDir)}/${diagramId}`,
        `${brandDir}/${modelDir}/${diagramId}`,
      );
    }
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);

  dirIndex = index;
  dirIndexBuiltAt = Date.now();
  return index;
}

/**
 * Resolves the R2 key prefix for one diagram, or null when the OCR pipeline
 * never produced artifacts for it (the model directory may still exist).
 */
export async function resolveDiagramKey(
  bucket: R2Bucket,
  brandName: string,
  modelNumber: string,
  diagramId: string,
): Promise<string | null> {
  const index = await getDirIndex(bucket);
  return index.get(`${modelDirKey(brandName, modelNumber)}/${diagramId}`) ?? null;
}

export interface Hotspot {
  number: string;
  x_pct: number;
  y_pct: number;
}

/** Reads `<prefix>.hotspots.json`. Returns [] when the diagram has none. */
export async function readHotspots(bucket: R2Bucket, prefix: string): Promise<Hotspot[]> {
  const obj = await bucket.get(`${prefix}.hotspots.json`);
  if (!obj) return [];
  try {
    const raw = (await obj.json()) as Hotspot[];
    // The pipeline also writes box_conf/ocr_conf; the dashboard only needs position.
    return raw
      .filter((h) => h && h.number != null && h.x_pct != null && h.y_pct != null)
      .map((h) => ({ number: String(h.number), x_pct: Number(h.x_pct), y_pct: Number(h.y_pct) }));
  } catch {
    return [];
  }
}

// The build_html stage inlines the source diagram as a data URI. This is the
// exact image the hotspot percentages were computed against, which is why the
// overlay PNG must never be substituted for it: the overlay is the OCR review
// artifact with reject boxes drawn on top.
//
// The alternation deliberately covers webp and avif. The retired ingest
// script matched only png|jpeg|jpg, so its 5 webp and 3 avif diagrams fell
// through to the overlay.
const DATA_URI = /src="data:image\/(png|jpeg|jpg|webp|avif);base64,([^"]+)"/;

export interface DiagramImage {
  bytes: Uint8Array;
  contentType: string;
}

/** Extracts the inlined source image from `<prefix>.html`. */
export async function readDiagramImage(
  bucket: R2Bucket,
  prefix: string,
): Promise<DiagramImage | null> {
  const obj = await bucket.get(`${prefix}.html`);
  if (!obj) return null;

  const match = DATA_URI.exec(await obj.text());
  if (!match) return null;

  const [, declared, base64] = match;
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);

  return { bytes, contentType: sniffContentType(bytes, declared) };
}
