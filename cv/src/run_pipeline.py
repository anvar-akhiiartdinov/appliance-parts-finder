#!/usr/bin/env python3
"""Run the whole pipeline over the diagram tree.

Reads the raw diagram tree — {raw}/{brand}/{model}/diagrams/ —
and, for each diagram, runs OCR -> filters -> hotspots -> overlay -> clickable
HTML, mirroring the tree into outputs/ (the redundant `diagrams/` level is
dropped, so keys read {brand}/{model}/{diagram}).

Defaults to the synthetic catalog's images (../data/synthetic/images); point
--raw-root or $RAW_DIAGRAMS_ROOT elsewhere for another tree.

Prefer this over looping the individual stage CLIs in a shell: PaddleOCR is
constructed once for the whole run instead of once per image, which saves about
ten seconds of model load per diagram.

Two flags carry most of the day-to-day value:
  --skip-ocr   reuse cached .ocr.json from .ocr_cache/ and only re-run
               filters/overlay/HTML. This is the fast loop for tuning
               thresholds — seconds, not minutes.
  --scope      restrict to a brand or a single model.

Raw OCR detections are cached under .ocr_cache/ (not outputs/) since they're
an internal speed optimization, not app-facing output.

The part table for each diagram comes from the model's results.json for that
model, sliced per diagram and cached under .parts_cache/; a parts.json beside
the diagrams, then data/parts.json, are the fallbacks.

Usage:
    python src/run_pipeline.py                          # everything
    python src/run_pipeline.py --scope ge               # one brand
    python src/run_pipeline.py --scope Norvik/NVW4510SW0  # one model
    python src/run_pipeline.py --skip-ocr               # retune filters only
    python src/run_pipeline.py --no-html                # skip stage 3
"""
from __future__ import annotations

