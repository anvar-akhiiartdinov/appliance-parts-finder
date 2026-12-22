"""Render one exploded-view parts diagram and record where every callout label is.

The drawing is line art in the style of a service manual: parts as outlined
shapes with some interior detail, each tied to its callout number by a leader
line ending in a dot. A part drawn more than once (screws, clips) carries the
same number at every copy, as real sheets do.

The ground truth is exact by construction: each label is placed by the centre
of its ink bounding box, and that centre is what gets recorded, in percent of
the image, which is the coordinate system the detector's hotspots use.
"""
from __future__ import annotations

import math
import random
from dataclasses import dataclass

from PIL import Image, ImageDraw, ImageFont

from .catalog import Diagram, Model

W, H = 2000, 2600
REGION = (130, 220, 1870, 2200)  # where parts and labels may go
INK, PAPER = 0, 255
LINE = 3

Box = tuple[float, float, float, float]

SIZE_BY_KIND = {
    "panel": ((260, 480), (180, 380)),
    "motor": ((200, 300), (200, 300)),
    "board": ((240, 340), (150, 220)),
    "hose": ((300, 460), (70, 120)),
    "round": ((90, 200), None),  # square: height = width
    "small": ((50, 100), (40, 90)),
}


@dataclass
class Label:
    number: str
    cx: float
    cy: float


def _font(size: int) -> ImageFont.FreeTypeFont:
    # Pillow's bundled font (Aileron), so rendering is the same on every machine.
    return ImageFont.load_default(size=size)


def _overlaps(a: Box, b: Box, pad: float = 0) -> bool:
    return not (a[2] + pad <= b[0] or b[2] + pad <= a[0] or a[3] + pad <= b[1] or b[3] + pad <= a[1])


def _inside(b: Box, area: Box = REGION) -> bool:
    return b[0] >= area[0] and b[1] >= area[1] and b[2] <= area[2] and b[3] <= area[3]


def _segment_hits(p: tuple[float, float], q: tuple[float, float], box: Box, pad: float = 6) -> bool:
    steps = max(2, int(math.dist(p, q) / 5))
    for i in range(steps + 1):
        t = i / steps
        x, y = p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t
        if box[0] - pad <= x <= box[2] + pad and box[1] - pad <= y <= box[3] + pad:
            return True
    return False


def _edge_point(box: Box, angle: float) -> tuple[float, float]:
    """Where a ray from the box centre at `angle` leaves the box."""
    cx, cy = (box[0] + box[2]) / 2, (box[1] + box[3]) / 2
    hw, hh = (box[2] - box[0]) / 2, (box[3] - box[1]) / 2
    dx, dy = math.cos(angle), math.sin(angle)
    t = min(hw / abs(dx) if dx else math.inf, hh / abs(dy) if dy else math.inf)
    return cx + dx * t, cy + dy * t


# --- shapes ----------------------------------------------------------------------------------

def _panel(d: ImageDraw.ImageDraw, b: Box, rng: random.Random) -> None:
    x0, y0, x1, y1 = b
    depth = rng.randint(18, 36)
    front = (x0, y0 + depth, x1 - depth, y1)
    d.rectangle(front, outline=INK, width=LINE)
    # top and side faces, for an isometric box
    d.line([(x0, y0 + depth), (x0 + depth, y0), (x1, y0), (x1 - depth, y0 + depth)], fill=INK, width=LINE)
    d.line([(x1, y0), (x1, y1 - depth), (x1 - depth, y1)], fill=INK, width=LINE)
    inner = (front[0] + 18, front[1] + 18, front[2] - 18, front[3] - 18)
    if inner[2] - inner[0] > 60 and inner[3] - inner[1] > 60:
        if rng.random() < 0.5:
            d.rounded_rectangle(inner, radius=14, outline=INK, width=2)
        else:
            for k in range(1, rng.randint(3, 6)):
                y = inner[1] + (inner[3] - inner[1]) * k / 6
                d.line([(inner[0], y), (inner[2], y)], fill=INK, width=2)
    for hx, hy in [(front[0] + 10, front[1] + 10), (front[2] - 10, front[1] + 10),
                   (front[0] + 10, front[3] - 10), (front[2] - 10, front[3] - 10)]:
        d.ellipse((hx - 4, hy - 4, hx + 4, hy + 4), outline=INK, width=2)


