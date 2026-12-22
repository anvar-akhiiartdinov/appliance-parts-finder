#!/usr/bin/env python3
"""Stage 1: run PaddleOCR over a diagram and cache every raw detection.

Deliberately does NO filtering. OCR is the slow part of the pipeline (seconds
per page on CPU) while the heuristics are the part that gets retuned; keeping
them in separate stages means iterating on a threshold is instant and never
requires re-running the model.

Output mirrors the raw-diagram tree at <ocr-cache>/{manufacturer}/{serial}/{name}.ocr.json:

    {"image": "...", "key": "Norvik/NVW4510SW0/NV240101-00001",
     "width": 2448, "height": 3168, "scale": 1.0,
     "detections": [{"text": "557", "rec_score": 0.99, "x1": .., ...}, ...]}

Coordinates are always in ORIGINAL image pixels — if --upscale was used, boxes
are divided back down so downstream stages never need to know about it.

For a whole tree, use run_pipeline.py instead: it loads the OCR model once rather
than paying ~10s of model-load per image.

Usage:
    python src/detect_callouts.py \
        --image ../data/synthetic/images/Norvik/NVW4510SW0/diagrams/NV240101-00001.png

    # Small/low-res source: upscale before detection.
    python src/detect_callouts.py \
        --image ../data/synthetic/images/Norvik/NVW4510SW0/diagrams/NV240101-00002.png \
        --upscale 2.0
"""
from __future__ import annotations

import argparse
import json
import sys
import time
from pathlib import Path


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    sys.path.insert(0, str(Path(__file__).parent))
    from paths import RAW_ROOT

    p = argparse.ArgumentParser(description=__doc__,
                                formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--image", required=True, help="Diagram image to process.")
    p.add_argument("--ocr-cache", default=".ocr_cache",
                   help="Where raw OCR detections are cached (not app output).")
    p.add_argument("--raw-root", default=str(RAW_ROOT),
                   help="Root of the diagram tree. The image's path relative to "
                        "this determines where its artifacts are written.")
    p.add_argument("--upscale", type=float, default=1.0,
                   help="Resize factor applied before OCR. Boxes are mapped "
                        "back to original coordinates.")
    p.add_argument("--blur", action="store_true",
                   help="Light Gaussian blur before OCR. Can help on 1-bit "
                        "bitonal line art, which has no anti-aliasing.")

    g = p.add_argument_group("PaddleOCR detector")
    g.add_argument("--det-limit-side-len", type=int, default=1600,
                   help="Detector input scaling target (default 1600).")
    g.add_argument("--det-limit-type", default="min", choices=["min", "max"],
                   help="'min' scales the SHORT side up to the target, which "
                        "keeps small numerals legible (default).")
    g.add_argument("--det-thresh", type=float, default=0.3,
                   help="Pixel-level binarization threshold.")
    g.add_argument("--det-box-thresh", type=float, default=0.5,
                   help="Box-level score threshold. Lower finds more.")
    g.add_argument("--det-unclip-ratio", type=float, default=1.8,
                   help="How far detected regions are expanded. Higher gives "
                        "the recognizer more margin around each numeral.")
    return p.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)

    image_path = Path(args.image)
    if not image_path.exists():
        print(f"error: image not found: {image_path}", file=sys.stderr)
        return 1

    # Imported here so --help works without the heavy ML stack installed.
    sys.path.insert(0, str(Path(__file__).parent))
    from ocr_engine import build_paddle_ocr, detect, load_image
    from paths import artifact_path, diagram_key

    img = load_image(image_path, upscale=args.upscale, blur=args.blur)
    h, w = img.shape[:2]
    orig_w = int(round(w / args.upscale))
    orig_h = int(round(h / args.upscale))
    print(f"Loaded {image_path.name}: {orig_w}x{orig_h}"
          + (f" -> {w}x{h} (upscale {args.upscale}x)" if args.upscale != 1.0 else ""))

    print("Loading PaddleOCR (first run downloads model weights)...")
    ocr = build_paddle_ocr(
        det_limit_side_len=args.det_limit_side_len,
        det_limit_type=args.det_limit_type,
        det_thresh=args.det_thresh,
        det_box_thresh=args.det_box_thresh,
        det_unclip_ratio=args.det_unclip_ratio,
    )

    t0 = time.time()
    dets = detect(ocr, img)
    elapsed = time.time() - t0

    # Map boxes back to original-image pixels so every later stage is
    # upscale-agnostic.
    if args.upscale != 1.0:
        s = args.upscale
        for d in dets:
            d.x1, d.y1 = int(d.x1 / s), int(d.y1 / s)
            d.x2, d.y2 = int(d.x2 / s), int(d.y2 / s)
            d.poly = [[x / s, y / s] for x, y in d.poly]

    key = diagram_key(image_path, Path(args.raw_root))
    out_path = artifact_path(Path(args.ocr_cache), key, ".ocr.json")
    out_path.write_text(json.dumps({
        "image": str(image_path),
        "key": key,
        "width": orig_w,
        "height": orig_h,
        "scale": args.upscale,
        "detections": [d.to_dict() for d in dets],
    }, indent=2))

    print(f"Found {len(dets)} raw text regions in {elapsed:.1f}s.")
    print(f"Wrote {out_path}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
