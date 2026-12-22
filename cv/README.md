# Callout Detector — OCR-first pipeline (PaddleOCR)

Turn an appliance exploded-view parts diagram into an **interactive clickable
diagram**: click a numbered callout → jump to that part (name, part number, price,
buy link).

This is the **OCR-first** pipeline. It replaces an earlier YOLO + EasyOCR approach,
where the YOLO localization stage stalled at ~33% mAP@50 because
hand-annotating training boxes was the bottleneck. Here there is **no detector to
train and nothing to annotate**: PaddleOCR does detection and recognition in one
pass, and a chain of heuristic filters separates callout numerals from every other
piece of text on the page.

See [`callout-detection-pipeline-notes.md`](callout-detection-pipeline-notes.md) for
the research that led here.

## Results

### Real manufacturer diagrams

Corpus: **22 diagrams, 3 manufacturers, 5 models**, formats PNG (palette and
1-bit), WebP and AVIF, from 752x1028 up to 3348x4623. Stock PP-OCRv6 weights,
default settings, no training of any kind. These diagrams belong to their
manufacturers, so neither they nor their ground truth are in this repository;
the synthetic catalog below is the runnable stand-in.

Ground truth is reviewer-corrected pipeline output (see "Ground truth" below), so
diagrams nobody reviewed score 100% by construction. Only the reviewed rows
measure anything:

| | reviewed (16 diagrams, 495 callouts) |
|---|---|
| Detection recall | **93.1%** |
| Digit accuracy | **92.3%** |
| Precision | **97.9%** |
| End-to-end F1 | **95.9%** |

By manufacturer, GE and Whirlpool's full-resolution sheets are essentially solved;
Samsung and the low-resolution AVIF pages carry nearly all the error. The three
failure modes, in order of cost:

1. **Adjacent callouts merged into one detection region.** `1-8` and `1-7` printed
   side by side come back as a single unreadable region, losing both. This is the
   largest single cause of missed callouts and it is a detector behaviour, not
   something the filters can recover.
2. **Hallucinated reads off dense hardware graphics.** Control-panel buttons and
   small repeated brackets produce confident phantom numbers (`888` at 0.93,
   `1188` at 0.75). They score *higher* than some real callouts, so no confidence
   threshold separates them.
3. **Stacked callout lists on low-resolution sources.** The 752x1028 AVIF pages
   print callouts in vertical columns that merge into one region. `--upscale`
   does **not** help — `--det-limit-type min` already scales the short side to
   1600 internally, so it is redundant.

Runtime is ~15s per page at 1000px and ~30-45s at 2448-3348px, CPU only on Apple
Silicon (paddlepaddle has no Metal backend). Pages wider than 4000px are
downscaled by PaddleOCR itself.

### Synthetic catalog

`../data/generator` draws 32 diagrams for 10 invented models and records where it
put every label, so this ground truth is **independent of the pipeline**, which the
real corpus's is not (see "Ground truth" below).

| | 32 diagrams, 868 labels |
|---|---|
| Detection recall | **98.4%** (854 / 868) |
| Digit accuracy | **98.2%** (2 misread) |
| Precision | **99.8%** (0 false positives) |
| End-to-end F1 | **99.0%** |

The errors reproduce failure mode 1 above rather than anything new. 13 of the 14
missed labels are pairs printed side by side on one line (`120` beside `110`), which
PaddleOCR returns as one region that the callout-shape filter rejects; the same merge
turned `4` and `8` into a confident `48`. The other misread is a leader line touching
a numeral, read as an extra digit (`117` as `1171`). Runtime was 13 minutes for the
32 pages, CPU only.

The synthetic sheets are clean renders: no scanning noise, no low-resolution
sources, no labels crowded together. They show the pipeline works end to end on
data anyone can regenerate, not that it beats the real-corpus numbers above.

```bash
cd ../data && python -m generator          # images + ground truth
cd ../cv && python src/run_pipeline.py      # defaults to ../data/synthetic/images
python src/evaluate.py --gt-dir ../data/synthetic/groundtruth
```

## How it works