def _motor(d: ImageDraw.ImageDraw, b: Box, rng: random.Random) -> None:
    x0, y0, x1, y1 = b
    cx, cy = (x0 + x1) / 2, (y0 + y1) / 2
    r = min(x1 - x0, y1 - y0) / 2 - 10
    d.rectangle((x0, cy + r * 0.55, x1, y1), outline=INK, width=LINE)  # mount
    d.ellipse((cx - r, cy - r, cx + r, cy + r), outline=INK, width=LINE, fill=PAPER)
    d.ellipse((cx - r * 0.55, cy - r * 0.55, cx + r * 0.55, cy + r * 0.55), outline=INK, width=2)
    d.line([(cx, cy), (x1, cy - r * 0.2)], fill=INK, width=LINE + 1)  # shaft
    for k in range(8):
        a = k * math.pi / 4 + 0.3
        d.line([(cx + math.cos(a) * r * 0.6, cy + math.sin(a) * r * 0.6),
                (cx + math.cos(a) * r * 0.9, cy + math.sin(a) * r * 0.9)], fill=INK, width=2)


def _board(d: ImageDraw.ImageDraw, b: Box, rng: random.Random) -> None:
    x0, y0, x1, y1 = b
    d.rectangle(b, outline=INK, width=LINE)
    for _ in range(rng.randint(3, 6)):
        cw, ch = rng.randint(30, 70), rng.randint(20, 45)
        cx, cy = rng.uniform(x0 + 15, x1 - 15 - cw), rng.uniform(y0 + 15, y1 - 15 - ch)
        d.rectangle((cx, cy, cx + cw, cy + ch), outline=INK, width=2)
    d.rectangle((x1 - 50, y0 + 12, x1 - 12, y0 + 40), outline=INK, width=2)  # connector


def _hose(d: ImageDraw.ImageDraw, b: Box, rng: random.Random) -> None:
    x0, y0, x1, y1 = b
    mid, amp = (y0 + y1) / 2, (y1 - y0) / 2 - 18
    phase = rng.uniform(0, math.pi)
    for off in (-9, 9):
        pts = [(x, mid + off + amp * math.sin(phase + (x - x0) / (x1 - x0) * math.pi * 1.6))
               for x in range(int(x0 + 14), int(x1 - 14), 8)]
        d.line(pts, fill=INK, width=2)
    for x in (x0 + 14, x1 - 14):
        y = mid + amp * math.sin(phase + (x - x0) / (x1 - x0) * math.pi * 1.6)
        d.ellipse((x - 13, y - 13, x + 13, y + 13), outline=INK, width=2)


def _round(d: ImageDraw.ImageDraw, b: Box, rng: random.Random) -> None:
    x0, y0, x1, y1 = b
    cx, cy, r = (x0 + x1) / 2, (y0 + y1) / 2, (x1 - x0) / 2
    d.ellipse(b, outline=INK, width=LINE)
    d.ellipse((cx - r * 0.45, cy - r * 0.45, cx + r * 0.45, cy + r * 0.45), outline=INK, width=2)
    for k in range(rng.choice([0, 6, 12])):
        a = k * 2 * math.pi / 12
        d.line([(cx + math.cos(a) * r * 0.8, cy + math.sin(a) * r * 0.8),
                (cx + math.cos(a) * r * 0.97, cy + math.sin(a) * r * 0.97)], fill=INK, width=2)


