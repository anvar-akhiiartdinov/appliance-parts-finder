#!/usr/bin/env python3
"""Heuristic filter chain that separates callout numerals from every other bit
of text PaddleOCR finds on a parts diagram.

No training and no per-diagram tuning: the thresholds are either universal
(a callout is digits, a callout is 1-3 digits) or self-calibrating against the
page itself (the size band is derived from the median glyph height of that
page's own digit candidates, so a 1000x1000 WebP and a 2448x3168 PNG both work
without separate settings).

Filters ANNOTATE, they do not drop. A rejected detection keeps its place in the
list with `kept=False` and a `reject` reason, so overlay.py can render *why*
something was discarded. A missing callout is then a diagnosable red box rather
than an invisible absence.

Order matters — cheap textual filters run first so that the statistical ones
(size band, isolation) calibrate against a pool that is already digits-only.
"""
from __future__ import annotations

import re
from dataclasses import dataclass
from statistics import median
from typing import TYPE_CHECKING

if TYPE_CHECKING:
    # Type-checking only: importing ocr_engine at runtime would pull in numpy,
    # which breaks `--help` on machines without the ML stack installed. Every
    # use of Detection below is an annotation, and `from __future__ import
    # annotations` keeps those unevaluated.
    from ocr_engine import Detection

# Glyph substitutions applied only to short tokens (see normalize_confusables).
CONFUSABLES = str.maketrans({
    "O": "0", "o": "0", "Q": "0", "D": "0",
    "l": "1", "I": "1", "i": "1", "|": "1",
    "S": "5", "s": "5",
    "B": "8",
    "Z": "2", "z": "2",
    "g": "9", "q": "9",
})

# Leader lines and callout brackets bleed into the OCR string as edge punctuation.
# Note '-' is stripped only from the ENDS, so an internal sub-callout hyphen
# survives: "-15" -> "15" but "5-1" -> "5-1".
EDGE_JUNK = " \t\r\n-–—_.,:;'\"()[]{}<>*/\\|="

# A callout is a number, optionally carrying a letter suffix and/or a sub-part.
#
# All three shapes are load-bearing somewhere in the corpus. GE and Whirlpool
# print flat numbers ("250", "18"). Samsung numbers an assembly "5" and its
# sub-parts "5-1" ... "5-9", so a digits-only pattern silently discards every
# Samsung sub-callout, which on some pages is most of the diagram. LG suffixes
# EVERY callout with a letter ("141A", "630Q", "133E"): under a digits-only
# pattern all 164 callouts across the nine LRFOC2606S sheets were rejected as
# not_digits, and the confusable normalizer then rewrote a third of them into
# plausible-looking wrong numbers ("141B" -> "1418", "145D" -> "1450") that
# reached the hotspot file looking entirely legitimate.
#
# The suffix is restricted to a single UPPERCASE letter on purpose. Lowercase
# tails are never callouts here, only stray reads off hatching and line art
# ("0m", "4M", "D0" - all at rec<0.6), and admitting them would hand the
# confusable normalizer more junk to launder into numbers.
CALLOUT_RE = re.compile(r"^(\d{1,4})([A-Z])?(?:-(\d{1,3}))?$")


def parse_callout(text: str) -> tuple[str, str | None, str | None] | None:
    """Split a candidate into (main, suffix, sub), or None if it isn't a callout."""
    m = CALLOUT_RE.match(text)
    return (m.group(1), m.group(2), m.group(3)) if m else None