```
diagram image
     │
     ▼
[1] PaddleOCR det + rec  ──►  every text region on the page      (src/detect_callouts.py)
     │                        cached to <key>.ocr.json
     ▼
[2] heuristic filters    ──►  callouts only                      (src/filters.py)
     │                        callout shape · size band · periodic runs
     ▼
   hotspot JSON  [{number, x_pct, y_pct, box_conf, ocr_conf}]    (src/build_hotspots.py)
     │                        + <key>.overlay.png for review    (src/overlay.py)
     ▼
[3] HTML builder         ──►  self-contained clickable diagram   (src/build_html.py)
                              + parts.json → click → part panel
```

Two design choices are worth knowing before you change anything:

**Stages 1 and 2 are separate processes with a JSON cache between them.** OCR costs
15–30s per page on CPU; filtering costs milliseconds. Because raw detections are
written to disk *unfiltered*, you can retune any threshold and re-score instantly
without re-running the model.

**Filters annotate, they never drop.** A rejected detection stays in the list with a
`reject` reason, which is what lets `overlay.py` draw *why* something was discarded.
A missing callout shows up as a red box with a label, not as an absence.

## Setup

System Python 3.14 is too new for the paddle stack. This repo pins 3.12 via
pyenv and manages dependencies with Poetry:

```bash
pyenv install 3.12.14   # if not already installed
poetry install
```

Poetry creates the virtualenv in `.venv/` (see `poetry.toml`). Run commands
with `poetry run ...` or `poetry shell`.

Model weights (~50 MB, PP-OCRv6) download automatically on first run.

## Repo layout

Source diagrams sit in a raw tree, `../data/synthetic/images` by default
(override with `--raw-root` or `$RAW_DIAGRAMS_ROOT`), and **every artifact
mirrors that tree**:

```
{raw}/
  {brand}/{model}/diagrams/{name}.png
                         full-size source diagrams (NOT thumbnails)
  {brand}/{model}/results.json
                         parts per diagram -> the part tables
data/                    (not in this repo: the real corpus's review data)
  groundtruth/{brand}/{model}/{name}.gt.json
                         callout lists, each flagged reviewed / seeded
  groundtruth_corrections.json
                         reviewer drop/fix/add applied when building the above
src/
  paths.py               the tree/key conventions every stage shares
  ocr_engine.py          PaddleOCR wrapper; the only module that imports it
  filters.py             the heuristic chain + its CLI flags
  run_pipeline.py        walks the tree and runs all stages  <- start here
  detect_callouts.py     [1] one image -> raw OCR JSON
  build_hotspots.py      [2] raw OCR JSON -> hotspot JSON (+ overlay)
  overlay.py             debug renderer: green = kept, red = rejected + why
  build_groundtruth.py   ground truth = output + reviewer corrections
  evaluate.py            hotspots vs ground truth -> recall / accuracy / precision
  build_html.py          [3] image + hotspots + parts -> clickable HTML
  template.html          HTML/SVG/JS shell used by build_html.py
  migrate_groundtruth.py one-off: re-home flat .gt.json into the tree
outputs/{brand}/{model}/{name}.{hotspots.json,overlay.png,html}
.ocr_cache/{brand}/{model}/{name}.ocr.json     raw OCR, cached for --skip-ocr
.parts_cache/{brand}/{model}/{name}.parts.json results.json sliced per diagram
```

A diagram's identity is its path relative to the raw tree with the
extension dropped and the redundant `diagrams/` level squeezed out — its
**key**, e.g. `Norvik/NVW4510SW0/NV240101-00001`. Every stage keys off that
rather than the bare filename, so two models can both contain a `00001.jpg`
without colliding.

## Workflow

```bash
source .venv/bin/activate

# Everything: OCR -> filter -> overlay -> HTML, mirroring the tree
python src/run_pipeline.py

# Scope to one brand or one model
python src/run_pipeline.py --scope Norvik
python src/run_pipeline.py --scope Norvik/NVW4510SW0

# Point at another diagram tree
python src/run_pipeline.py --raw-root /path/to/diagrams

# Retune filters against cached OCR — seconds, not minutes
python src/run_pipeline.py --skip-ocr --size-band-hi 2.0

# Rebuild ground truth from output + reviewer corrections
python src/build_groundtruth.py

# Score against ground truth
python src/evaluate.py --gt-dir ../data/synthetic/groundtruth --verbose
python src/evaluate.py --gt-dir ../data/synthetic/groundtruth --scope Calden
```

Then open `outputs/**/*.overlay.png` to eyeball the filter verdicts and
`outputs/**/*.html` for the finished diagram.