import argparse
import json
import subprocess
import sys
import time
from pathlib import Path


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    sys.path.insert(0, str(Path(__file__).parent))
    from filters import add_filter_args
    from paths import OCR_CACHE_ROOT, PARTS_CACHE_ROOT, RAW_ROOT

    p = argparse.ArgumentParser(description=__doc__,
                                formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--raw-root", default=str(RAW_ROOT),
                   help="Root of the raw diagram tree (default: %(default)s).")
    p.add_argument("--out", default="outputs", help="Output root.")
    p.add_argument("--ocr-cache", default=str(OCR_CACHE_ROOT),
                   help="Where raw OCR detections are cached (not app output).")
    p.add_argument("--parts-cache", default=str(PARTS_CACHE_ROOT),
                   help="Where per-diagram part tables sliced out of the "
                        "model's results.json are cached.")
    p.add_argument("--parts", default="data/parts.json",
                   help="Fallback part table when a model has no parts of its own.")
    p.add_argument("--scope", default=None, metavar="PREFIX",
                   help="Limit to a key prefix: 'Norvik' or 'Norvik/NVW4510SW0'.")
    p.add_argument("--skip-ocr", action="store_true",
                   help="Reuse cached .ocr.json instead of re-running the model.")
    p.add_argument("--no-overlay", action="store_true",
                   help="Skip the debug overlay PNGs.")
    p.add_argument("--no-html", action="store_true",
                   help="Skip building the clickable HTML pages.")
    p.add_argument("--ocr-min-conf", type=float, default=0.30,
                   help="Reads below this become number=null for manual review.")

    g = p.add_argument_group("preprocessing")
    g.add_argument("--upscale", type=float, default=1.0,
                   help="Resize factor before OCR. Try 2.0 on low-res sources.")
    g.add_argument("--blur", action="store_true",
                   help="Light Gaussian blur before OCR (1-bit line art).")

    d = p.add_argument_group("PaddleOCR detector")
    d.add_argument("--det-limit-side-len", type=int, default=1600)
    d.add_argument("--det-limit-type", default="min", choices=["min", "max"])
    d.add_argument("--det-thresh", type=float, default=0.3)
    d.add_argument("--det-box-thresh", type=float, default=0.5)
    d.add_argument("--det-unclip-ratio", type=float, default=1.8)

    add_filter_args(p)
    return p.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)

    sys.path.insert(0, str(Path(__file__).parent))
    from paths import artifact_path, diagram_key, find_diagrams, parts_for

    raw_root, out_root, ocr_cache_root = Path(args.raw_root), Path(args.out), Path(args.ocr_cache)
    parts_cache_root = Path(args.parts_cache)
    if not raw_root.exists():
        print(f"error: diagram tree not found: {raw_root}\n"
              f"       point --raw-root or $RAW_DIAGRAMS_ROOT at the "
              f"raw diagram tree (run data/generator first)", file=sys.stderr)
        return 1

    images = find_diagrams(raw_root)
    if args.scope:
        images = [p for p in images
                  if diagram_key(p, raw_root).startswith(args.scope)]
    if not images:
        where = f"{raw_root}" + (f" (scope '{args.scope}')" if args.scope else "")
        print(f"error: no diagrams found under {where}", file=sys.stderr)
        return 1

    print(f"{len(images)} diagram(s) under {raw_root}"
          + (f", scope '{args.scope}'" if args.scope else ""))

    # Heavy imports and model construction happen once for the whole run.
    from build_hotspots import to_hotspots
    from filters import apply_filters, config_from_args
    from ocr_engine import Detection, build_paddle_ocr, detect, load_image
    from overlay import write_overlay

    cfg = config_from_args(args)

    ocr = None
    if not args.skip_ocr:
        print("Loading PaddleOCR (first run downloads model weights)...")
        ocr = build_paddle_ocr(
            det_limit_side_len=args.det_limit_side_len,
            det_limit_type=args.det_limit_type,
            det_thresh=args.det_thresh,
            det_box_thresh=args.det_box_thresh,
            det_unclip_ratio=args.det_unclip_ratio,
        )

    totals = {"images": 0, "callouts": 0, "unread": 0, "failed": 0}
    t_start = time.time()

    for image_path in images:
        key = diagram_key(image_path, raw_root)
        ocr_path = artifact_path(ocr_cache_root, key, ".ocr.json")

        try:
            if args.skip_ocr:
                if not ocr_path.exists():
                    print(f"  {key}: no cached OCR, skipping", file=sys.stderr)
                    totals["failed"] += 1
                    continue
                payload = json.loads(ocr_path.read_text())
                width, height = payload["width"], payload["height"]
                dets = [Detection.from_dict(d) for d in payload["detections"]]
            else:
                img = load_image(image_path, upscale=args.upscale, blur=args.blur)
                h, w = img.shape[:2]
                width = int(round(w / args.upscale))
                height = int(round(h / args.upscale))

                t0 = time.time()
                dets = detect(ocr, img)
                elapsed = time.time() - t0

                # Map boxes back to original pixels so later stages never need
                # to know whether --upscale was used.
                if args.upscale != 1.0:
                    s = args.upscale
                    for d in dets:
                        d.x1, d.y1 = int(d.x1 / s), int(d.y1 / s)
                        d.x2, d.y2 = int(d.x2 / s), int(d.y2 / s)
                        d.poly = [[x / s, y / s] for x, y in d.poly]

                ocr_path.write_text(json.dumps({
                    "image": str(image_path),
                    "key": key,
                    "width": width,
                    "height": height,
                    "scale": args.upscale,
                    "detections": [d.to_dict() for d in dets],
                }, indent=2))
                print(f"  {key}: {len(dets)} regions in {elapsed:.1f}s")

            summary = apply_filters(dets, cfg, width, height)
            hotspots = to_hotspots(dets, width, height, args.ocr_min_conf)
            artifact_path(out_root, key, ".hotspots.json").write_text(
                json.dumps(hotspots, indent=2))

            unread = sum(1 for hs in hotspots if hs["number"] is None)
            med = summary["median_height"]
            scale_note = f", median glyph {med:.0f}px" if med else ""
            print(f"  {key}: {summary['kept']} callouts "
                  f"({unread} low-confidence){scale_note}")
            if summary["rejected_by"]:
                breakdown = ", ".join(f"{k}={v}"
                                      for k, v in summary["rejected_by"].items())
                print(f"      rejected: {breakdown}")

            if not args.no_overlay:
                write_overlay(image_path, dets,
                              artifact_path(out_root, key, ".overlay.png"))

            if not args.no_html:
                parts_path = parts_for(image_path, raw_root, Path(args.parts),
                                       parts_cache_root)
                if parts_path is None:
                    print(f"      no parts table for {key}, skipping HTML",
                          file=sys.stderr)
                else:
                    html_path = artifact_path(out_root, key, ".html")
                    subprocess.run([
                        sys.executable, str(Path(__file__).with_name("build_html.py")),
                        "--image", str(image_path),
                        "--hotspots", str(artifact_path(out_root, key, ".hotspots.json")),
                        "--parts", str(parts_path),
                        "--out", str(html_path.parent),
                        "--title", key,
                    ], check=True, stdout=subprocess.DEVNULL)

            totals["images"] += 1
            totals["callouts"] += summary["kept"]
            totals["unread"] += unread

        except Exception as exc:  # keep going; one bad page shouldn't stop a batch
            print(f"  {key}: FAILED - {exc}", file=sys.stderr)
            totals["failed"] += 1

    print(f"\n{totals['images']} diagram(s), {totals['callouts']} callouts "
          f"({totals['unread']} low-confidence), {totals['failed']} failed, "
          f"{time.time() - t_start:.1f}s total")
    print(f"Artifacts under {out_root}/")
    return 1 if totals["failed"] and not totals["images"] else 0


if __name__ == "__main__":
    raise SystemExit(main())