def _small(d: ImageDraw.ImageDraw, b: Box, rng: random.Random) -> None:
    x0, y0, x1, y1 = b
    cx, cy = (x0 + x1) / 2, (y0 + y1) / 2
    if rng.random() < 0.5:  # hex nut
        r = min(x1 - x0, y1 - y0) / 2
        d.polygon([(cx + r * math.cos(a), cy + r * math.sin(a)) for a in (k * math.pi / 3 for k in range(6))],
                  outline=INK, width=2)
        d.ellipse((cx - r * 0.45, cy - r * 0.45, cx + r * 0.45, cy + r * 0.45), outline=INK, width=2)
    else:  # screw
        d.rectangle((x0, y0, x1, y0 + (y1 - y0) * 0.3), outline=INK, width=2)
        d.line([(cx, y0 + (y1 - y0) * 0.3), (cx, y1)], fill=INK, width=LINE)
        for k in range(3):
            y = y0 + (y1 - y0) * (0.45 + 0.17 * k)
            d.line([(cx - 8, y), (cx + 8, y + 6)], fill=INK, width=2)


SHAPES = {"panel": _panel, "motor": _motor, "board": _board, "hose": _hose, "round": _round, "small": _small}


# --- layout ----------------------------------------------------------------------------------

def _size(kind: str, rng: random.Random, scale: float) -> tuple[float, float]:
    (wlo, whi), hr = SIZE_BY_KIND[kind]
    w = rng.uniform(wlo, whi) * scale
    h = w if hr is None else rng.uniform(*hr) * scale
    return w, h


def _place_shapes(items: list[tuple[str, int]], rng: random.Random, squeeze: float) -> list[tuple[int, Box]]:
    """Boxes for (kind, callout index) items, largest first, without overlaps."""
    area = (REGION[2] - REGION[0]) * (REGION[3] - REGION[1])
    sizes = [(i, kind, _size(kind, rng, 1.0)) for i, (kind, _) in enumerate(items)]
    need = sum((w + 140) * (h + 140) for _, _, (w, h) in sizes)  # room for labels too
    scale = min(1.0, math.sqrt(area * 0.9 / need)) * squeeze

    placed: list[tuple[int, Box]] = []
    for i, kind, (w, h) in sorted(sizes, key=lambda s: -s[2][0] * s[2][1]):
        w, h = w * scale, h * scale
        for attempt in range(600):
            if attempt and attempt % 150 == 0:
                w, h = w * 0.85, h * 0.85
            x = rng.uniform(REGION[0] + 90, REGION[2] - 90 - w)
            y = rng.uniform(REGION[1] + 70, REGION[3] - 70 - h)
            box = (x, y, x + w, y + h)
            if not any(_overlaps(box, b, pad=90 * squeeze) for _, b in placed):
                placed.append((i, box))
                break
    return placed


class _NoRoom(Exception):
    pass


def render(model: Model, diagram: Diagram, seed: int) -> tuple[Image.Image, list[Label]]:
    """Lay the sheet out, shrinking the parts a little each time a layout doesn't fit."""
    for attempt in range(10):
        try:
            return _render(model, diagram, random.Random(f"{seed}:{diagram.id}:{attempt}"), 0.92 ** attempt)
        except _NoRoom:
            continue
    raise RuntimeError(f"{diagram.id}: no layout fits {len(diagram.callouts)} callouts")