`run_pipeline.py` constructs PaddleOCR **once per run** rather than once per image,
which saves roughly ten seconds of model load per diagram over shell-looping the
stage CLIs. Those CLIs still work standalone on a single image and take the same
`--raw-root` convention:

```bash
python src/detect_callouts.py --image ../data/synthetic/images/Norvik/NVW4510SW0/diagrams/NV240101-00001.png --out outputs/
python src/build_hotspots.py  --ocr .ocr_cache/Norvik/NVW4510SW0/NV240101-00001.ocr.json --out outputs/
```

### Adding diagrams

Put them in `{raw}/{brand}/{model}/diagrams/`, then
`python src/run_pipeline.py --scope {brand}/{model}`. Part tables come from that
model's `results.json` automatically — no manual step. A hand-written
`parts.json` beside the diagrams still wins if one is present (the lookup walks
upward, so a brand-wide table works too), and `data/parts.json` is the last
resort.

## The filter chain

Applied in this order by `filters.py`. Every threshold is a CLI flag on
`build_hotspots.py` and `run_pipeline.py`.

| # | Filter | Rule | What it removes |
|---|--------|------|-----------------|
| 1 | confusable norm | on tokens of **2–8** chars **starting with a digit**, map `O→0 l→1 S→5 B→8` …; keep only if the *whole* token becomes a callout | recovers `l8` → `18` |
| 2 | callout shape | must match `^\d{1,4}[A-Z]?(-\d{1,3})?$` after stripping edge punctuation | `Load Size`, `GREASE`, `1. Freezer`, `SEE PAGE #7`, `(ART NO. WH1023 C23)` |
| 3 | rec score | `≥ --min-rec-score` (0.60) | garbage read off leader lines |
| 4 | value sanity | no leading zero in either part, main in `1..--max-value` (9999) | `0000` off rivets; `02` off a bracket; `9-04` date stamps |
| 5 | **page number** | dash-wrapped number (`-118-`) in the bottom `--page-number-margin` (8%) of the page | LG's per-sheet page number |
| 6 | aspect ratio | `0.15 ≤ w/h ≤ 6.0` | line fragments, hatching |
| 7 | **size band** | height within `[0.6, 2.2] ×` the **page's own median** glyph height | dial labels, SKU stickers, sheet titles |
| 8 | isolation | reject a callout with a non-numeric neighbour on its baseline. **Off by default** | (see below) |
| 9 | exclude region | `--exclude-region X1,Y1,X2,Y2` in percent, repeatable. **Off by default** | fixed page furniture |
| 10 | **periodic run** | reject ≥4 same-value detections that are collinear *and* evenly pitched | dashed borders read as a column of `11` |
| 11 | NMS | merge boxes with IoU > 0.5, keep the better read | duplicate boxes on one numeral |

Filter 2 is the one that keeps having to change as manufacturers arrive, and it is
the first place to look when a new brand comes back nearly empty.

- **Samsung numbers sub-parts `5-1` … `5-9`.** A digits-only pattern threw every one
  away — on some pages that was most of the diagram. `--no-subcallouts` restores the
  old behaviour.
- **LG suffixes every callout with a letter** (`141A`, `630Q`, `133E`). Nine
  `LRFOC2606S` sheets carry 164 of them and a digits-only pattern rejected all 164.
  Worse than the miss was what filter 1 then did with them: `B→8` and `D→0` quietly
  rewrote `141B` into `1418` and `145D` into `1450`, so a third of the page arrived
  in the hotspot file **numbered wrongly but looking perfectly valid**. A silent
  corruption beats a visible gap only from the pipeline's point of view.

The suffix is a single **uppercase** letter. Lowercase tails in this corpus are never
callouts, only stray reads off hatching (`0m`, `4M`, `D0`, all at rec<0.6), and
admitting them just hands filter 1 more junk to launder into numbers.

Filter 7 is what makes this portable across resolutions. Callouts on a page are set
in one type size, so calibrating against that page's own median height — rather
than fixed pixel bounds — handles 752×1028 and 3348×4623 with one setting.

### Defaults that were wrong first

Each of these was measured over the corpus, not guessed. They are the non-obvious
part of the pipeline, so changing them without re-measuring is how it regresses.

- **`--max-value` is 9999, not 999.** Four-digit callouts are real (`1001`–`1072` on
  one fridge). A 999 ceiling silently deleted 50 genuine callouts from one page.
