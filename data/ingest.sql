-- ingest.sql: normalise the staging tables into the catalog schema.
--
-- Run by data/seed/load_db.py, which first creates and fills two staging
-- tables in the same session and sets the retailer:
--
--   staging_parts     one row per callout (catalog.csv)
--   staging_listings  parts on no diagram, e.g. replacement numbers (listings.csv)
--   SET ingest.retailer = 'partshub';
--
-- Re-runnable: every write is an upsert or a guarded UPDATE, nothing is
-- deleted, so re-running refreshes what the files cover and leaves the rest.

-- Normalised working copy. Empty strings become NULL so the COALESCE guards
-- below can tell "the file has nothing here" from "the file has a new value".
CREATE TEMP TABLE staging AS
SELECT
    NULLIF(TRIM(model_number), '')::CITEXT        AS model_number,
    NULLIF(TRIM(brand), '')::CITEXT               AS brand,
    NULLIF(TRIM(diagram_id), '')                  AS diagram_id,
    NULLIF(TRIM(page_name), '')                   AS page_name,
    NULLIF(TRIM(callout_number), '')              AS callout_number,
    NULLIF(TRIM(part_number), '')                 AS part_number,
    NULLIF(TRIM(title), '')                       AS title,
    NULLIF(TRIM(part_url), '')                    AS part_url,
    NULLIF(TRIM(price), '')                       AS price,
    NULLIF(TRIM(availability_status), '')         AS availability_status,
    -- A list of replacements ('A1; B2') keeps its first entry: the schema
    -- stores one successor per part.
    NULLIF(TRIM(split_part(replaced_by, ';', 1)), '') AS replaced_by,
    regexp_replace(TRIM(diagram_id), '-[0-9]+$', '') AS diagram_set_id
FROM staging_parts;

CREATE TEMP TABLE listings AS
SELECT
    NULLIF(TRIM(part_number), '')                 AS part_number,
    NULLIF(TRIM(title), '')                       AS title,
    NULLIF(TRIM(price), '')                       AS price,
    NULLIF(TRIM(availability_status), '')         AS availability_status,
    NULLIF(TRIM(listing_url), '')                 AS listing_url,
    NULLIF(TRIM(split_part(replaced_by, ';', 1)), '') AS replaced_by
FROM staging_listings;

-- 1. Brands and models
INSERT INTO brands (name)
SELECT DISTINCT brand FROM staging WHERE brand IS NOT NULL
ON CONFLICT (name) DO NOTHING;

INSERT INTO models (brand_id, model_number)
SELECT DISTINCT b.id, s.model_number
FROM staging s JOIN brands b ON b.name = s.brand
WHERE s.model_number IS NOT NULL
ON CONFLICT (brand_id, model_number) DO NOTHING;

-- 2. Diagram sets and diagrams. If two models share a set, the lower model id keeps it.
INSERT INTO diagram_sets (id, model_id)
SELECT DISTINCT ON (s.diagram_set_id) s.diagram_set_id, m.id
FROM staging s
JOIN brands b ON b.name = s.brand
JOIN models m ON m.brand_id = b.id AND m.model_number = s.model_number
WHERE s.diagram_set_id IS NOT NULL AND s.diagram_set_id <> ''
ORDER BY s.diagram_set_id, m.id
ON CONFLICT (id) DO NOTHING;

INSERT INTO diagrams (id, diagram_set_id, title)
SELECT DISTINCT ON (s.diagram_id) s.diagram_id, s.diagram_set_id, s.page_name
FROM staging s
WHERE s.diagram_id IS NOT NULL AND s.diagram_set_id IS NOT NULL
ORDER BY s.diagram_id, s.page_name NULLS LAST
ON CONFLICT (id) DO UPDATE SET
    diagram_set_id = EXCLUDED.diagram_set_id,
    title          = COALESCE(EXCLUDED.title, diagrams.title);

-- 3. Parts: from the diagrams, then from the listings, then placeholders for
--    any replacement number neither file describes. A part number seen with
--    several titles keeps the alphabetically first non-null one.
INSERT INTO parts (part_number, description)
SELECT DISTINCT ON (part_number) part_number, title
FROM (SELECT part_number, title FROM staging UNION ALL SELECT part_number, title FROM listings) src
WHERE part_number IS NOT NULL
ORDER BY part_number, title NULLS LAST
ON CONFLICT (part_number) DO UPDATE SET
    description = COALESCE(EXCLUDED.description, parts.description);

INSERT INTO parts (part_number)
SELECT DISTINCT replaced_by
FROM (SELECT replaced_by FROM staging UNION ALL SELECT replaced_by FROM listings) src
WHERE replaced_by IS NOT NULL
ON CONFLICT (part_number) DO NOTHING;

-- 4. Supersession, now that every part number exists. Only ever sets a
--    pointer; a part listing two different successors gets the lowest one.
WITH replacement AS (
    SELECT DISTINCT ON (part_number) part_number, replaced_by
    FROM (SELECT part_number, replaced_by FROM staging UNION ALL SELECT part_number, replaced_by FROM listings) src
    WHERE part_number IS NOT NULL AND replaced_by IS NOT NULL AND replaced_by <> part_number
    ORDER BY part_number, replaced_by
)
UPDATE parts p
SET superseded_by_part_id = rp.id
FROM replacement r
JOIN parts rp ON rp.part_number = r.replaced_by
WHERE p.part_number = r.part_number
  AND p.superseded_by_part_id IS DISTINCT FROM rp.id;

-- 5. Hotspots: one part per (diagram, callout); the lowest part number wins a tie.
INSERT INTO hotspots (diagram_id, callout_number, part_id)
SELECT DISTINCT ON (s.diagram_id, s.callout_number) s.diagram_id, s.callout_number, p.id
FROM staging s
JOIN parts p    ON p.part_number = s.part_number
JOIN diagrams d ON d.id = s.diagram_id
WHERE s.callout_number IS NOT NULL
ORDER BY s.diagram_id, s.callout_number, s.part_number
ON CONFLICT (diagram_id, callout_number) DO UPDATE SET part_id = EXCLUDED.part_id;

-- 6. Listings for the configured retailer: one row per part, preferring a row
--    that carries a price. Each column is COALESCEd, so a row without a price
--    refreshes only what it has.
INSERT INTO retailer_listings (part_id, retailer, price, availability_status, listing_url)
SELECT DISTINCT ON (p.id) p.id, current_setting('ingest.retailer'), src.price::NUMERIC,
       src.availability_status, src.url
FROM (
    SELECT part_number, price, availability_status, part_url AS url FROM staging
    UNION ALL
    SELECT part_number, price, availability_status, listing_url FROM listings
) src
JOIN parts p ON p.part_number = src.part_number
ORDER BY p.id, (src.price IS NULL), src.price::NUMERIC DESC
ON CONFLICT (part_id, retailer) DO UPDATE SET
    price               = COALESCE(EXCLUDED.price,               retailer_listings.price),
    availability_status = COALESCE(EXCLUDED.availability_status, retailer_listings.availability_status),
    listing_url         = COALESCE(EXCLUDED.listing_url,         retailer_listings.listing_url),
    scraped_at          = now();