def _render(model: Model, diagram: Diagram, rng: random.Random, squeeze: float) -> tuple[Image.Image, list[Label]]:
    img = Image.new("L", (W, H), PAPER)
    d = ImageDraw.Draw(img)

    font = _font(rng.randint(44, 52))
    small = _font(28)

    # One shape per drawn copy of each callout.
    items = [(c.part.kind, ci) for ci, c in enumerate(diagram.callouts) for _ in range(c.copies)]
    placed = _place_shapes(items, rng, squeeze)
    drawn_callouts = {items[i][1] for i, _ in placed}
    missing = set(range(len(diagram.callouts))) - drawn_callouts
    if missing:
        raise _NoRoom

    for i, box in placed:
        SHAPES[items[i][0]](d, box, rng)

    shape_boxes = [b for _, b in placed]
    label_boxes: list[Box] = []
    leaders: list[tuple[tuple[float, float], tuple[float, float]]] = []
    labels: list[Label] = []

    for i, box in placed:
        number = diagram.callouts[items[i][1]].number
        left, top, right, bottom = font.getbbox(number)
        tw, th = right - left, bottom - top
        ok = False
        for attempt in range(400):
            angle = rng.uniform(0, 2 * math.pi)
            dist = rng.uniform(60, 150) + (attempt // 100) * 60
            ax, ay = _edge_point(box, angle)
            cx, cy = ax + math.cos(angle) * (dist + tw / 2), ay + math.sin(angle) * (dist + th / 2)
            lb = (cx - tw / 2, cy - th / 2, cx + tw / 2, cy + th / 2)
            if not _inside(lb):
                continue
            if any(_overlaps(lb, b, pad=14) for b in shape_boxes):
                continue
            if any(_overlaps(lb, b, pad=26) for b in label_boxes):
                continue
            start = _edge_point(lb, angle + math.pi)
            start = (start[0] - math.cos(angle) * 8, start[1] - math.sin(angle) * 8)
            if any(_segment_hits(start, (ax, ay), b) for b in label_boxes):
                continue
            if any(_segment_hits(p, q, lb) for p, q in leaders):
                continue
            ok = True
            break
        if not ok:
            raise _NoRoom

        d.line([start, (ax, ay)], fill=INK, width=2)
        d.ellipse((ax - 5, ay - 5, ax + 5, ay + 5), fill=INK)
        d.text((cx - tw / 2 - left, cy - th / 2 - top), number, font=font, fill=INK)
        label_boxes.append(lb)
        leaders.append((start, (ax, ay)))
        labels.append(Label(number, cx, cy))

    # Title block and sheet id: text the detector has to reject.
    d.rectangle((130, 2290, 1870, 2500), outline=INK, width=LINE)
    d.line([(1150, 2290), (1150, 2500)], fill=INK, width=2)
    d.text((160, 2315), model.brand.upper(), font=small, fill=INK)
    d.text((160, 2365), f"MODEL {model.number}", font=small, fill=INK)
    d.text((160, 2415), diagram.title, font=small, fill=INK)
    d.text((1180, 2315), "ILLUSTRATION FOR DEMO USE", font=small, fill=INK)
    d.text((1180, 2365), "NOT A REAL PRODUCT", font=small, fill=INK)
    d.text((1520, 110), diagram.id, font=small, fill=INK)
    return img, labels


def render_plate(model: Model, seed: int) -> Image.Image:
    """A rating plate photo stand-in, for trying the model-tag scanner."""
    rng = random.Random(f"{seed}:plate:{model.number}")
    img = Image.new("RGB", (1200, 700), (214, 219, 226))
    d = ImageDraw.Draw(img)
    d.rounded_rectangle((20, 20, 1180, 680), radius=30, outline=(40, 40, 40), width=6)
    big, mid, small = _font(64), _font(44), _font(32)
    serial = f"{rng.randint(1, 9)}{rng.choice('ABCDEFGHJK')}{rng.randint(1000000, 9999999)}"
    d.text((70, 60), model.brand.upper(), font=big, fill=(20, 20, 20))
    d.text((70, 190), "MODEL NO.", font=small, fill=(60, 60, 60))
    d.text((70, 235), model.number, font=mid, fill=(10, 10, 10))
    d.text((70, 330), "SERIAL NO.", font=small, fill=(60, 60, 60))
    d.text((70, 375), serial, font=mid, fill=(10, 10, 10))
    d.text((70, 480), f"{model.appliance.upper()}   120V~ 60Hz", font=small, fill=(40, 40, 40))
    d.text((70, 560), "DEMO PLATE - NOT A REAL PRODUCT", font=small, fill=(90, 90, 90))
    return img