- **Isolation is OFF.** "A callout stands alone, so a digit with a neighbour is
  embedded text" sounds right and cost real callouts three separate times. Measured
  over 22 diagrams it rejected 7 detections, **6 of them read at rec=1.00** and all
  6 genuine (`40-1`, `31`, `1-6`, `2-4`, `29`, `7`). Its intended target never
  reaches it: PaddleOCR returns the footer as one token, which filter 2 kills.
- **Confusable substitution skips single characters, and anything not starting with
  a digit.** With no neighbouring digits to corroborate, swapping one letter is a coin
  flip — a lone `B` became a phantom `8`. The leading-digit rule costs nothing (every
  callout in the corpus starts with one) and kills the one shape that reliably got
  laundered into a false positive: LG's `B06` view marker, printed at exactly callout
  size and so invisible to the size band, arriving as callout `806` on four sheets.
- **Confusable substitution currently rescues nothing.** Measured over the whole
  cached corpus it fires on three non-LG tokens — `S8O`, `0O`, `D0` — and all three
  are sub-threshold junk that filter 3 discards anyway. It is kept for a future
  corpus of softer scans, but before the letter suffix reached filter 2 it was a net
  *negative*: its only real work was corrupting LG callouts. Re-measure before
  trusting it.
- **The page-number filter needs both signals.** Dash wrapping is the strong one —
  nothing else on these sheets is typeset `-118-` — but it is paired with the bottom
  margin so that a real callout which only *looks* wrapped, because the detector
  swallowed leader line on both sides, stays safe in the drawing body. Note the
  filter runs before the size band on purpose: an LG page number is set larger than
  the callouts (38px against a 27px median) and would otherwise drag the
  calibration.
- **Leading zeros are rejected**, including in the sub-part (`9-04` is a date stamp).
- **The size band ceiling is 2.2, not 1.6.** The detector often swallows a few pixels
  of the leader line touching a numeral, inflating that box well past the page
  median. Recall plateaus at 2.2; sheet titles run 3–4× and are still caught.
- **The periodic-run filter is value-scoped on purpose.** Manufacturers *do* print
  callout lists as evenly-spaced columns — but with different values. Only a
  collinear, evenly-pitched run of the *same* value is line-art noise. On one
  Whirlpool page a single dashed border produced 11 phantom callouts this way.

### Tuning guide

Work from the overlay PNGs; the reject label names the knob.

| Symptom | Try |
|---|---|
| Real callouts labeled `size_band` | widen `--size-band-hi` / `--size-band-lo` |
| Real callouts labeled `not_isolated` | you enabled `--isolation`; turn it back off |
| Real callouts labeled `not_digits` on a new brand | check its callout grammar (letter suffix? sub-parts?) against filter 2 |
| Real callouts labeled `page_number` | lower `--page-number-margin`, or `0` to disable |
| Real callouts labeled `periodic_run` | raise `--periodic-min-run`, or `0` to disable |
| Callouts with **no box at all** | a detector miss — filters cannot reach it. See "Detector thresholds" |
| Phantom numbers on hardware graphics | no reliable fix today; see Known limitations |

### Detector thresholds: leave them alone

Loosening stage 1 to catch more regions is the obvious instinct and it **makes
results worse**. On the earlier 7-diagram corpus, defaults gave 99.5% recall / 100%
precision; `--det-box-thresh 0.3 --det-unclip-ratio 2.2` gave 97.7% / 98.6%.

It recovers the one callout the defaults miss, loses five others and invents three.
The mechanism matters: a higher unclip ratio inflates *every* box, which raises the
page's median glyph height (45px → 51px on one page), which shifts the
self-calibrating size band in filter 6 out from under the real callouts. **Stage 1
and stage 2 are coupled through that median.** If you do loosen the detector,
re-check the size band.

`--upscale` is likewise redundant: `--det-limit-type min` already scales the short
side up to `--det-limit-side-len`, so upscaling first changes nothing (measured: 105
callouts at 1.0x, 105 at 2.0x, 100 at 3.0x on the AVIF pages).

## Output schema

`build_hotspots.py` emits exactly what the pre-existing `build_html.py` expects, so
the HTML stage is shared with the old YOLO pipeline unchanged and the two remain
swappable:

