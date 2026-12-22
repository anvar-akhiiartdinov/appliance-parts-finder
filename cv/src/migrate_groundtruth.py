#!/usr/bin/env python3
"""Move flat ground-truth files into the {manufacturer}/{serial}/ tree.

The ground truth is hand-checked work and is worth carrying across a
reorganisation of data/raw_diagrams/ rather than re-deriving.

Matching is token-based so it survives either naming choice inside a serial
directory. A GT file's stem is split on '-' and '_', and it matches a diagram
whose key contains all of those tokens:

    G0606110-00001.gt.json   ->  {G0606110, 00001}
    GE/G0606110/00001.webp   ->  {GE, G0606110, 00001}   match
    GE/G0606110/G0606110-00001.webp                      match

Anything that matches zero diagrams, or more than one, is reported and left
alone — better to hand-place a few than to silently misfile hand-verified data.

Dry run by default. Pass --apply to actually move.

Usage:
    python src/migrate_groundtruth.py
    python src/migrate_groundtruth.py --apply
"""
from __future__ import annotations

import argparse
import re
import sys
from pathlib import Path

SPLIT_RE = re.compile(r"[-_]+")


def tokens(text: str) -> set[str]:
    return {t for t in SPLIT_RE.split(text) if t}


def main(argv: list[str] | None = None) -> int:
    sys.path.insert(0, str(Path(__file__).parent))
    from paths import RAW_ROOT

    p = argparse.ArgumentParser(description=__doc__,
                                formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--gt-dir", default="data/groundtruth")
    p.add_argument("--raw-root", default=str(RAW_ROOT))
    p.add_argument("--apply", action="store_true",
                   help="Actually move files (default is a dry run).")
    args = p.parse_args(argv)

    sys.path.insert(0, str(Path(__file__).parent))
    from paths import diagram_key, find_diagrams

    gt_dir, raw_root = Path(args.gt_dir), Path(args.raw_root)
    keys = [diagram_key(img, raw_root) for img in find_diagrams(raw_root)]
    if not keys:
        print(f"error: no diagrams under {raw_root}", file=sys.stderr)
        return 1

    # Only flat files at the top level need moving; anything already nested is done.
    flat = sorted(f for f in gt_dir.glob("*.gt.json") if f.parent == gt_dir)
    if not flat:
        print(f"Nothing to migrate: no flat .gt.json files in {gt_dir}")
        return 0

    moves, problems = [], []
    for gt_path in flat:
        stem = gt_path.name[: -len(".gt.json")]
        want = tokens(stem)
        hits = [k for k in keys if want <= tokens(k.replace("/", "-"))]

        if len(hits) == 1:
            target = gt_dir / f"{hits[0]}.gt.json"
            if target == gt_path:
                continue
            moves.append((gt_path, target))
        else:
            problems.append((gt_path, hits))

    for src, dst in moves:
        print(f"{'MOVE ' if args.apply else 'would move '}{src}  ->  {dst}")
        if args.apply:
            dst.parent.mkdir(parents=True, exist_ok=True)
            src.rename(dst)

    for gt_path, hits in problems:
        why = "no matching diagram" if not hits else f"ambiguous: {hits}"
        print(f"SKIP {gt_path} - {why}", file=sys.stderr)

    print(f"\n{len(moves)} moved" if args.apply else f"\n{len(moves)} to move")
    if problems:
        print(f"{len(problems)} need hand-placing", file=sys.stderr)
    if moves and not args.apply:
        print("Dry run - re-run with --apply to move them.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
