#!/usr/bin/env python3
"""Score hotspot JSON against ground truth.

Ground truth mirrors the raw-diagram tree at
data/groundtruth/{manufacturer}/{serial}/{name}.gt.json:

    {"image": "NV240101-00001.png",
     "callouts": [{"number": "557", "x_pct": 39.5, "y_pct": 15.8}, ...]}

Positions are deliberately approximate — they exist only to disambiguate which
predicted hotspot corresponds to which ground-truth callout, so that a diagram
carrying the same number twice is scored as two separate items. They are not
box annotations and no IoU is computed.

Three numbers matter, and they fail differently:
  - DETECTION RECALL  - of all callouts, how many were found, digits ignored?
    Low means the detector missed them or a filter rejected them; the overlay
    shows which.
  - CORRECT           - of all callouts, how many were found with the right
    number? The gap between this and recall is misreads.
  - PRECISION         - of the hotspots emitted, how many are a real callout with
    the right number? Low means the filter chain is too permissive; retune on
    cached OCR JSON.

F1 combines CORRECT and PRECISION. It covers reviewed diagrams only, when there
are any: an unreviewed diagram's ground truth is the pipeline's own output.

Usage:
    python src/evaluate.py
    python src/evaluate.py --verbose
    python src/evaluate.py --scope Norvik/NVW4510SW0      # one model only
"""
from __future__ import annotations

import argparse
import json
import math
import sys
from pathlib import Path


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    p = argparse.ArgumentParser(description=__doc__,
                                formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--hotspots-dir", default="outputs",
                   help="Root of the mirrored .hotspots.json tree.")
    p.add_argument("--gt-dir", default="data/groundtruth",
                   help="Root of the mirrored .gt.json tree.")
    p.add_argument("--scope", default=None, metavar="PREFIX",
                   help="Only score diagrams whose key starts with this, e.g. "
                        "'Norvik' or 'Norvik/NVW4510SW0'.")
    p.add_argument("--match-tol-pct", type=float, default=3.0,
                   help="Max centre distance for a match, in percent of the "
                        "image diagonal (default 3.0).")
    p.add_argument("--verbose", action="store_true",
                   help="List every miss and false positive with coordinates.")
    return p.parse_args(argv)


def _dist(a: dict, b: dict) -> float:
    return math.hypot(a["x_pct"] - b["x_pct"], a["y_pct"] - b["y_pct"])


def match(gt: list[dict], pred: list[dict], tol: float) -> tuple[list, list, list]:
    """Greedy nearest-centre matching, closest pairs first.

    Sorting all candidate pairs by distance before assigning avoids the failure
    mode of a first-come-first-served walk, where an early ground-truth item can
    claim a hotspot that sits far nearer to a later one — which matters
    precisely in the dense callout clusters this pipeline finds hardest.

    Returns (matches, missed_gt, false_positives).
    """
    pairs = sorted(
        ((_dist(g, p), gi, pi)
         for gi, g in enumerate(gt)
         for pi, p in enumerate(pred)
         if _dist(g, p) <= tol),
        key=lambda t: t[0],
    )

    gt_taken: dict[int, int] = {}
    pred_taken: set[int] = set()
    for _d, gi, pi in pairs:
        if gi in gt_taken or pi in pred_taken:
            continue
        gt_taken[gi] = pi
        pred_taken.add(pi)

    matches = [(gt[gi], pred[pi]) for gi, pi in sorted(gt_taken.items())]
    missed = [g for gi, g in enumerate(gt) if gi not in gt_taken]
    false_pos = [p for pi, p in enumerate(pred) if pi not in pred_taken]
    return matches, missed, false_pos


def evaluate_one(key: str, gt_path: Path, hs_path: Path, tol_pct: float) -> dict:
    gt_doc = json.loads(gt_path.read_text())
    gt = gt_doc["callouts"]
    pred = json.loads(hs_path.read_text())

    # Tolerance is given as a share of the diagonal; percentage coordinates make
    # that diagonal sqrt(100^2 + 100^2) regardless of the image's real pixel size.
    tol = tol_pct / 100.0 * math.hypot(100.0, 100.0)
    matches, missed, false_pos = match(gt, pred, tol)

    correct = [(g, p) for g, p in matches if str(g["number"]) == str(p["number"])]
    misread = [(g, p) for g, p in matches if str(g["number"]) != str(p["number"])]

    return {
        "key": key,
        "reviewed": bool(gt_doc.get("reviewed", False)),
        "n_gt": len(gt),
        "n_pred": len(pred),
        "n_matched": len(matches),
        "n_correct": len(correct),
        "missed": missed,
        "misread": misread,
        "false_pos": false_pos,
    }


