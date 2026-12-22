#!/usr/bin/env python3
"""Debug renderer: draw the filter chain's verdict on top of the diagram.

Green box + the read number  = kept, became a hotspot.
Red box + a short reason     = rejected, with the filter that rejected it.

This is the primary artifact for judging whether the OCR-first approach works.
The metrics in evaluate.py say how well it did; this says *why*.

Usage:
    python src/overlay.py --ocr .ocr_cache/NV240101-00001.ocr.json --out outputs/
"""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

KEPT_COLOR = (0, 170, 0)       # BGR green
REJECT_COLOR = (0, 0, 220)     # BGR red


def render(img, dets, scale: float = 1.0):
    """Draw every detection onto a copy of `img`. Returns the annotated image."""
    import cv2

    out = img.copy()
    thickness = max(1, int(round(2 * scale)))
    font_scale = 0.5 * scale

    # Rejected first, so kept boxes and their labels draw on top.
    for d in sorted(dets, key=lambda d: d.kept):
        color = KEPT_COLOR if d.kept else REJECT_COLOR
        cv2.rectangle(out, (d.x1, d.y1), (d.x2, d.y2), color, thickness)

        if d.kept:
            label = d.normalized or d.text
        else:
            # Keep the reason short enough to stay readable at page scale.
            label = (d.reject or "?").split("(")[0]

        (tw, th), _ = cv2.getTextSize(label, cv2.FONT_HERSHEY_SIMPLEX,
                                      font_scale, thickness)
        ty = d.y1 - int(4 * scale)
        if ty - th < 0:                 # would run off the top edge
            ty = d.y2 + th + int(4 * scale)
        cv2.rectangle(out, (d.x1, ty - th - int(3 * scale)),
                      (d.x1 + tw + int(4 * scale), ty + int(2 * scale)),
                      color, -1)
        cv2.putText(out, label, (d.x1 + int(2 * scale), ty),
                    cv2.FONT_HERSHEY_SIMPLEX, font_scale, (255, 255, 255),
                    thickness, cv2.LINE_AA)

    return out


def write_overlay(image_path: Path, dets, out_path: Path) -> None:
    """Render and save an overlay PNG for one diagram."""
    import cv2
    from ocr_engine import load_image

    img = load_image(image_path)
    # Annotations are sized relative to the page so a 1000px WebP and a 2448px
    # PNG both come out legible.
    scale = max(1.0, min(img.shape[0], img.shape[1]) / 1000.0)
    cv2.imwrite(str(out_path), render(img, dets, scale))


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser(description=__doc__,
                                formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--ocr", required=True,
                   help="Raw OCR JSON from detect_callouts.py.")
    p.add_argument("--out", default="outputs", help="Output directory.")
    args = p.parse_args(argv)

    sys.path.insert(0, str(Path(__file__).parent))
    from filters import FilterConfig, apply_filters
    from ocr_engine import Detection
    from paths import artifact_path

    payload = json.loads(Path(args.ocr).read_text())
    dets = [Detection.from_dict(d) for d in payload["detections"]]
    apply_filters(dets, FilterConfig(), payload["width"], payload["height"])

    image_path = Path(payload["image"])
    key = payload.get("key", image_path.stem)
    out_path = artifact_path(Path(args.out), key, ".overlay.png")
    write_overlay(image_path, dets, out_path)
    print(f"Wrote {out_path}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
