# data: schema, synthetic catalog, seed

Everything the demo runs on, and how to rebuild it.

| Path | |
|---|---|
| `schema.sql` | the catalog: brands → models → diagram sets → diagrams → callouts → parts, plus listings |
| `rag_schema.sql` | optional tables for manuals, error codes and repair guides; needs pgvector, so apply it separately, after `schema.sql` |
| `ingest.sql` | staging rows → schema; upserts only, so re-running is safe |
| `generator/` | draws the synthetic catalog (Pillow), with exact ground truth |
| `seed/load_db.py` | loads `catalog.csv` + `listings.csv` into Postgres (no `psql` needed) |
| `seed/build_r2.py` | detector output → the bucket's objects in `synthetic/r2/` |
| `seed/load_r2.sh` | uploads `synthetic/r2/` to the local or remote bucket |
| `synthetic/` | the generated catalog (images are regenerated, not committed) |

## The synthetic catalog

Two invented brands, **Norvik** and **Calden**, ten models across washers, dryers,
refrigerators, dishwashers and a range, 32 diagrams, 660 callouts, 277 parts, and one
invented retailer, **PartsHub**. None of it describes a real product.

It is built to exercise the same paths as the real data:

- **Parts shared** across a brand (fasteners everywhere) and between a model and its
  variant (`NVW4510SW0` / `NVW4510SW1`, `CDV40K3000W` / `CDV40K3000V`).
- **Supersession**: 28 parts were replaced by a new number, a few of them twice. The
  replacements appear on no diagram, only as listings (`listings.csv`), so the API's
  recursive query has to walk the chain to show what to order.
- **Availability** split across `in_stock`, `backorder` and `discontinued`.
- **Callout conventions**: Norvik numbers each sheet in its own hundred (101, 102 …);
  Calden counts from 1 with sub-callouts (`5-1`, `5-2`) under an assembly. Fasteners
  are drawn two or three times with the same number.
- **Model numbers** with look-alike characters for the fuzzy search and scanner, and one
  with a slash (`CWF219ANB/XAA`), which object keys spell with a dash.

`synthetic/groundtruth/` holds the exact centre of every label the generator drew,
which makes it an independent test set for the detector in `../cv`.

`synthetic/r2/` is what the demo bucket holds: the detector's HTML and hotspot file for
each diagram. Of 868 labels, 852 hotspots came from the detector; the 16 it missed or
misread were added from the ground truth (marked `"source": "ground_truth"`).

## Rebuild

This needs Python 3.12 or newer. Poetry creates the virtualenv in `.venv/`.

```sh
poetry install --with dev
poetry run python -m generator
poetry run pytest
```

The generator writes `synthetic/`, and its output is always the same for a given Pillow
version.

To detect the callouts again and rebuild the bucket objects, set up `../cv` first, then:

```sh
cd ../cv && poetry run python src/run_pipeline.py && cd ../data
poetry run python seed/build_r2.py
```

## Load

```sh
DATABASE_URL=postgres://postgres:postgres@localhost:5432/main \
  poetry run python seed/load_db.py --schema
./seed/load_r2.sh --local
```

`load_db.py --schema` creates the tables and loads the data; it is safe to run again. For
the deployed bucket, use `--remote` instead of `--local`.

`load_db.py --retailer` names the retailer the listings are stored under
(default `partshub`); the Worker shows the retailer named by its `RETAILER` setting.