@dataclass
class FilterConfig:
    min_rec_score: float = 0.60
    # 4-digit callouts are real: the G0606110 fridge diagrams number theirs
    # 1001-1072. The upper bound exists only to reject long digit runs that are
    # obviously part/SKU numbers, so it is deliberately loose - the size band
    # and isolation filters are what actually discriminate here.
    max_value: int = 9999
    min_value: int = 1
    aspect_min: float = 0.15
    # Wide enough for a hyphenated sub-callout like "1-11", which is roughly
    # twice the aspect of a flat 3-digit number.
    aspect_max: float = 6.0
    allow_subcallouts: bool = True
    size_band_lo: float = 0.6
    # The ceiling is loose because the detector often swallows a few pixels of
    # the leader line touching a numeral, inflating that box's height well past
    # the page median. Sheet titles ("1. Freezer") run 3-4x callout height, so
    # there is room to be generous here without letting them through. Measured
    # over the corpus, recall plateaus at 2.2.
    size_band_hi: float = 2.2
    isolation_radius_mult: float = 1.2
    # OFF by default. The idea — a callout stands alone, so a digit with a
    # neighbour is embedded text — kept costing real callouts and never paid for
    # itself. Measured over the 22-diagram corpus it rejected 7 detections, 6 of
    # them read at rec=1.00 and all 6 genuine callouts ("40-1", "31", "1-6",
    # "2-4", "29", "7"). Its intended target is already gone by this point:
    # PaddleOCR returns "(ART NO. WH1023 C23)" as one token, which filter_digits
    # rejects outright. Retained behind --isolation for a future corpus where
    # part numbers really do get split into bare digit runs.
    isolation: bool = False
    normalize_confusables: bool = True
    nms_iou: float = 0.5
    # Minimum length of an evenly-spaced identical run before it is treated as
    # line-art noise rather than repeated callouts. 0 disables the filter.
    periodic_min_run: int = 4
    periodic_tolerance: float = 0.25
    # Bottom fraction of the page in which a dash-wrapped number is read as a
    # page number rather than a callout. 0 disables the filter.
    page_number_margin: float = 0.08
    exclude_regions: tuple = ()   # (x1, y1, x2, y2) in PERCENT of image size


# A page number typeset in the bottom margin as "-118-". _clean strips dashes
# off both ends, so without an explicit test every one of these becomes a
# textbook-valid callout - one per sheet, on all nine LG pages.
PAGE_NUMBER_RE = re.compile(r"^[-\u2013\u2014]\s*\d{1,4}\s*[-\u2013\u2014]$")


def _clean(text: str) -> str:
    return text.strip().strip(EDGE_JUNK)


def normalize_confusables(dets: list[Detection], cfg: FilterConfig) -> None:
    """Set `normalized` to the best digit reading of each detection's text.

    Letter->digit substitution is applied only to short tokens (2-4 chars) and
    only when it turns the WHOLE token into digits. That guard is what keeps
    "Options" or "Load Size" from being mangled into something numeric — a long
    word can never survive, and a short word only survives if every character
    was a plausible digit misread to begin with.

    Single characters are excluded on purpose: with no neighbouring digits to
    corroborate, substituting one is a coin flip, and these drawings are littered
    with stray one-letter reads picked off hardware and hatching. A lone "B" on
    the fridge diagram was becoming a phantom callout "8" this way.

    The token must also START with a digit. Every callout in the corpus does, so
    the guard costs nothing, and it stops the one shape that was reliably being
    laundered into a false positive: LG's "B06" view marker, printed at exactly
    callout size and so invisible to the size band, arriving as callout "806" on
    four separate sheets.

    Worth knowing before touching this: measured over the whole cached corpus,
    confusable substitution rescues ZERO genuine callouts. Every non-LG token it
    fires on ("S8O", "0O", "D0") is sub-threshold junk that filter_rec_score
    discards anyway. It is retained for a future corpus with softer scans, but it
    is not currently paying for itself - and before the letter suffix was added
    to CALLOUT_RE it was actively destructive.
    """
    for d in dets:
        cleaned = _clean(d.text)
        if parse_callout(cleaned):
            d.normalized = cleaned
            continue

        if (cfg.normalize_confusables and 2 <= len(cleaned) <= 8
                and cleaned[0].isdigit()):
            swapped = cleaned.translate(CONFUSABLES)
            if parse_callout(swapped):
                d.normalized = swapped
                continue

        d.normalized = None


