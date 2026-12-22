"""Assemble the demo bucket's objects from the detector's output.

    python seed/build_r2.py        # cv/outputs + synthetic/groundtruth -> synthetic/r2

For each diagram, copies the detector's clickable HTML (the Worker extracts the
image from it) and writes its hotspot file. Callouts the detector missed are
filled in from the generator's ground truth, and the count is printed, so the
demo shows every callout while the README can say exactly how many came from
the detector. A detection is matched to a ground-truth callout when the digits
agree and it lies within --tol-pct of the page diagonal, as in cv/src/evaluate.py.
"""
from __future__ import annotations

import argparse
import json
import math
import shutil
import sys
from pathlib import Path

DATA = Path(__file__).resolve().parents[1]
REPO = DATA.parent


def merge(gt: list[dict], pred: list[dict], tol: float) -> tuple[list[dict], int]:
    """Detector hotspots plus any ground-truth callout no detection matches."""
    unmatched = list(range(len(pred)))
    filled = []
    for g in gt:
        best, best_d = None, tol
        for i in unmatched:
            p = pred[i]
            if str(p.get("number")) != g["number"] or p.get("x_pct") is None:
                continue
            d = math.hypot(p["x_pct"] - g["x_pct"], p["y_pct"] - g["y_pct"])
            if d <= best_d:
                best, best_d = i, d
        if best is None:
            filled.append({"number": g["number"], "x_pct": g["x_pct"], "y_pct": g["y_pct"],
                           "box_conf": None, "ocr_conf": None, "source": "ground_truth"})
        else:
            unmatched.remove(best)
    return pred + filled, len(filled)


def main() -> int:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--hotspots-dir", type=Path, default=REPO / "cv" / "outputs")
    p.add_argument("--gt-dir", type=Path, default=DATA / "synthetic" / "groundtruth")
    p.add_argument("--out", type=Path, default=DATA / "synthetic" / "r2")
    p.add_argument("--tol-pct", type=float, default=3.0 * math.sqrt(2),
                   help="match radius in percent units (default: 3%% of the diagonal, as evaluate.py)")
    args = p.parse_args()

    total = filled_total = missing_html = 0
    for gt_path in sorted(args.gt_dir.rglob("*.gt.json")):
        key = gt_path.relative_to(args.gt_dir).as_posix()[: -len(".gt.json")]
        hs_path = args.hotspots_dir / f"{key}.hotspots.json"
        html_path = args.hotspots_dir / f"{key}.html"
        if not html_path.exists():
            print(f"missing detector output for {key}", file=sys.stderr)
            missing_html += 1
            continue
        gt = json.loads(gt_path.read_text())["callouts"]
        pred = json.loads(hs_path.read_text()) if hs_path.exists() else []
        merged, filled = merge(gt, pred, args.tol_pct)
        total += len(gt)
        filled_total += filled

        out = args.out / key
        out.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(html_path, out.with_suffix(".html"))
        out.with_name(out.name + ".hotspots.json").write_text(json.dumps(merged, indent=1) + "\n")

    print(f"{total} ground-truth callouts; {total - filled_total} from the detector, "
          f"{filled_total} filled from ground truth")
    return 1 if missing_html else 0


if __name__ == "__main__":
    sys.exit(main())
