# Callout Number Detection — Pipeline Simplification Notes

## Context

Current pipeline: YOLO (localization) → EasyOCR (recognition), applied to exploded
parts diagrams to detect and read printed callout numerals (e.g. `557`, `379`, `72`,
`250`, `18`, etc.) so they can be linked to clickable hotspots on interactive parts
diagrams.

**Problem:** YOLO stage is stuck at ~33% mAP@50 — below production threshold.
Metrics suggest a feature-representation / data bottleneck, not a threshold
calibration issue. Root cause suspected: too little training data (~20 annotated
images), and hand-annotating more is slow.

## What we found searching GitHub / Roboflow

- No purpose-built "exploded-view / parts-diagram callout detector" repo exists.
  This is a narrow domain (bold printed numerals on thin line-art, no natural-image
  context) that doesn't overlap well with the digit-detection datasets that dominate
  GitHub/Roboflow Universe (SVHN, license plates, meter readings, 7-segment
  displays). Fine-tuning on those is unlikely to transfer well.
- Closest real-world analog: **DeepPatent2** (Nature *Scientific Data*, LANL/lamps-lab)
  tackles the same underlying problem — reference numerals in patent line drawings —
  and does **not** train a custom detector. It runs AWS Rekognition's `DetectText`
  directly on the figures.
  - Rekognition `DetectText` is a **proprietary, closed-source, paid AWS API** —
    not something to self-host or fine-tune. Mentioned here only as evidence that a
    strong general-purpose text detector, not a custom-trained model, is a viable
    solution class for this problem.

## Recommended simplification

**Hypothesis:** callout numerals are clean, high-contrast, printed glyphs — closer to
a solved OCR-detection problem than a general object-detection problem. It may be
possible to drop the YOLO stage entirely and go OCR-first.

### Option A — Auto-label to fix the YOLO annotation bottleneck (if keeping YOLO)
Don't hand-draw boxes from scratch. Use zero-shot auto-labeling to pre-generate boxes,
then only correct mistakes:
- **[autodistill](https://github.com/autodistill/autodistill)** (Roboflow) — use a
  zero-shot foundation model (Grounding DINO / OWL-ViT) with a text prompt like
  `"printed number"` or `"numeral label"` to auto-generate YOLO-format bounding boxes
  on the ~20 images.
- Alternative pre-labelers: **PaddleOCR** detector output, or **CRAFT**
  (github.com/clovaai/CRAFT-pytorch) region proposals, imported into CVAT / Label
  Studio for quick review instead of manual box-drawing.

### Option B — OCR-first, drop YOLO (simpler pipeline, worth testing first)
Replace YOLO+EasyOCR with a stronger open-source OCR detector plus lightweight
heuristic filters to reject non-callout text (footer text like "ART NO. WH1023 C23",
model/SKU stickers, section labels like "Load Size", "Temperature").

Open-source alternatives to Rekognition `DetectText` (ranked by expected fit):
1. **PaddleOCR** (PP-OCR detector, DBNet-based) — generally the strongest open-source
   printed-text detector for small/dense text. Apache 2.0.
2. **docTR** (Mindee) — modern, actively maintained, easy Python API, good
   speed/accuracy tradeoff.
3. **CRAFT** — character-region detector; what EasyOCR's detector is itself built on.
4. **EasyOCR** — current baseline; detector is CRAFT-based, generally a notch behind
   PaddleOCR on clean printed text.

Proposed pipeline:
```
PaddleOCR (det + rec) → digit-only regex filter → size/aspect-ratio filter → isolation filter
```

Filter heuristics (no training required):
- **Digits-only regex** on recognized text — drops non-numeric labels/footer text.
- **Exclude known footer/margin region** (e.g. bottom-right "ART NO." block) if
  consistent across pages.
- **Size / aspect-ratio bounds** — callout numerals fall in a narrow font-size range;
  filters out SKU stickers or body text at different scale.
- **Isolation check** — callout numbers stand alone (no neighboring text within a
  small pixel radius), unlike body text/labels.

### Caveat / open item
PaddleOCR model weights download from a Baidu CDN, which was not reachable from the
current sandboxed environment (not on the allowed network egress list) — so this
approach is a reasoned recommendation, **not yet empirically verified** against the
actual diagram set.

**Next step:** run PaddleOCR (det + rec) locally against ~5 of the 20 sample images,
eyeball precision/recall on true callouts vs. false positives (leader lines, part
outlines, stray body text) before deciding whether to fully retire the YOLO stage.
If false-positive rate after heuristic filtering is low → simplify to OCR-only.
If PaddleOCR still trips on diagram artifacts → keep a lightweight localization
stage (e.g. autodistill-generated YOLO model) ahead of OCR, rather than a full
from-scratch-annotated YOLO.

## Sample diagram characteristics (from reviewed image, GE/Hotpoint dryer control panel, ART NO. WH1023 C23)
- Bold black numerals, no circle/box border, connected to parts via thin leader lines.
- Numerals range from 1–2 digits (`7`, `8`, `9`) up to 3 digits (`557`, `379`, `250`).
- Same part number can appear multiple times on one page (e.g. `18` and `250` each
  appear twice, at different screw/knob positions) — treat as separate bounding boxes,
  not deduplicated by value.
- Non-callout text present on page: control panel labels ("Load Size", "Temperature",
  "Options", etc.), footer text ("(ART NO. WH1023 C23)") — these are exactly the kind
  of false positives the digit-only + isolation filters need to reject.
