"""Write the synthetic catalog to disk.

    cd data && python -m generator            # -> data/synthetic/

Outputs (paths relative to --out):

    catalog.csv                                 one row per callout, staging_parts columns
    listings.csv                                parts on no diagram (supersession replacements)
    images/{Brand}/{Model}/diagrams/{id}.png    the diagrams, in the tree cv/ reads
    images/{Brand}/{Model}/results.json         part tables, for cv/'s HTML builder
    groundtruth/{Brand}/{Model}/{id}.gt.json    exact label positions, for cv/src/evaluate.py
    plates/{Model}.png                          rating plates, for trying the scanner
"""
from __future__ import annotations

import argparse
import csv
import json
from pathlib import Path

from .catalog import LISTING_URL, SEED, Catalog, build_catalog
from .draw import H, W, render, render_plate

CATALOG_COLUMNS = ["model_number", "brand", "diagram_id", "page_name", "callout_number", "part_number",
                   "title", "part_url", "price", "availability_status", "replaced_by", "image_path"]
LISTING_COLUMNS = ["part_number", "title", "price", "availability_status", "listing_url", "replaced_by"]


def _url(part_number: str) -> str:
    return LISTING_URL.format(part_number=part_number)


def write(cat: Catalog, out: Path, seed: int) -> dict:
    out.mkdir(parents=True, exist_ok=True)
    rows, labels_total = [], 0

    for model in cat.models:
        model_dir = Path(model.brand) / model.dirname
        results = {"model_number": model.number, "brand": model.brand, "diagrams": []}
        for diagram in model.diagrams:
            image_rel = Path("images") / model_dir / "diagrams" / f"{diagram.id}.png"
            img, labels = render(model, diagram, seed)
            (out / image_rel).parent.mkdir(parents=True, exist_ok=True)
            img.save(out / image_rel, optimize=True)
            labels_total += len(labels)

            gt_path = out / "groundtruth" / model_dir / f"{diagram.id}.gt.json"
            gt_path.parent.mkdir(parents=True, exist_ok=True)
            gt_path.write_text(json.dumps({
                "image": image_rel.name,
                "key": f"{model_dir.as_posix()}/{diagram.id}",
                "reviewed": True,
                "source": "generator: exact label centres",
                "callouts": [{"number": lb.number, "x_pct": round(lb.cx / W * 100, 3),
                              "y_pct": round(lb.cy / H * 100, 3)} for lb in labels],
            }, indent=1) + "\n")

            parts = []
            for c in diagram.callouts:
                p = c.part
                rows.append({
                    "model_number": model.number, "brand": model.brand, "diagram_id": diagram.id,
                    "page_name": diagram.title, "callout_number": c.number, "part_number": p.number,
                    "title": p.title, "part_url": _url(p.number), "price": f"{p.price:.2f}",
                    "availability_status": p.status, "replaced_by": p.replaced_by or "",
                    "image_path": image_rel.as_posix(),
                })
                parts.append({"callout_number": c.number, "part_number": p.number, "title": p.title,
                              "part_url": _url(p.number), "price": p.price, "availability_status": p.status,
                              "replaced_by": [p.replaced_by] if p.replaced_by else []})
            results["diagrams"].append({"diagram_id": diagram.id, "page_name": diagram.title,
                                        "image_path": image_rel.as_posix(), "parts": parts})

        (out / "images" / model_dir / "results.json").write_text(json.dumps(results, indent=1) + "\n")
        plate = out / "plates" / f"{model.dirname}.png"
        plate.parent.mkdir(parents=True, exist_ok=True)
        render_plate(model, seed).save(plate, optimize=True)

    with open(out / "catalog.csv", "w", newline="") as f:
        w = csv.DictWriter(f, fieldnames=CATALOG_COLUMNS, lineterminator="\n")
        w.writeheader()
        w.writerows(rows)

    replacements = cat.replacement_parts()
    with open(out / "listings.csv", "w", newline="") as f:
        w = csv.DictWriter(f, fieldnames=LISTING_COLUMNS, lineterminator="\n")
        w.writeheader()
        for p in replacements:
            w.writerow({"part_number": p.number, "title": p.title, "price": f"{p.price:.2f}",
                        "availability_status": p.status, "listing_url": _url(p.number),
                        "replaced_by": p.replaced_by or ""})

    return {
        "models": len(cat.models),
        "diagrams": sum(len(m.diagrams) for m in cat.models),
        "callouts": len(rows),
        "labels drawn": labels_total,
        "parts": len(cat.parts),
        "superseded": sum(1 for p in cat.parts.values() if p.replaced_by),
        "replacement listings": len(replacements),
    }


def main() -> None:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--out", type=Path, default=Path(__file__).resolve().parents[1] / "synthetic")
    p.add_argument("--seed", type=int, default=SEED)
    args = p.parse_args()
    stats = write(build_catalog(args.seed), args.out, args.seed)
    for k, v in stats.items():
        print(f"{k:>22}: {v}")


if __name__ == "__main__":
    main()