```json
[{"number": "557", "x_pct": 41.2, "y_pct": 63.5, "box_conf": 0.98, "ocr_conf": 0.99}]
```

Two conventions carried over deliberately:

- **Not deduplicated by number.** The same callout legitimately appears more than
  once per page (a part used in two symmetric places — `250` and `18` twice on
  `G2401562-00001`, `142` three times on `G0606110-00001`). Each occurrence is its
  own hotspot; many hotspots map to one `parts.json` entry.
- **Low-confidence reads are kept with `number: null`**, not dropped, so
  `template.html` renders them red for manual review rather than losing them
  silently.

## Ground truth and evaluation

`data/groundtruth/{brand}/{model}/{name}.gt.json` lists the callouts a human
can see on the page:

```json
{"image": "50047587-00003.png", "key": "Samsung/RB12J8896S4:AA-00/50047587-00003",
 "reviewed": true,
 "callouts": [{"number": "18-2", "x_pct": 30.1, "y_pct": 7.3}]}
```

These are **digit lists with approximate positions, not box annotations** — the
coordinates only decide which prediction corresponds to which ground-truth item, so
a page carrying `18` twice scores as two items. Nothing here requires drawing boxes,
which is the whole point of dropping YOLO.

### How it is built, and what that does not prove

Ground truth is **not independently authored**. `build_groundtruth.py` seeds it from
the pipeline's own output, then applies reviewer corrections recorded in
`data/groundtruth_corrections.json`:

```
drop   a false positive the pipeline emitted
fix    a value it misread, keeping the position
add    a callout the detector never proposed a box for
```

The consequence is unavoidable and worth stating plainly: **for a diagram nobody
reviewed, the ground truth IS the output**, so it scores 100% by construction and
proves nothing. Every file carries a `reviewed` flag and `evaluate.py` reports the
two populations on separate rows — read the `REVIEWED` row, ignore `seeded only`.

Currently **16 of 22 diagrams are reviewed**. To review another: open its
`outputs/**/*.overlay.png` beside the source diagram, add an entry to
`groundtruth_corrections.json` with `"reviewed": true`, and re-run
`build_groundtruth.py`. Corrections are matched by value and approximate position,
so rebuilding after a filter change keeps them applied.

Even on reviewed pages this measures "no errors found by inspection" rather than
ground truth in the strict sense — a false positive the reviewer also missed stays
invisible.

`evaluate.py` reports three numbers that fail for different reasons:

- **Detection recall** — was the callout found at all, digits ignored? Low means
  PaddleOCR's *detector* missed regions, and no filter change will help.
- **Digit accuracy** — of those found, was the number read correctly? A *recognition*
  problem.
- **Precision** — of the hotspots emitted, how many are real? Low means the *filter
  chain* is too permissive; retune against the cached `.ocr.json`.

## Known limitations

- **Merged adjacent callouts.** Two callouts printed side by side (`1-8  1-7`) or
  stacked in a column come back as one unreadable region and both are lost. This is
  the biggest single source of missed callouts. It happens in stage 1, so no filter
  can recover it.
- **Hallucinated numbers on dense hardware graphics.** Control-panel buttons, LED
  arrays and repeated brackets produce confident phantom reads (`888` @ 0.93,
  `1188` @ 0.75, `880`, `88`). They outscore some genuine callouts, so there is no
  confidence threshold that separates them. The periodic-run filter catches only the
  regularly-spaced subset (dashed borders).
- **Low-resolution sources.** The 752×1028 AVIF pages merge stacked callout lists.
  Prefer full-resolution sources; `--upscale` does not help (see above).
- **Duplicate numbers per diagram** are handled by design, but it means hotspot count
  is not a proxy for distinct part count.
- **Dense clusters with crossing leader lines** — attributing a number to the right
  *part* can misfire even when the number is read correctly. Nothing in this pipeline
  attempts leader-line tracing.
- **Part tables come from each model's `results.json`**, sliced per diagram, so
  hotspots resolve to part numbers and prices. Where two rows share one callout
  number (~2% of rows in the real corpus) the first wins — a hotspot can only
  point at one part.
- **Cross-manufacturer generalization is now partly tested** — GE, Samsung and
  Whirlpool all work, but only after Samsung forced the sub-callout change. Assume a
  fourth brand will surface a convention nobody has seen and check its overlays first.
