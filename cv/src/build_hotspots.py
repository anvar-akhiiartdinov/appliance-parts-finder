#!/usr/bin/env python3
"""Stage 2: filter raw OCR detections down to callouts and emit hotspot JSON.

The output schema is byte-for-byte what the existing build_html.py expects:

    [{"number": "557", "x_pct": 41.2, "y_pct": 63.5,
      "box_conf": 0.98, "ocr_conf": 0.99}, ...]

That compatibility is deliberate. The HTML stage was written for the YOLO +
EasyOCR pipeline and needs no changes to consume this one, which keeps the two
approaches swappable and makes the comparison honest.

Two conventions carried over from that pipeline:
  - The list is NOT deduplicated by number. The same callout can legitimately
    appear twice on a page (a part used in two symmetric places), and each
    occurrence is its own clickable hotspot.
  - Reads below --ocr-min-conf are kept with number=null rather than dropped,
    so template.html renders them red for manual review instead of losing them.

Usage:
    python src/build_hotspots.py --ocr .ocr_cache/NV240101-00001.ocr.json --out outputs/

    # Retune a threshold without re-running OCR:
    python src/build_hotspots.py --ocr .ocr_cache/NV240101-00001.ocr.json \
        --out outputs/ --size-band-hi 2.0 --no-isolation
"""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    sys.path.insert(0, str(Path(__file__).parent))
    from filters import add_filter_args

    p = argparse.ArgumentParser(description=__doc__,
                                formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--ocr", required=True,
                   help="Raw OCR JSON produced by detect_callouts.py.")
    p.add_argument("--out", default="outputs", help="Output directory.")
    p.add_argument("--ocr-min-conf", type=float, default=0.30,
                   help="Reads below this are emitted with number=null so they "
                        "surface for review rather than vanishing.")
    p.add_argument("--no-overlay", action="store_true",
                   help="Skip writing the debug overlay PNG.")
    add_filter_args(p)
    return p.parse_args(argv)


def to_hotspots(dets, width: int, height: int, ocr_min_conf: float) -> list[dict]:
    """Convert kept detections into the hotspot schema, in a stable order."""
    hotspots = []
    for d in dets:
        if not d.kept:
            continue
        number = d.normalized
        if d.rec_score < ocr_min_conf:
            number = None  # keep the hotspot for review, but flag it as unread
        hotspots.append({
            "number": number,
            "x_pct": round(d.cx / width * 100, 3),
            "y_pct": round(d.cy / height * 100, 3),
            "box_conf": round(d.det_score, 4),
            "ocr_conf": round(d.rec_score, 4),
        })

    # Deterministic order (top-to-bottom, left-to-right) for stable diffs.
    hotspots.sort(key=lambda hs: (hs["y_pct"], hs["x_pct"]))
    return hotspots


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)

    ocr_path = Path(args.ocr)
    if not ocr_path.exists():
        print(f"error: OCR JSON not found: {ocr_path}", file=sys.stderr)
        return 1

    sys.path.insert(0, str(Path(__file__).parent))
    from filters import apply_filters, config_from_args
    from ocr_engine import Detection
    from paths import artifact_path

    payload = json.loads(ocr_path.read_text())
    width, height = payload["width"], payload["height"]
    dets = [Detection.from_dict(d) for d in payload["detections"]]

    cfg = config_from_args(args)
    summary = apply_filters(dets, cfg, width, height)

    hotspots = to_hotspots(dets, width, height, args.ocr_min_conf)

    image_path = Path(payload["image"])
    # Stage 1 recorded where this diagram lives in the tree; reuse it rather
    # than re-deriving, so both stages agree even if --raw-root differed.
    key = payload.get("key", image_path.stem)
    out_path = artifact_path(Path(args.out), key, ".hotspots.json")
    out_path.write_text(json.dumps(hotspots, indent=2))

    med = summary["median_height"]
    unread = sum(1 for hs in hotspots if hs["number"] is None)
    scale_note = f", median glyph height {med:.0f}px" if med else ""
    print(f"{key}: {summary['total']} regions -> "
          f"{summary['kept']} callouts ({unread} low-confidence){scale_note}")
    if summary["rejected_by"]:
        breakdown = ", ".join(f"{k}={v}" for k, v in summary["rejected_by"].items())
        print(f"  rejected: {breakdown}")
    print(f"Wrote {out_path}")

    if not args.no_overlay:
        from overlay import write_overlay
        overlay_path = artifact_path(Path(args.out), key, ".overlay.png")
        write_overlay(image_path, dets, overlay_path)
        print(f"Wrote {overlay_path}")

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