def filter_digits(dets: list[Detection], cfg: FilterConfig) -> None:
    """Drop anything that is not a callout-shaped token.

    This single filter does most of the work: it removes the "(ART NO. WH1023
    C23)" footer, the control-panel labels ("Load Size", "Temperature",
    "Options"), sheet titles ("1. Freezer", "Exploded View"), and every cycle
    name printed around the dials.
    """
    for d in dets:
        if not d.kept:
            continue
        parsed = parse_callout(d.normalized) if d.normalized else None
        if not parsed:
            d.kept, d.reject = False, "not_digits"
            continue
        if parsed[2] is not None and not cfg.allow_subcallouts:
            d.kept, d.reject = False, "subcallout_disabled"


def filter_rec_score(dets: list[Detection], cfg: FilterConfig) -> None:
    """Drop low-confidence reads — usually noise picked off leader lines."""
    for d in dets:
        if not d.kept:
            continue
        if d.rec_score < cfg.min_rec_score:
            d.kept, d.reject = False, f"rec_score<{cfg.min_rec_score:g}"


def filter_value(dets: list[Detection], cfg: FilterConfig) -> None:
    """Reject implausible callout values.

    Mostly this catches zero and "0000" — artifacts where the detector boxed a
    screw head, a hole, or a leader-line dot and the recognizer obliged. The
    upper bound is loose on purpose (see FilterConfig.max_value).
    """
    for d in dets:
        if not d.kept:
            continue
        main, _suffix, sub = parse_callout(d.normalized)

        # Callouts are never zero-padded. A leading zero means the "digits" came
        # off something that is not a printed number — a bracket read as "02", a
        # row of rivets read as "0000".
        if (len(main) > 1 and main[0] == "0") or (
                sub is not None and len(sub) > 1 and sub[0] == "0"):
            d.kept, d.reject = False, "leading_zero"
            continue

        if not (cfg.min_value <= int(main) <= cfg.max_value):
            d.kept, d.reject = False, "value_out_of_range"
            continue
        if sub is not None and int(sub) < 1:
            d.kept, d.reject = False, "value_out_of_range"


def filter_page_number(dets: list[Detection], cfg: FilterConfig,
                       img_h: int) -> None:
    """Reject a dash-wrapped page number printed in the bottom margin.

    Two signals, and both are required. The dash wrapping is the strong one -
    nothing else on these sheets is typeset "-118-" - but pairing it with the
    bottom margin means a real callout that only *looks* wrapped, because the
    detector swallowed a few pixels of leader line on either side, stays safe
    anywhere in the drawing body.

    Runs before filter_size_band deliberately: an LG page number is set larger
    than the callouts around it (38px against a 27px page median), so leaving it
    in the pool drags the calibration median up and squeezes the band.
    """
    if cfg.page_number_margin <= 0:
        return

    cutoff = (1.0 - cfg.page_number_margin) * img_h
    for d in dets:
        if not d.kept:
            continue
        if d.cy >= cutoff and PAGE_NUMBER_RE.match(d.text.strip()):
            d.kept, d.reject = False, "page_number"


def filter_aspect(dets: list[Detection], cfg: FilterConfig) -> None:
    """Reject boxes shaped unlike a short numeral — line fragments, hatching."""
    for d in dets:
        if not d.kept:
            continue
        if d.height <= 0:
            d.kept, d.reject = False, "degenerate_box"
            continue
        ratio = d.width / d.height
        if not (cfg.aspect_min <= ratio <= cfg.aspect_max):
            d.kept, d.reject = False, f"aspect={ratio:.2f}"


def filter_size_band(dets: list[Detection], cfg: FilterConfig) -> float | None:
    """Keep only glyphs near the page's own median callout height.

    Callouts on a given diagram are set in one type size. Everything printed
    smaller (dial labels, footer) or larger (title blocks) is not a callout.
    Calibrating on the median of the surviving digit candidates rather than on
    fixed pixel bounds is what lets one setting cover both source resolutions.

    Returns the median height so downstream filters can reuse the scale.
    """
    heights = [d.height for d in dets if d.kept]
    if len(heights) < 3:
        # Too few candidates to establish a reliable page scale; skip rather
        # than calibrate off noise.
        return median(heights) if heights else None

    med = median(heights)
    lo, hi = cfg.size_band_lo * med, cfg.size_band_hi * med
    for d in dets:
        if not d.kept:
            continue
        if not (lo <= d.height <= hi):
            d.kept, d.reject = False, f"size_band(h={d.height},med={med:.0f})"
    return med


