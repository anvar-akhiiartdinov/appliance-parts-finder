"""Load a catalog (catalog.csv + listings.csv) into Postgres.

    python seed/load_db.py --schema                  # create tables, then load data/synthetic
    python seed/load_db.py --dir path/to/catalog     # load another catalog in the same format

DATABASE_URL (or --database-url) picks the database. Re-running is safe: the
ingest only upserts. No psql needed; the staging tables live only for this
session.
"""
from __future__ import annotations

import argparse
import csv
import os
import sys
from pathlib import Path

import psycopg

DATA = Path(__file__).resolve().parents[1]
TABLES = ["brands", "models", "diagram_sets", "diagrams", "parts", "hotspots", "retailer_listings"]


def _counts(cur: psycopg.Cursor) -> dict[str, int]:
    out = {}
    for t in TABLES:
        cur.execute(f"SELECT count(*) FROM {t}")
        out[t] = cur.fetchone()[0]
    return out


def _stage(cur: psycopg.Cursor, table: str, path: Path) -> int:
    with open(path, newline="") as f:
        header = next(csv.reader(f))
    cols = ", ".join(f'"{c}"' for c in header)
    cur.execute(f"CREATE TEMP TABLE {table} ({', '.join(f'{c} TEXT' for c in [f'"{h}"' for h in header])}) "
                "ON COMMIT DROP")
    with cur.copy(f"COPY {table} ({cols}) FROM STDIN WITH (FORMAT csv, HEADER true)") as cp:
        cp.write(path.read_bytes())
    cur.execute(f"SELECT count(*) FROM {table}")
    return cur.fetchone()[0]


def main() -> int:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--database-url", default=os.environ.get("DATABASE_URL"))
    p.add_argument("--dir", type=Path, default=DATA / "synthetic", help="folder with catalog.csv and listings.csv")
    p.add_argument("--retailer", default="partshub", help="retailer name the listings are stored under")
    p.add_argument("--schema", action="store_true", help="create the tables first (idempotent)")
    args = p.parse_args()
    if not args.database_url:
        print("error: set DATABASE_URL or pass --database-url", file=sys.stderr)
        return 1

    with psycopg.connect(args.database_url) as conn, conn.cursor() as cur:
        if args.schema:
            cur.execute((DATA / "schema.sql").read_text())
        before = _counts(cur)
        n_parts = _stage(cur, "staging_parts", args.dir / "catalog.csv")
        listings = args.dir / "listings.csv"
        if listings.exists():
            n_list = _stage(cur, "staging_listings", listings)
        else:
            cur.execute("CREATE TEMP TABLE staging_listings (part_number TEXT, title TEXT, price TEXT, "
                        "availability_status TEXT, listing_url TEXT, replaced_by TEXT) ON COMMIT DROP")
            n_list = 0
        cur.execute("SELECT set_config('ingest.retailer', %s, true)", (args.retailer,))
        cur.execute((DATA / "ingest.sql").read_text())
        after = _counts(cur)
        conn.commit()

    print(f"staged {n_parts} callout rows and {n_list} listing rows (retailer {args.retailer!r})\n")
    print(f"{'table':<20}{'before':>8}{'after':>8}{'added':>8}")
    for t in TABLES:
        print(f"{t:<20}{before[t]:>8}{after[t]:>8}{after[t] - before[t]:>8}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
