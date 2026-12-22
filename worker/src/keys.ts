// The single place that knows how a Postgres (brand, model_number, diagram_id)
// triple maps onto an R2 object key.
//
// R2 mirrors the callout-detector output tree, whose conventions live in
// callout-detector/src/paths.py:
//
//   {BrandDir}/{ModelDir}/{diagram_id}.{html,hotspots.json,overlay.png}
//   GE/GDT650SYV1FS/G2404023-00001.html
//
// Two mismatches with the database have to be absorbed here:
//
//   1. Brand dir casing is inconsistent — 'GE', 'Samsung', 'Whirlpool', but
//      'maytag'. Matching is done case-insensitively rather than by trying to
//      reproduce each dir's spelling.
//   2. Samsung model dirs use a colon ('RB12J8896S4:AA-00') where the database
//      stores a slash ('RB12J8896S4/AA-00').
//
// Additionally the brands table carries appliance type that leaked in from the
// scraped CSV's brand column ('Whirlpool compact', 'Whirlpool electric'), so
// only the first word is significant.
//
// Verified against the live bucket: this resolves 392 of 409 diagrams. The
// remainder are diagrams whose model dir exists but which the OCR pipeline
// never processed; they have no R2 artifacts at all and degrade to a parts
// list with no image and no hotspots.

/** Canonical display labels, carried over from the retired ingest script. */
const BRAND_LABELS: Record<string, string> = {
  ge: 'GE',
  lg: 'LG',
  samsung: 'Samsung',
  whirlpool: 'Whirlpool',
  maytag: 'Maytag',
};

/**
 * Collapses a raw `brands.name` to its canonical key: lowercase, first word
 * only. 'Whirlpool compact' and 'Whirlpool electric' both fold onto
 * 'whirlpool', which is what the R2 tree and the nav both want.
 */
export function brandKey(brandName: string): string {
  return brandName.trim().toLowerCase().split(/\s+/)[0] ?? brandName.toLowerCase();
}

export function brandLabel(brandName: string): string {
  const key = brandKey(brandName);
  return BRAND_LABELS[key] ?? key.charAt(0).toUpperCase() + key.slice(1);
}

/** Normalizes a model number for comparison against an R2 directory name. */
export function normalizeModel(modelNumber: string): string {
  return modelNumber.trim().toUpperCase().replace(/[:/]/g, '-');
}

/**
 * Builds the *normalized* directory key for a model:
 * ('Whirlpool compact', 'EL02PPXMQ00') -> 'whirlpool/EL02PPXMQ00'
 *
 * This deliberately does NOT byte-match the bucket ('GE/' is uppercase there,
 * and Samsung dirs keep their colon). It is a lookup key into the directory
 * index built in r2.ts, which maps normalized -> actual spelling.
 */
export function modelDirKey(brandName: string, modelNumber: string): string {
  return `${brandKey(brandName)}/${normalizeModel(modelNumber)}`;
}