def filter_isolation(dets: list[Detection], cfg: FilterConfig,
                     median_h: float | None) -> None:
    """Reject digits that sit inside a run of NON-NUMERIC text.

    A number embedded in a line of words ("WH1023" in the footer, a model number
    on a sticker) has a word on the same baseline right next to it. A callout
    does not.

    The neighbour pool is deliberately limited to non-numeric detections. An
    earlier version treated any nearby detection as disqualifying, which was
    wrong: exploded views routinely pack callouts close together (the fridge
    diagrams cluster 1014/1015/1039 and 1020/1059 within a glyph width of each
    other), and every one of those was being thrown away. Proximity to another
    *number* is normal; proximity to a *word* is the actual signal.
    """
    if not cfg.isolation or not median_h:
        return

    radius = cfg.isolation_radius_mult * median_h
    pool = [d for d in dets if d.normalized is None]

    for d in dets:
        if not d.kept:
            continue
        for o in pool:
            if o is d or d.height <= 0 or o.height <= 0:
                continue
            # Words sharing a baseline with a number are set in the same size.
            # Without this guard, hallucinated reads off large textures — the
            # moulded ribbing on the fridge shelves comes back as
            # "000 0099 0000 90900" at 0.65 confidence and twice the height of a
            # callout — count as neighbours and evict the real callout beside them.
            ratio = o.height / d.height
            if not (0.5 <= ratio <= 2.0):
                continue
            # Same text line? Require real vertical overlap, not just proximity.
            overlap = min(d.y2, o.y2) - max(d.y1, o.y1)
            if overlap <= 0.5 * min(d.height, o.height):
                continue
            gap = max(o.x1 - d.x2, d.x1 - o.x2)  # negative when boxes overlap
            if gap < radius:
                d.kept, d.reject = False, "not_isolated"
                break


def filter_exclude_regions(dets: list[Detection], cfg: FilterConfig,
                           img_w: int, img_h: int) -> None:
    """Reject detections whose centre falls in an excluded page region.

    Off by default. Intended for fixed furniture like the bottom-right
    "(ART NO. ...)" block when a diagram family prints it consistently — but the
    digits filter normally handles that already, so reach for this only if a
    real false positive survives.
    """
    for x1, y1, x2, y2 in cfg.exclude_regions:
        px1, py1 = x1 / 100.0 * img_w, y1 / 100.0 * img_h
        px2, py2 = x2 / 100.0 * img_w, y2 / 100.0 * img_h
        for d in dets:
            if not d.kept:
                continue
            if px1 <= d.cx <= px2 and py1 <= d.cy <= py2:
                d.kept, d.reject = False, "excluded_region"


def _iou(a: Detection, b: Detection) -> float:
    ix = max(0, min(a.x2, b.x2) - max(a.x1, b.x1))
    iy = max(0, min(a.y2, b.y2) - max(a.y1, b.y1))
    inter = ix * iy
    if inter == 0:
        return 0.0
    union = a.width * a.height + b.width * b.height - inter
    return inter / union if union > 0 else 0.0