def _pct(num: int, den: int) -> str:
    return f"{num / den * 100:5.1f}%" if den else "    - "


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)

    gt_dir, hs_dir = Path(args.gt_dir), Path(args.hotspots_dir)
    # rglob, not glob: ground truth mirrors the {manufacturer}/{serial}/ tree.
    gt_files = sorted(gt_dir.rglob("*.gt.json"))
    if not gt_files:
        print(f"error: no ground truth found under {gt_dir}", file=sys.stderr)
        return 1

    results = []
    for gt_path in gt_files:
        rel = gt_path.relative_to(gt_dir)
        key = rel.as_posix()[: -len(".gt.json")]
        if args.scope and not key.startswith(args.scope):
            continue
        hs_path = hs_dir / f"{key}.hotspots.json"
        if not hs_path.exists():
            print(f"warning: no hotspots for {key}, skipping", file=sys.stderr)
            continue
        results.append(evaluate_one(key, gt_path, hs_path, args.match_tol_pct))

    if not results:
        print("error: nothing to evaluate", file=sys.stderr)
        return 1

    width = max(len("diagram"), max(len(r["key"]) for r in results))

    def _row(label, res):
        gt = sum(r["n_gt"] for r in res)
        pred = sum(r["n_pred"] for r in res)
        matched = sum(r["n_matched"] for r in res)
        correct = sum(r["n_correct"] for r in res)
        print(f"{label:<{width}} {gt:>4} {pred:>5} {_pct(matched, gt):>8} "
              f"{_pct(correct, gt):>10} {_pct(correct, pred):>10}")

    print(f"{'diagram':<{width}} {'GT':>4} {'pred':>5} {'recall':>8} "
          f"{'correct':>10} {'precision':>10}")
    print("-" * (width + 42))
    for r in results:
        mark = "" if r["reviewed"] else "  (seeded)"
        print(f"{r['key'] + mark:<{width}} {r['n_gt']:>4} {r['n_pred']:>5} "
              f"{_pct(r['n_matched'], r['n_gt']):>8} "
              f"{_pct(r['n_correct'], r['n_gt']):>10} "
              f"{_pct(r['n_correct'], r['n_pred']):>10}")

    print("-" * (width + 42))
    reviewed = [r for r in results if r["reviewed"]]
    seeded = [r for r in results if not r["reviewed"]]
    # Reported apart on purpose. A seeded diagram's ground truth IS the
    # pipeline's own output, so it scores ~100% by construction and is not
    # evidence of anything. Only the reviewed rows measure accuracy.
    if reviewed:
        _row("REVIEWED", reviewed)
    if seeded:
        _row("seeded only", seeded)
    _row("TOTAL", results)

    # The summary follows the same rule: seeded diagrams would inflate it.
    scored = reviewed or results
    tot_gt = sum(r["n_gt"] for r in scored)
    tot_pred = sum(r["n_pred"] for r in scored)
    tot_matched = sum(r["n_matched"] for r in scored)
    tot_correct = sum(r["n_correct"] for r in scored)
    scope = f"{len(scored)} {'reviewed' if reviewed else 'unreviewed'} diagram(s)"

    recall = tot_correct / tot_gt if tot_gt else 0.0
    precision = tot_correct / tot_pred if tot_pred else 0.0
    f1 = 2 * recall * precision / (recall + precision) if (recall + precision) else 0.0
    print(f"\nEnd-to-end F1 over {scope} "
          f"(correct digits, correct place): {f1 * 100:.1f}%")
    print(f"Detection recall {tot_matched}/{tot_gt}, "
          f"misread {sum(len(r['misread']) for r in scored)}, "
          f"false positives {sum(len(r['false_pos']) for r in scored)}")

    if args.verbose:
        for r in results:
            if not (r["missed"] or r["misread"] or r["false_pos"]):
                continue
            print(f"\n--- {r['key']} ---")
            for g in r["missed"]:
                print(f"  MISSED  {g['number']:>4} at "
                      f"({g['x_pct']:.1f}%, {g['y_pct']:.1f}%)")
            for g, p in r["misread"]:
                print(f"  MISREAD {g['number']:>4} -> {p['number']} at "
                      f"({g['x_pct']:.1f}%, {g['y_pct']:.1f}%) "
                      f"ocr_conf={p['ocr_conf']}")
            for p in r["false_pos"]:
                print(f"  FALSE+  {str(p['number']):>4} at "
                      f"({p['x_pct']:.1f}%, {p['y_pct']:.1f}%) "
                      f"ocr_conf={p['ocr_conf']}")

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
