#!/usr/bin/env python3
"""Stage 3 of the pipeline: render a self-contained clickable diagram.

Takes the diagram image + the hotspot JSON from infer_and_read.py + a parts
table, and emits a single portable HTML file (image base64-embedded, no external
assets). Clicking a hotspot shows the mapped part in a side panel.

The overlay is data-driven: it reads coordinates from the JSON rather than
hardcoding them, so it can be regenerated per diagram automatically.

Duplicate numbers are supported: many hotspots may share a number, and they all
resolve to the same parts.json entry (many-to-one). Hotspots whose number could
not be read (number=null) render in red and are labeled for manual review.

Usage:
    python src/build_html.py \
        --image ../data/synthetic/images/Norvik/NVW4510SW0/diagrams/NV240101-00002.png \
        --hotspots outputs/Norvik/NVW4510SW0/NV240101-00002.hotspots.json \
        --parts .parts_cache/Norvik/NVW4510SW0/NV240101-00002.parts.json \
        --out outputs/
"""
from __future__ import annotations

import argparse
import base64
import json
import mimetypes
import sys
from pathlib import Path

TEMPLATE = Path(__file__).with_name("template.html")


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    p = argparse.ArgumentParser(description=__doc__,
                                formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--image", required=True, help="Diagram image (embedded inline).")
    p.add_argument("--hotspots", required=True,
                   help="Hotspot JSON produced by infer_and_read.py.")
    p.add_argument("--parts", required=True,
                   help="Part metadata JSON keyed by callout number.")
    p.add_argument("--out", default="outputs", help="Output directory.")
    p.add_argument("--title", default=None,
                   help="Page title (defaults to the image filename).")
    return p.parse_args(argv)


def image_data_uri(path: Path) -> str:
    mime = mimetypes.guess_type(str(path))[0] or "image/png"
    b64 = base64.b64encode(path.read_bytes()).decode("ascii")
    return f"data:{mime};base64,{b64}"


def load_parts(path: Path) -> dict:
    parts = json.loads(path.read_text())
    # Drop the documentation key so it never leaks into the page.
    parts.pop("_comment", None)
    return parts


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)

    image_path = Path(args.image)
    hotspots_path = Path(args.hotspots)
    parts_path = Path(args.parts)
    for label, pth in (("image", image_path), ("hotspots", hotspots_path),
                       ("parts", parts_path)):
        if not pth.exists():
            print(f"error: {label} not found: {pth}", file=sys.stderr)
            return 1

    hotspots = json.loads(hotspots_path.read_text())
    parts = load_parts(parts_path)
    title = args.title or image_path.stem

    html = TEMPLATE.read_text()
    replacements = {
        "__TITLE__": title,
        "__IMAGE_DATA_URI__": image_data_uri(image_path),
        "__HOTSPOTS_JSON__": json.dumps(hotspots),
        "__PARTS_JSON__": json.dumps(parts),
    }
    for key, value in replacements.items():
        html = html.replace(key, value)

    out_dir = Path(args.out)
    out_dir.mkdir(parents=True, exist_ok=True)
    out_path = out_dir / f"{image_path.stem}.html"
    out_path.write_text(html)

    mapped = sum(1 for hs in hotspots
                 if hs.get("number") is not None and str(hs["number"]) in parts)
    print(f"Rendered {len(hotspots)} hotspots ({mapped} mapped to parts).")
    print(f"Wrote {out_path}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