def filter_periodic_runs(dets: list[Detection], cfg: FilterConfig) -> None:
    """Reject evenly-spaced collinear runs of the same value.

    Line art fools the recognizer in a very regular way: a pair of parallel
    dashed lines reads as "11" once per dash, producing a column of identical
    detections at one x with a fixed pitch. On one Whirlpool page a single
    dashed assembly boundary generated 11 phantom callouts — more than half of
    that page's output.

    Real duplicates do occur (a part used in several places), but they are placed
    against the drawing, so they are not simultaneously collinear to within a
    glyph width AND evenly pitched. Requiring both, over a run of at least
    `periodic_min_run`, leaves genuine repeats alone. Note this is deliberately
    NOT "reject any evenly-spaced column": manufacturers really do print
    callout lists as regular columns, and those have DIFFERENT values.
    """
    if cfg.periodic_min_run <= 0:
        return

    by_value: dict[str, list[Detection]] = {}
    for d in dets:
        if d.kept:
            by_value.setdefault(d.normalized, []).append(d)

    # Column: constant cx, varying cy. Row: the transpose.
    axes = (
        (lambda d: d.cx, lambda d: d.cy, lambda d: d.width),
        (lambda d: d.cy, lambda d: d.cx, lambda d: d.height),
    )

    for group in by_value.values():
        if len(group) < cfg.periodic_min_run:
            continue

        for across, along, size in axes:
            tol = median([size(d) for d in group])

            # Split into collinear clusters first. The same phantom value often
            # appears on more than one border of a page; testing the union of
            # two columns looks non-collinear and hides both.
            clusters: list[list[Detection]] = []
            for d in sorted(group, key=across):
                if clusters and abs(across(d) - across(clusters[-1][-1])) <= tol:
                    clusters[-1].append(d)
                else:
                    clusters.append([d])

            if any(_reject_lattice(dets, c, across, along, tol, cfg)
                   for c in clusters if len(c) >= cfg.periodic_min_run):
                break


def _reject_lattice(dets: list[Detection], cluster: list[Detection],
                    across, along, tol: float, cfg: FilterConfig) -> bool:
    """If `cluster` has a regular pitch, reject everything on its lattice."""
    run = sorted(cluster, key=along)
    gaps = [along(run[i + 1]) - along(run[i]) for i in range(len(run) - 1)]
    if not gaps:
        return False

    # Pitch is the MEDIAN gap, and every gap must be an integer multiple of it.
    # Dashes the detector missed leave 2x holes in an otherwise perfect run; a
    # mean-based test reads those holes as irregularity and lets the run through.
    pitch = median(gaps)
    if pitch <= 0:
        return False
    for g in gaps:
        m = g / pitch
        if round(m) < 1 or abs(m - round(m)) > cfg.periodic_tolerance:
            return False

    # Sweep the whole lattice, not just this value: the same dashed border reads
    # as "11" for most dashes and "1" for the rest, which would otherwise split
    # into two groups and leave the shorter one standing. Restricted to 1-2
    # character values so a real 3-digit callout that happens to land on the
    # line is never swept up.
    origin = along(run[0])
    anchor = across(run[0])
    for d in dets:
        if not d.kept or len(d.normalized) > 2:
            continue
        if abs(across(d) - anchor) > tol:
            continue
        offset = (along(d) - origin) / pitch
        if abs(offset - round(offset)) <= cfg.periodic_tolerance:
            d.kept, d.reject = False, "periodic_run"
    return True


def filter_nms(dets: list[Detection], cfg: FilterConfig) -> None:
    """Collapse duplicate boxes over the same numeral, keeping the better read.

    Note this is overlap-based only. Two callouts that legitimately share a
    value (a part used in two places) sit far apart and are never merged —
    hotspots are deliberately not deduplicated by number.
    """
    kept = sorted((d for d in dets if d.kept),
                  key=lambda d: d.rec_score, reverse=True)
    for i, a in enumerate(kept):
        if not a.kept:
            continue
        for b in kept[i + 1:]:
            if b.kept and _iou(a, b) > cfg.nms_iou:
                b.kept, b.reject = False, "duplicate_nms"


