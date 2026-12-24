-- Service documents for retrieval: manuals, error-code tables and repair guides,
-- linked to the models in schema.sql. Apply schema.sql first.
--
-- Kept out of schema.sql because it needs the pgvector extension, which Neon has
-- and the plain postgres image in docker-compose.yml doesn't.

CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE IF NOT EXISTS documents (
    id             SERIAL PRIMARY KEY,
    kind           TEXT NOT NULL CHECK (kind IN ('manual', 'error_codes', 'repair_guide')),
    title          TEXT NOT NULL,
    brand_id       INTEGER REFERENCES brands(id),     -- NULL: applies to any brand
    appliance_type TEXT NOT NULL,                     -- 'washer', 'dryer', 'dishwasher'
    source_url     TEXT UNIQUE NOT NULL,
    video_url      TEXT,
    sha256         TEXT NOT NULL,                     -- of the source file
    loaded_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- One manual usually covers a family of models. Repair guides have no rows here:
-- they are found by appliance type.
CREATE TABLE IF NOT EXISTS document_models (
    document_id INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    model_id    INTEGER NOT NULL REFERENCES models(id),
    PRIMARY KEY (document_id, model_id)
);

CREATE TABLE IF NOT EXISTS doc_chunks (
    id          SERIAL PRIMARY KEY,
    document_id INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    position    INTEGER NOT NULL,                     -- order within the document
    section     TEXT,
    page        INTEGER,                              -- PDF page; NULL for web pages
    text        TEXT NOT NULL,
    embedding   VECTOR(384) NOT NULL,                 -- BAAI/bge-small-en-v1.5, normalized
    tsv         TSVECTOR GENERATED ALWAYS AS
                (to_tsvector('english', coalesce(section, '') || ' ' || text)) STORED,
    UNIQUE (document_id, position)
);

-- Codes are looked up exactly, never by similarity: 'F5 E2' and 'F5 E3' embed
-- almost the same. A look-alike spelling ('5E' for 'SE') gets its own row.
CREATE TABLE IF NOT EXISTS error_codes (
    id          SERIAL PRIMARY KEY,
    document_id INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    code        TEXT NOT NULL,                        -- as the display shows it: 'F5 E2'
    code_key    TEXT NOT NULL,                        -- normalized: 'F5E2'
    meaning     TEXT NOT NULL,
    checks      TEXT,
    components  TEXT,                                 -- likely failed parts, in words
    page        INTEGER,
    UNIQUE (document_id, code_key)
);

-- No vector index: searches filter to a few documents first, so a scan is exact and fast.
CREATE INDEX IF NOT EXISTS idx_documents_kind_type    ON documents(kind, appliance_type);
CREATE INDEX IF NOT EXISTS idx_document_models_model  ON document_models(model_id);
CREATE INDEX IF NOT EXISTS idx_error_codes_key        ON error_codes(code_key);
