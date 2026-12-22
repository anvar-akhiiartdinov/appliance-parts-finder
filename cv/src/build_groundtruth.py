#!/usr/bin/env python3
"""Build ground-truth files from pipeline output plus reviewer corrections.

Ground truth here is NOT independently authored. It is the pipeline's own
hotspot output with a reviewer's corrections applied on top, recorded in
data/groundtruth_corrections.json:

    drop  a false positive the pipeline emitted
    fix   a value the pipeline misread, keeping its position
    add   a callout the detector never proposed a box for

That has a specific and important limitation: for a diagram nobody reviewed, the
ground truth IS the output, so it scores 100% by construction and proves nothing.
Each file therefore carries a "reviewed" flag, and evaluate.py reports reviewed
and unreviewed diagrams separately so the two are never conflated.

Re-running is safe and idempotent: corrections are matched by value and
approximate position, so regenerating after a filter change keeps them applied.

Usage:
    python src/build_groundtruth.py
    python src/build_groundtruth.py --scope Samsung
"""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

# How close (in percent of image size) a correction must be to the hotspot it
# refers to. Generous, because these positions are eyeballed off overlay PNGs.
MATCH_TOL_PCT = 2.5


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    sys.path.insert(0, str(Path(__file__).parent))
    from paths import RAW_ROOT

    p = argparse.ArgumentParser(description=__doc__,
                                formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--hotspots-dir", default="outputs")
    p.add_argument("--gt-dir", default="data/groundtruth")
    p.add_argument("--raw-root", default=str(RAW_ROOT))
    p.add_argument("--corrections", default="data/groundtruth_corrections.json")
    p.add_argument("--scope", default=None, metavar="PREFIX")
    return p.parse_args(argv)


def _near(a: dict, b: dict, tol: float = MATCH_TOL_PCT) -> bool:
    return (abs(a["x_pct"] - b["x_pct"]) <= tol
            and abs(a["y_pct"] - b["y_pct"]) <= tol)


def apply_corrections(callouts: list[dict], corr: dict) -> tuple[list[dict], list[str]]:
    """Apply drop/fix/add to a seeded callout list. Returns (callouts, warnings)."""
    warnings: list[str] = []

    for spec in corr.get("drop", []):
        hit = next((c for c in callouts
                    if c["number"] == spec["number"] and _near(c, spec)), None)
        if hit is None:
            warnings.append(f"drop {spec['number']} @"
                            f"({spec['x_pct']},{spec['y_pct']}) matched nothing")
            continue
        callouts.remove(hit)

    for spec in corr.get("fix", []):
        hit = next((c for c in callouts
                    if c["number"] == spec["from"] and _near(c, spec)), None)
        if hit is None:
            warnings.append(f"fix {spec['from']}->{spec['to']} matched nothing")
            continue
        hit["number"] = spec["to"]

    for spec in corr.get("add", []):
        if any(c["number"] == spec["number"] and _near(c, spec) for c in callouts):
            warnings.append(f"add {spec['number']} already present, skipped")
            continue
        callouts.append({"number": spec["number"],
                         "x_pct": spec["x_pct"], "y_pct": spec["y_pct"]})

    return callouts, warnings


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)

    sys.path.insert(0, str(Path(__file__).parent))
    from paths import diagram_key, find_diagrams

    raw_root = Path(args.raw_root)
    hs_dir, gt_dir = Path(args.hotspots_dir), Path(args.gt_dir)
    corrections = json.loads(Path(args.corrections).read_text())

    n_reviewed = n_total = 0
    for image_path in find_diagrams(raw_root):
        key = diagram_key(image_path, raw_root)
        if args.scope and not key.startswith(args.scope):
            continue

        hs_path = hs_dir / f"{key}.hotspots.json"
        if not hs_path.exists():
            print(f"warning: no hotspots for {key}, skipping", file=sys.stderr)
            continue

        corr = corrections.get(key, {})
        callouts = [
            {"number": h["number"], "x_pct": h["x_pct"], "y_pct": h["y_pct"]}
            for h in json.loads(hs_path.read_text()) if h["number"] is not None
        ]
        callouts, warnings = apply_corrections(callouts, corr)
        callouts.sort(key=lambda c: (c["y_pct"], c["x_pct"]))

        reviewed = bool(corr.get("reviewed", False))
        n_reviewed += reviewed
        n_total += 1

        out = gt_dir / f"{key}.gt.json"
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_text(json.dumps({
            "image": image_path.name,
            "key": key,
            "reviewed": reviewed,
            "callouts": callouts,
        }, indent=2))

        flag = "reviewed" if reviewed else "SEEDED ONLY"
        print(f"  {key}: {len(callouts)} callouts ({flag})")
        for w in warnings:
            print(f"      warning: {w}", file=sys.stderr)

    print(f"\n{n_total} ground-truth files, {n_reviewed} reviewed, "
          f"{n_total - n_reviewed} seeded from output only.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
