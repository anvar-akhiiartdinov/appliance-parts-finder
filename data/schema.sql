-- Parts catalog: brand -> model -> diagram set -> diagram -> callout -> part,
-- plus one listing per (part, retailer). Load data with data/seed/load_db.py.

CREATE EXTENSION IF NOT EXISTS citext;

CREATE TABLE IF NOT EXISTS brands (
    id   SERIAL PRIMARY KEY,
    name CITEXT UNIQUE NOT NULL
);

CREATE TABLE IF NOT EXISTS models (
    id           SERIAL PRIMARY KEY,
    brand_id     INTEGER NOT NULL REFERENCES brands(id),
    model_number CITEXT NOT NULL,
    UNIQUE (brand_id, model_number)
);

-- A diagram set is one model's parts manual; its id is the diagram id minus
-- the page suffix ('NV240101' for 'NV240101-00001').
CREATE TABLE IF NOT EXISTS diagram_sets (
    id       TEXT PRIMARY KEY,
    model_id INTEGER NOT NULL REFERENCES models(id)
);

CREATE TABLE IF NOT EXISTS diagrams (
    id             TEXT PRIMARY KEY,                  -- 'NV240101-00001'
    diagram_set_id TEXT NOT NULL REFERENCES diagram_sets(id),
    title          TEXT                               -- 'TUB & MOTOR'
);

CREATE TABLE IF NOT EXISTS parts (
    id                    SERIAL PRIMARY KEY,
    part_number           TEXT UNIQUE NOT NULL,
    description           TEXT,
    superseded_by_part_id INTEGER REFERENCES parts(id) -- set when the number was replaced
);

-- Which part each callout on a diagram points at. Positions are not stored
-- here: the detector's hotspot files in object storage carry them.
CREATE TABLE IF NOT EXISTS hotspots (
    id             SERIAL PRIMARY KEY,
    diagram_id     TEXT NOT NULL REFERENCES diagrams(id),
    callout_number TEXT NOT NULL,
    part_id        INTEGER NOT NULL REFERENCES parts(id),
    UNIQUE (diagram_id, callout_number)
);

CREATE TABLE IF NOT EXISTS retailer_listings (
    id                  SERIAL PRIMARY KEY,
    part_id             INTEGER NOT NULL REFERENCES parts(id),
    retailer            TEXT NOT NULL,                -- the Worker reads one retailer, set by RETAILER
    price               NUMERIC(10,2),
    availability_status TEXT,                         -- kept in the retailer's own vocabulary
    listing_url         TEXT,
    loaded_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (part_id, retailer)
);
-- For databases created before this column existed.
ALTER TABLE retailer_listings ADD COLUMN IF NOT EXISTS loaded_at TIMESTAMPTZ NOT NULL DEFAULT now();

CREATE INDEX IF NOT EXISTS idx_diagram_sets_model    ON diagram_sets(model_id);
CREATE INDEX IF NOT EXISTS idx_hotspots_diagram      ON hotspots(diagram_id);
CREATE INDEX IF NOT EXISTS idx_hotspots_part         ON hotspots(part_id);
CREATE INDEX IF NOT EXISTS idx_parts_superseded_by   ON parts(superseded_by_part_id);
CREATE INDEX IF NOT EXISTS idx_models_model_number   ON models(model_number);