def apply_filters(dets: list[Detection], cfg: FilterConfig,
                  img_w: int, img_h: int) -> dict:
    """Run the whole chain in order. Mutates `dets`; returns a summary."""
    for d in dets:
        d.kept, d.reject, d.normalized = True, None, None

    normalize_confusables(dets, cfg)
    filter_digits(dets, cfg)
    filter_rec_score(dets, cfg)
    filter_value(dets, cfg)
    filter_page_number(dets, cfg, img_h)
    filter_aspect(dets, cfg)
    median_h = filter_size_band(dets, cfg)
    filter_isolation(dets, cfg, median_h)
    filter_exclude_regions(dets, cfg, img_w, img_h)
    filter_periodic_runs(dets, cfg)
    filter_nms(dets, cfg)

    reasons: dict[str, int] = {}
    for d in dets:
        if not d.kept:
            key = d.reject.split("(")[0]
            reasons[key] = reasons.get(key, 0) + 1

    return {
        "total": len(dets),
        "kept": sum(1 for d in dets if d.kept),
        "median_height": median_h,
        "rejected_by": dict(sorted(reasons.items(),
                                   key=lambda kv: kv[1], reverse=True)),
    }


def add_filter_args(parser) -> None:
    """Attach every threshold as a CLI flag, defaults matching FilterConfig."""
    d = FilterConfig()
    g = parser.add_argument_group("filter thresholds")
    g.add_argument("--min-rec-score", type=float, default=d.min_rec_score,
                   help="Minimum OCR recognition confidence.")
    g.add_argument("--max-value", type=int, default=d.max_value,
                   help="Largest plausible callout number.")
    g.add_argument("--aspect-min", type=float, default=d.aspect_min)
    g.add_argument("--aspect-max", type=float, default=d.aspect_max)
    g.add_argument("--size-band-lo", type=float, default=d.size_band_lo,
                   help="Low edge of the size band, as a multiple of the page "
                        "median glyph height.")
    g.add_argument("--size-band-hi", type=float, default=d.size_band_hi,
                   help="High edge of the size band (multiple of median).")
    g.add_argument("--isolation-radius", type=float,
                   default=d.isolation_radius_mult,
                   help="Neighbour distance for the isolation test, as a "
                        "multiple of median glyph height.")
    g.add_argument("--isolation", action="store_true",
                   help="Enable the isolation filter: reject a callout that has "
                        "a non-numeric neighbour on its baseline. Off by "
                        "default - it cost more real callouts than it saved.")
    g.add_argument("--no-normalize", action="store_true",
                   help="Disable letter->digit confusable correction.")
    g.add_argument("--nms-iou", type=float, default=d.nms_iou)
    g.add_argument("--periodic-min-run", type=int, default=d.periodic_min_run,
                   help="Reject evenly-spaced collinear runs of the same value "
                        "at least this long (line-art noise). 0 disables.")
    g.add_argument("--no-subcallouts", action="store_true",
                   help="Reject hyphenated sub-callouts like '5-1'. Samsung "
                        "diagrams use them heavily; GE and Whirlpool do not.")
    g.add_argument("--page-number-margin", type=float,
                   default=d.page_number_margin,
                   help="Bottom fraction of the page in which a dash-wrapped "
                        "number ('-118-') is treated as a page number rather "
                        "than a callout. 0 disables.")
    g.add_argument("--exclude-region", action="append", default=[],
                   metavar="X1,Y1,X2,Y2",
                   help="Reject detections centred in this region, in percent "
                        "of image size. Repeatable. Off by default.")


def config_from_args(args) -> FilterConfig:
    regions = []
    for spec in args.exclude_region:
        parts = [float(v) for v in spec.split(",")]
        if len(parts) != 4:
            raise ValueError(f"--exclude-region needs 4 values, got: {spec}")
        regions.append(tuple(parts))

    return FilterConfig(
        min_rec_score=args.min_rec_score,
        max_value=args.max_value,
        aspect_min=args.aspect_min,
        aspect_max=args.aspect_max,
        size_band_lo=args.size_band_lo,
        size_band_hi=args.size_band_hi,
        isolation_radius_mult=args.isolation_radius,
        isolation=args.isolation,
        normalize_confusables=not args.no_normalize,
        allow_subcallouts=not args.no_subcallouts,
        nms_iou=args.nms_iou,
        periodic_min_run=args.periodic_min_run,
        page_number_margin=args.page_number_margin,
        exclude_regions=tuple(regions),
    )
