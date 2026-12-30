// Postgres access. Everything the dashboard needs about parts, prices and the
// brand/model/diagram hierarchy comes from here; coordinates and images come
// from R2 (see r2.ts).
//
// Uses @neondatabase/serverless over HTTP because Workers cannot hold a TCP
// connection pool across requests.

import { neon, neonConfig } from '@neondatabase/serverless';

export type Sql = ReturnType<typeof neon>;

/**
 * `httpEndpoint` is for local development only: a plain Postgres behind a Neon
 * HTTP proxy (docker-compose.yml) speaks the same protocol at another URL.
 */
export function connect(databaseUrl: string, httpEndpoint?: string): Sql {
  if (httpEndpoint) neonConfig.fetchEndpoint = () => httpEndpoint;
  return neon(databaseUrl);
}

export interface IndexRow {
  brand_name: string;
  model_id: number;
  model_number: string;
  diagram_id: string | null;
  page_name: string | null;
}

/**
 * The whole navigation tree in one query. At 88 models / 409 diagrams this is
 * a few hundred rows, so it is cheaper to fetch flat and group in memory than
 * to round-trip per level.
 *
 * LEFT JOINed from models so a model with no diagrams still appears in the nav
 * rather than vanishing.
 */
export async function fetchIndexRows(sql: Sql): Promise<IndexRow[]> {
  return (await sql`
    SELECT b.name::text AS brand_name,
           m.id         AS model_id,
           m.model_number::text AS model_number,
           d.id         AS diagram_id,
           d.title      AS page_name
    FROM brands b
    JOIN models m       ON m.brand_id = b.id
    LEFT JOIN diagram_sets ds ON ds.model_id = m.id
    LEFT JOIN diagrams d      ON d.diagram_set_id = ds.id
    ORDER BY b.name, m.model_number, d.id
  `) as IndexRow[];
}

export interface DiagramMeta {
  diagram_id: string;
  page_name: string | null;
  model_number: string;
  brand_name: string;
}

/** Brand + model for one diagram — needed to build its R2 key. */
export async function fetchDiagramMeta(sql: Sql, diagramId: string): Promise<DiagramMeta | null> {
  const rows = (await sql`
    SELECT d.id AS diagram_id,
           d.title AS page_name,
           m.model_number::text AS model_number,
           b.name::text AS brand_name
    FROM diagrams d
    JOIN diagram_sets ds ON ds.id = d.diagram_set_id
    JOIN models m        ON m.id = ds.model_id
    JOIN brands b        ON b.id = m.brand_id
    WHERE d.id = ${diagramId}
  `) as DiagramMeta[];
  return rows[0] ?? null;
}

/** Brand + model number for one model id (the index's model `key`). */
export async function fetchModel(
  sql: Sql,
  modelId: number,
): Promise<{ brand_name: string; model_number: string } | null> {
  const rows = (await sql`
    SELECT b.name::text AS brand_name, m.model_number::text AS model_number
    FROM models m
    JOIN brands b ON b.id = m.brand_id
    WHERE m.id = ${modelId}
  `) as { brand_name: string; model_number: string }[];
  return rows[0] ?? null;
}

export interface PartRow {
  callout_number: string;
  part_number: string;
  /**
   * The superseded number the catalog lists for this callout, present only when
   * part_number is a replacement. Null for a part that is still current.
   */
  replaced_part_number: string | null;
  title: string | null;
  price: number | null;
  availability_status: string | null;
  part_url: string | null;
}

/**
 * Parts on one diagram, with superseded part numbers resolved forward.
 *
 * The CSV's `replaced_by` column lands in the schema as
 * parts.superseded_by_part_id, and a callout that points at a replaced part
 * must show the number a customer can actually order — 39,782 of the 108,367
 * hotspot rows in this corpus point at a superseded part, so this is the
 * common case, not an edge case.
 *
 * The `chain` CTE walks the pointer rather than dereferencing it once: 16
 * parts are replaced by a part that is itself replaced. depth < 8 bounds the
 * walk so a supersession cycle (none today, but the column has no constraint
 * preventing one) cannot hang the query.
 *
 * Which row's *listing* is reported depends on whether the replacement has a
 * catalog row of its own. Only 692 of the 4,859 replacements do — the rest
 * are placeholder rows ingest.sql created from `replaced_by` alone, with no
 * description and no retailer_listing. So:
 *
 *   - replacement has its own listing -> its price/status/URL are used
 *   - it does not -> the superseded part's price and URL are kept (better than
 *     a blank price on ~34k rows) but its availability_status is dropped. That
 *     status is invariably 'NLA', which described the OLD number; carrying it
 *     over would label the replacement as unavailable.
 *
 * retailer_listings is LEFT JOINed: a part can exist with no listing, and
 * dropping it would silently remove the part from the diagram. Only one
 * retailer's listings are read: the deployment's RETAILER.
 *
 * price is NUMERIC(10,2), which the driver hands back as a *string*. It is cast
 * to a number here because PartPanel.tsx and PartList.tsx both call
 * .toFixed(2) on it, which throws on a string.
 */
export async function fetchParts(sql: Sql, diagramId: string, retailer: string): Promise<PartRow[]> {
  const rows = (await sql`
    WITH RECURSIVE diagram_parts AS (
        SELECT h.callout_number, h.part_id
        FROM hotspots h
        WHERE h.diagram_id = ${diagramId}
    ),
    chain AS (
        SELECT dp.part_id AS root_id,
               p.id       AS current_id,
               p.superseded_by_part_id AS next_id,
               0          AS depth
        FROM diagram_parts dp
        JOIN parts p ON p.id = dp.part_id
      UNION ALL
        SELECT c.root_id, p.id, p.superseded_by_part_id, c.depth + 1
        FROM chain c
        JOIN parts p ON p.id = c.next_id
        WHERE c.depth < 8
    ),
    current_part AS (
        SELECT DISTINCT ON (root_id) root_id, current_id
        FROM chain
        ORDER BY root_id, depth DESC
    )
    SELECT dp.callout_number,
           cur.part_number,
           CASE WHEN cp.current_id <> orig.id THEN orig.part_number END AS replaced_part_number,
           COALESCE(cur.description, orig.description) AS title,
           COALESCE(crl.price, orl.price)              AS price,
           CASE WHEN crl.id IS NOT NULL          THEN crl.availability_status
                WHEN cp.current_id = orig.id     THEN orl.availability_status
           END                                         AS availability_status,
           COALESCE(crl.listing_url, orl.listing_url)  AS part_url
    FROM diagram_parts dp
    JOIN current_part cp ON cp.root_id = dp.part_id
    JOIN parts orig      ON orig.id = dp.part_id
    JOIN parts cur       ON cur.id = cp.current_id
    LEFT JOIN retailer_listings orl ON orl.part_id = orig.id AND orl.retailer = ${retailer}
    LEFT JOIN retailer_listings crl ON crl.part_id = cur.id  AND crl.retailer = ${retailer}
    ORDER BY dp.callout_number
  `) as Record<string, unknown>[];

  return rows.map((r) => ({
    callout_number: String(r.callout_number),
    part_number: r.part_number as string,
    replaced_part_number: (r.replaced_part_number as string | null) ?? null,
    title: (r.title as string | null) ?? null,
    price: r.price == null ? null : Number(r.price),
    availability_status: (r.availability_status as string | null) ?? null,
    part_url: (r.part_url as string | null) ?? null,
  }));
}
