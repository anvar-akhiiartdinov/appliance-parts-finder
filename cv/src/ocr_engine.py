#!/usr/bin/env python3
"""OCR engine wrapper: an image in, a flat list of `Detection` out.

This is the ONLY module that imports PaddleOCR. Everything downstream (filters,
overlay, evaluation) works against the `Detection` dataclass, so swapping in a
different detector (docTR, CRAFT) means writing one more `detect_*` function
here and touching nothing else.

PaddleOCR 3.x API note: the entry point is `PaddleOCR(...).predict(img)`, which
returns result objects behaving as dicts with `dt_polys` / `rec_texts` /
`rec_scores`. PaddleOCR 2.x used `.ocr()` and returned nested lists — the two are
not interchangeable, hence the `<4` pin in pyproject.toml.
"""
from __future__ import annotations

from dataclasses import asdict, dataclass, field
from pathlib import Path

import numpy as np


@dataclass
class Detection:
    """One text region read off the diagram, pre- or post-filtering.

    `text` is the raw OCR string. `normalized` is what the filter chain decided
    the digits are (set by the confusable-normalization filter); it stays None
    until then. `kept`/`reject` are filled in by filters.py — rejected
    detections are retained, not dropped, so the overlay can explain the miss.
    """
    text: str
    rec_score: float
    x1: int
    y1: int
    x2: int
    y2: int
    det_score: float = 1.0
    poly: list[list[float]] = field(default_factory=list)
    normalized: str | None = None
    kept: bool = True
    reject: str | None = None

    @property
    def width(self) -> int:
        return self.x2 - self.x1

    @property
    def height(self) -> int:
        return self.y2 - self.y1

    @property
    def cx(self) -> float:
        return (self.x1 + self.x2) / 2.0

    @property
    def cy(self) -> float:
        return (self.y1 + self.y2) / 2.0

    def to_dict(self) -> dict:
        return asdict(self)

    @classmethod
    def from_dict(cls, d: dict) -> Detection:
        known = {f for f in cls.__dataclass_fields__}
        return cls(**{k: v for k, v in d.items() if k in known})


def load_image(path: Path, upscale: float = 1.0, blur: bool = False) -> np.ndarray:
    """Load any diagram as a 3-channel BGR array.

    Uses PIL rather than cv2.imread deliberately: the source set mixes 1-bit
    bitonal PNGs with lossy WebP, and PIL decodes both uniformly. WebP support
    in cv2.imread varies by how OpenCV was built.
    """
    import cv2
    from PIL import Image

    rgb = np.array(Image.open(path).convert("RGB"))
    img = rgb[:, :, ::-1].copy()  # RGB -> BGR

    if upscale and upscale != 1.0:
        img = cv2.resize(img, None, fx=upscale, fy=upscale,
                         interpolation=cv2.INTER_CUBIC)

    if blur:
        # 1-bit line art has hard aliased glyph edges. A sub-pixel blur gives the
        # recognizer something closer to the anti-aliased text it was trained on.
        img = cv2.GaussianBlur(img, (3, 3), 0.6)

    return img


def build_paddle_ocr(det_limit_side_len: int = 1600,
                     det_limit_type: str = "min",
                     det_thresh: float = 0.3,
                     det_box_thresh: float = 0.5,
                     det_unclip_ratio: float = 1.8,
                     lang: str = "en"):
    """Construct a PaddleOCR instance tuned for line-art diagrams.

    The three `use_doc_*` / `use_textline_*` stages are document-scan features
    (deskew, dewarp, rotated-line classification). Parts diagrams are axis-aligned
    vector renders, so those stages only add latency and failure modes.

    limit_type="min" means the SHORT side is scaled up to limit_side_len, which is
    what rescues the 1000x1000 sources; the default "max" would instead shrink the
    2448x3168 ones and lose the small numerals.
    """
    from paddleocr import PaddleOCR

    return PaddleOCR(
        lang=lang,
        use_doc_orientation_classify=False,
        use_doc_unwarping=False,
        use_textline_orientation=False,
        text_det_limit_type=det_limit_type,
        text_det_limit_side_len=det_limit_side_len,
        text_det_thresh=det_thresh,
        text_det_box_thresh=det_box_thresh,
        text_det_unclip_ratio=det_unclip_ratio,
    )


def _poly_bounds(poly) -> tuple[int, int, int, int]:
    pts = np.asarray(poly, dtype=float).reshape(-1, 2)
    return (int(pts[:, 0].min()), int(pts[:, 1].min()),
            int(pts[:, 0].max()), int(pts[:, 1].max()))


def detect(ocr, img: np.ndarray) -> list[Detection]:
    """Run det+rec and normalize the result into Detections.

    PaddleOCR has shuffled its result container across 3.x point releases, so
    read the keys defensively rather than assuming one shape.
    """
    raw = ocr.predict(img)
    if not raw:
        return []

    detections: list[Detection] = []
    for res in raw:
        data = res if isinstance(res, dict) else getattr(res, "json", {}) or {}
        if "res" in data and isinstance(data["res"], dict):
            data = data["res"]

        polys = data.get("rec_polys") or data.get("dt_polys") or []
        texts = data.get("rec_texts") or []
        scores = data.get("rec_scores") or []
        det_scores = data.get("dt_scores") or data.get("rec_boxes_scores") or []

        for i, poly in enumerate(polys):
            text = str(texts[i]) if i < len(texts) else ""
            rec_score = float(scores[i]) if i < len(scores) else 0.0
            det_score = float(det_scores[i]) if i < len(det_scores) else 1.0
            x1, y1, x2, y2 = _poly_bounds(poly)
            detections.append(Detection(
                text=text,
                rec_score=rec_score,
                det_score=det_score,
                x1=x1, y1=y1, x2=x2, y2=y2,
                poly=np.asarray(poly, dtype=float).reshape(-1, 2).tolist(),
            ))

    return detections
