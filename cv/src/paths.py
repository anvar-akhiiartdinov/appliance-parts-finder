#!/usr/bin/env python3
"""Path conventions shared by every stage of the pipeline.

Source diagrams sit in a raw tree organised by model (data/generator writes
one for the synthetic catalog):

    {raw}/{brand}/{model}/diagrams/{diagram}.{ext}
    {raw}/{brand}/{model}/results.json      # part tables, per diagram

Every artifact a stage produces mirrors that tree under its own root, so a
diagram's identity is simply its path relative to the raw-diagram root with the
extension dropped — the "key". The `diagrams/` level is squeezed out of the key
since it carries no information:

    .../images/Norvik/NVW4510SW0/diagrams/NV240101-00001.png
        ->  key "Norvik/NVW4510SW0/NV240101-00001"
    data/groundtruth/Norvik/NVW4510SW0/NV240101-00001.gt.json
    .ocr_cache/Norvik/NVW4510SW0/NV240101-00001.ocr.json
    outputs/Norvik/NVW4510SW0/NV240101-00001.hotspots.json
    outputs/Norvik/NVW4510SW0/NV240101-00001.overlay.png
    outputs/Norvik/NVW4510SW0/NV240101-00001.html

.ocr.json is raw-model output cached purely to make --skip-ocr fast; it isn't
consumed by anything downstream of this pipeline, so it lives under its own
root instead of outputs/.

Keying on the relative path rather than the bare filename is what makes it safe
for two models to both contain a diagram called `00001.jpg`.
"""
from __future__ import annotations

import json
import os
from pathlib import Path

# The synthetic catalog's images by default; RAW_DIAGRAMS_ROOT overrides it.
_REPO = Path(__file__).resolve().parents[1]
RAW_ROOT = Path(os.environ.get(
    "RAW_DIAGRAMS_ROOT", _REPO.parent / "data" / "synthetic" / "images"))
GT_ROOT = Path("data/groundtruth")
OUT_ROOT = Path("outputs")
OCR_CACHE_ROOT = Path(".ocr_cache")
# Per-diagram part tables derived from the model's results.json. Generated,
# so it sits beside the OCR cache rather than in data/.
PARTS_CACHE_ROOT = Path(".parts_cache")

# Diagram formats seen in the corpus. Anything else in the tree (results.json,
# callouts_flat.csv, .DS_Store, stray notes) is ignored by the tree walker.
IMAGE_SUFFIXES = {".png", ".webp", ".avif", ".jpg", ".jpeg",
                  ".tif", ".tiff", ".bmp"}

# Directory level the raw tree has between a model and its images; carries no
# information, so it is dropped from diagram keys.
DIAGRAMS_DIRNAME = "diagrams"

RESULTS_FILENAME = "results.json"
PARTS_FILENAME = "parts.json"
GLOBAL_PARTS = Path("data/parts.json")


def diagram_key(image_path: Path, raw_root: Path = RAW_ROOT) -> str:
    """Identity of a diagram: its raw-root-relative path, minus the extension.

    Any `diagrams/` level is dropped, so a key stays `{brand}/{model}/{name}`
    whether the images sit directly under the model or under `diagrams/`.

    Falls back to the bare stem for images outside the tree, so ad-hoc one-off
    runs on a file anywhere on disk still work.
    """
    try:
        rel = Path(image_path).resolve().relative_to(Path(raw_root).resolve())
    except ValueError:
        return Path(image_path).stem
    parts = [p for p in rel.with_suffix("").parts
             if p.lower() != DIAGRAMS_DIRNAME]
    return "/".join(parts)


def artifact_path(root: Path, key: str, suffix: str, *, mkdir: bool = True) -> Path:
    """Locate an artifact for `key` under `root`, creating parent dirs."""
    path = Path(root) / f"{key}{suffix}"
    if mkdir:
        path.parent.mkdir(parents=True, exist_ok=True)
    return path


def find_diagrams(raw_root: Path = RAW_ROOT,
                  brand: str | None = None,
                  model: str | None = None) -> list[Path]:
    """All diagram images under the tree, optionally scoped to one model.

    Works with a flat tree too, in which case the brand and model filters
    simply match nothing.
    """
    raw_root = Path(raw_root)
    base = raw_root
    if brand:
        base = base / brand
    if model:
        base = base / model

    if not base.exists():
        return []

    return sorted(p for p in base.rglob("*")
                  if p.is_file() and p.suffix.lower() in IMAGE_SUFFIXES)


def _find_upward(image_path: Path, raw_root: Path, filename: str) -> Path | None:
    """Nearest `filename` at or above the image's directory, within the tree."""
    raw_root = Path(raw_root).resolve()
    directory = Path(image_path).resolve().parent

    while True:
        candidate = directory / filename
        if candidate.exists():
            return candidate
        if directory == raw_root or raw_root not in directory.parents:
            return None
        directory = directory.parent


def _table_from_results(results_path: Path, stem: str) -> dict | None:
    """Callout -> part table for one diagram, out of a model's results.json.

    Returns None when the file has no entry for this diagram at all (so the
    caller can fall through to another source); an entry that exists but lists
    no parts — cover sheets, for instance — yields an empty table.

    Where two rows share a callout number (~2% of the corpus: variants of the
    same position) the first one wins, since a hotspot resolves to one part.
    """
    data = json.loads(results_path.read_text())
    for entry in data.get("diagrams", []):
        image_path = entry.get("image_path") or ""
        if entry.get("diagram_id") != stem and Path(image_path).stem != stem:
            continue

        table: dict[str, dict] = {}
        for part in entry.get("parts", []):
            number = str(part.get("callout_number") or "").strip()
            if not number or number in table:
                continue
            price = part.get("price")
            table[number] = {
                "name": part.get("title") or "Part",
                "part_number": part.get("part_number") or "",
                "price": f"${price:,.2f}" if isinstance(price, (int, float)) else "",
                "buy_url": part.get("part_url") or "",
            }
        return table
    return None


def parts_for(image_path: Path, raw_root: Path = RAW_ROOT,
              global_parts: Path = GLOBAL_PARTS,
              cache_root: Path = PARTS_CACHE_ROOT) -> Path | None:
    """Part table for a diagram, as a path build_html.py can read.

    Three sources, most specific first:

    1. the model's `results.json`, which stores parts per
       diagram — sliced to this diagram and cached under `.parts_cache/`;
    2. a hand-written `parts.json` beside the diagrams (walking upward, so a
       brand-wide table also works);
    3. the global fallback table.
    """
    results_path = _find_upward(image_path, raw_root, RESULTS_FILENAME)
    if results_path is not None:
        table = _table_from_results(results_path, Path(image_path).stem)
        if table is not None:
            key = diagram_key(image_path, raw_root)
            cached = artifact_path(cache_root, key, ".parts.json")
            cached.write_text(json.dumps(table, indent=2))
            return cached

    local = _find_upward(image_path, raw_root, PARTS_FILENAME)
    if local is not None:
        return local

    return Path(global_parts) if Path(global_parts).exists() else None
