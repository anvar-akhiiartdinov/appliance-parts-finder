# cv: callout detection

Turns an exploded-view parts diagram into a clickable one: click a numbered callout to
see that part's name, number, price and buy link.

PaddleOCR detects and reads the text on the page, and a chain of heuristic filters keeps
only the callout numbers. There is no detector to train and nothing to annotate. This
replaces an earlier YOLO + EasyOCR approach, where YOLO stalled at ~33% mAP@50 because
hand-annotating training boxes was the bottleneck.

See [`callout-detection-pipeline-notes.md`](callout-detection-pipeline-notes.md) for the
research that led here.

## Results

### Real manufacturer diagrams

The corpus is 22 diagrams from 3 manufacturers and 5 models, in PNG (palette and 1-bit),
WebP and AVIF, from 752x1028 up to 3348x4623. It uses stock PP-OCRv6 weights and default
settings. The diagrams belong to their manufacturers, so neither they nor their ground
truth are in this repository; the synthetic catalog below is the runnable stand-in.

The ground truth is pipeline output corrected by a reviewer (see "Ground truth and
evaluation"), so a diagram nobody reviewed scores 100% by construction. Only the
reviewed ones count here:

| | 16 reviewed diagrams, 495 callouts |
|---|---|
| Detection recall | 93.1% |
| Read correctly | 92.3% |
| Precision | 97.9% |
| End-to-end F1 | **95.0%** |

GE's and Whirlpool's full-resolution sheets have few errors. Samsung and the
low-resolution AVIF pages carry nearly all of them. The three failure modes, most costly
first:

1. **Adjacent callouts merged into one region.** `1-8` and `1-7` printed side by side
   come back as a single unreadable region, and both are lost. This is the largest single
   cause of missed callouts. It happens in the detector, so the filters can't recover it.
2. **Phantom numbers on dense hardware graphics.** Control-panel buttons, LED arrays and
   small repeated brackets are read as confident numbers (`888` at 0.93, `1188` at 0.75,
   also `880` and `88`). Some score higher than real callouts, so no confidence threshold
   separates them. The periodic-run filter catches only evenly spaced ones, such as
   dashed borders.
3. **Stacked callout lists on low-resolution pages.** The 752x1028 AVIF pages print
   callouts in vertical columns that merge into one region. `--upscale` doesn't help (see
   "Detector thresholds"); use full-resolution sources where you can.

Runtime is ~15s per page at 1000px and ~30-45s at 2448-3348px, CPU only on Apple
Silicon (paddlepaddle has no Metal backend). Pages wider than 4000px are
downscaled by PaddleOCR itself.

### Synthetic catalog

`../data/generator` draws 32 diagrams for 10 invented models and records where it put
every label. Unlike the real corpus's, this ground truth is independent of the pipeline.

| | 32 diagrams, 868 labels |
|---|---|
| Detection recall | 98.4% (854 / 868) |
| Read correctly | 98.2% (852 / 868) |
| Precision | 99.8% (852 / 854) |
| End-to-end F1 | **99.0%** |

Most of the errors are failure mode 1. Seven pairs of labels printed side by side came
back as one region each. Six were read as a pair, such as `120 110`, and rejected by the
callout-shape filter, so both labels were lost. The seventh, `4` and `8`, was read as a
confident `48`, which counts as one miss and one misread. That makes 13 of the 14 missed
labels; the last is a lone `5` that the detector never boxed. The other misread is a
leader line touching a numeral, read as an extra digit (`117` as `1171`). There were no
false positives. Runtime was 13 minutes for the 32 pages, CPU only.

The synthetic sheets are clean renders, with no scanning noise, low-resolution sources or
crowded labels. The score says little about harder pages, but anyone can reproduce it:

```bash
cd ../data && python -m generator
cd ../cv && python src/run_pipeline.py
python src/evaluate.py --gt-dir ../data/synthetic/groundtruth
```

The generator draws the images and their ground truth, and the pipeline reads those images
by default.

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

Two things to know before changing anything:

- **OCR and filtering are separate stages with a JSON cache between them.** OCR takes
  15–45s per page on CPU; filtering takes milliseconds. The cache holds the unfiltered
  detections, so you can change a threshold and re-score without re-running the model.
- **Filters mark detections instead of deleting them.** A rejected detection keeps a
  `reject` reason, and `overlay.py` draws it as a red box with that reason.

## Setup

Python 3.14 is too new for the paddle stack, so this project pins 3.12 with pyenv and
manages dependencies with Poetry:

```bash
pyenv install --skip-existing 3.12.14
poetry install
```

Poetry creates the virtualenv in `.venv/` (see `poetry.toml`). Run commands with
`poetry run ...`, or activate `.venv` first as below.

Model weights (PP-OCRv6, about 130 MB) download automatically on first run.

## Repo layout

Source diagrams sit in a raw tree, `../data/synthetic/images` by default (override with
`--raw-root` or `$RAW_DIAGRAMS_ROOT`). Every artifact mirrors that tree:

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
  evaluate.py            hotspots vs ground truth -> recall / precision / F1
  build_html.py          [3] image + hotspots + parts -> clickable HTML
  template.html          HTML/SVG/JS shell used by build_html.py
  migrate_groundtruth.py one-off: re-home flat .gt.json into the tree
outputs/{brand}/{model}/{name}.{hotspots.json,overlay.png,html}
.ocr_cache/{brand}/{model}/{name}.ocr.json     raw OCR, cached for --skip-ocr
.parts_cache/{brand}/{model}/{name}.parts.json results.json sliced per diagram
```

Each diagram is identified by its key: its path relative to the raw tree, without the
extension or the `diagrams/` level, e.g. `Norvik/NVW4510SW0/NV240196-00001`. Every stage
uses the key rather than the bare filename, so two models can both contain a `00001.jpg`.

## Workflow

Activate the environment with `source .venv/bin/activate`, then:

| To | Run |
|---|---|
| Run every stage: OCR, filters, overlays, HTML | `python src/run_pipeline.py` |
| Run one brand | `python src/run_pipeline.py --scope Norvik` |
| Run one model | `python src/run_pipeline.py --scope Norvik/NVW4510SW0` |
| Use another diagram tree | `python src/run_pipeline.py --raw-root /path/to/diagrams` |
| Retune the filters on cached OCR (takes seconds) | `python src/run_pipeline.py --skip-ocr --size-band-hi 2.0` |
| Rebuild ground truth from the output and reviewer corrections | `python src/build_groundtruth.py` |
| Score against ground truth | `python src/evaluate.py --gt-dir ../data/synthetic/groundtruth --verbose` |
| Score one brand | `python src/evaluate.py --gt-dir ../data/synthetic/groundtruth --scope Calden` |

Then open `outputs/**/*.overlay.png` to check the filter verdicts and
`outputs/**/*.html` for the finished diagram.

`run_pipeline.py` loads PaddleOCR once per run, which saves about ten seconds per diagram
over calling the stage CLIs in a loop. The CLIs also work on a single image:

```bash
python src/detect_callouts.py --image ../data/synthetic/images/Norvik/NVW4510SW0/diagrams/NV240196-00001.png
python src/build_hotspots.py --ocr .ocr_cache/Norvik/NVW4510SW0/NV240196-00001.ocr.json --out outputs/
```

### Adding diagrams

Put them in `{raw}/{brand}/{model}/diagrams/`, then run
`python src/run_pipeline.py --scope {brand}/{model}`. Part tables come from that model's
`results.json`. If it has no entry for a diagram, the pipeline uses a hand-written
`parts.json` beside the diagrams (the lookup walks upward, so a brand-wide table works
too), then `data/parts.json`.

## The filter chain

`filters.py` applies these in order. Nearly every threshold is a CLI flag on
`build_hotspots.py` and `run_pipeline.py`.

| # | Filter | Rule | What it's for |
|---|--------|------|---------------|
| 1 | confusable norm | on tokens of 2–8 chars starting with a digit, map `O→0 l→1 S→5 B→8` …; keep only if the whole token becomes a callout | recovers `5l` → `51` |
| 2 | callout shape | must match `^\d{1,4}[A-Z]?(-\d{1,3})?$` after stripping edge punctuation | removes `Load Size`, `GREASE`, `1. Freezer`, `SEE PAGE #7`, `(ART NO. WH1023 C23)` |
| 3 | rec score | `≥ --min-rec-score` (0.60) | removes garbage read off leader lines |
| 4 | value sanity | no leading zero in either part, main in `1..--max-value` (9999) | removes `0000` off rivets, `02` off a bracket, `9-04` date stamps |
| 5 | page number | dash-wrapped number (`-118-`) in the bottom `--page-number-margin` (8%) of the page | removes LG's per-sheet page number |
| 6 | aspect ratio | `0.15 ≤ w/h ≤ 6.0` | removes line fragments, hatching |
| 7 | size band | height within `[0.6, 2.2] ×` the page's own median glyph height | removes dial labels, SKU stickers, sheet titles |
| 8 | isolation | reject a callout with a non-numeric neighbour on its baseline; off by default | see below |
| 9 | exclude region | `--exclude-region X1,Y1,X2,Y2` in percent, repeatable; off by default | removes fixed page furniture |
| 10 | periodic run | reject ≥4 same-value detections that are collinear and evenly pitched | removes dashed borders read as a column of `11` |
| 11 | NMS | merge boxes with IoU > 0.5, keep the better read | removes duplicate boxes on one numeral |

Filter 2 has had to change for new manufacturers, so check it first when a new brand
comes back nearly empty:

- **Samsung** numbers sub-parts `5-1` … `5-9`. A digits-only pattern rejected all of
  them, which on some pages was most of the diagram. `--no-subcallouts` restores that
  behaviour.
- **LG** adds a letter to every callout (`141A`, `630Q`, `133E`). Nine `LRFOC2606S`
  sheets carry 164 of them, and a digits-only pattern got none right. Filter 1 turned
  about a third into valid-looking wrong numbers (`141B` into `1418`, `145D` into
  `1450`) that reached the hotspot file, and the rest were rejected.

The suffix must be a single uppercase letter. In this corpus a lowercase tail is never a
callout, only a stray read off hatching (such as `0m`), and accepting those would give
filter 1 more junk to turn into numbers.

Filter 7 lets one setting cover every resolution. Callouts on a page share one type size,
so it calibrates against that page's median height instead of fixed pixel bounds. The
same setting handles 752×1028 and 3348×4623.

### Defaults corrected by measurement

Each of these was measured over the corpus. Re-measure before changing one.

- **`--max-value` is 9999, not 999.** Four-digit callouts are real (`1001`–`1072` on
  one fridge). A ceiling of 999 dropped 50 real callouts from one page.
- **Isolation is off.** It assumes that a digit with a neighbour is part of other text.
  Over 22 diagrams it rejected 7 detections, and 6 of them were real callouts read at
  rec=1.00 (`40-1`, `31`, `1-6`, `2-4`, `29`, `7`). The footer it was meant to catch never
  reaches it: PaddleOCR returns the footer as one token, which filter 2 rejects.
- **Confusable substitution skips single characters and anything not starting with a
  digit.** With no neighbouring digits to check against, swapping one letter is a guess:
  a lone `B` became a phantom `8`. The leading-digit rule costs nothing, because every
  callout in the corpus starts with one. It also stops LG's `B06` view marker, which is
  printed at callout size, so the size band lets it through; it used to arrive as callout
  `806` on four sheets.
- **Confusable substitution has not rescued a real callout yet.** Over the whole cached
  corpus, the non-LG tokens it changed (`S8O`, `0O`, `D0`) were low-confidence junk that
  filter 3 discards anyway. Before filter 2 accepted letter suffixes it did harm, by
  corrupting LG callouts. It is kept for a future corpus of softer scans; re-measure
  before relying on it.
- **The page-number filter needs both signals.** Nothing else on these sheets is typeset
  like `-118-`, but a real callout can look wrapped in dashes when the detector picks up
  leader line on both sides. Requiring the bottom margin as well protects those. The
  filter runs before the size band because an LG page number is larger than the callouts
  (38px against a 27px median) and would skew the calibration.
- **Leading zeros are rejected**, including in the sub-part (`9-04` is a date stamp).
- **The size band ceiling is 2.2, not 1.6.** The detector often picks up a few pixels of
  the leader line touching a numeral, which makes that box much taller than the page
  median. Recall plateaus at 2.2; sheet titles run 3–4× and are still caught.
- **The periodic-run filter compares values.** Manufacturers do print callout lists as
  evenly spaced columns, but with different values. Only a collinear, evenly spaced run
  of the same value is line-art noise. On one Whirlpool page a single dashed border
  produced 11 phantom callouts this way.

### Tuning guide

Work from the overlay PNGs; the reject label names the filter to adjust.

| Symptom | Try |
|---|---|
| Real callouts labeled `size_band` | widen `--size-band-hi` / `--size-band-lo` |
| Real callouts labeled `not_isolated` | you enabled `--isolation`; turn it back off |
| Real callouts labeled `not_digits` on a new brand | check its callout grammar (letter suffix? sub-parts?) against filter 2 |
| Real callouts labeled `page_number` | lower `--page-number-margin`, or `0` to disable |
| Real callouts labeled `periodic_run` | raise `--periodic-min-run`, or `0` to disable |
| Callouts with no box at all | the detector missed them, so no filter can help; see "Detector thresholds" |
| Phantom numbers on hardware graphics | no reliable fix today; see failure mode 2 under "Results" |

### Detector thresholds

Leave these at their defaults. Loosening them to catch more regions makes results worse.
On the earlier 7-diagram corpus the defaults gave 99.5% recall / 100% precision;
`--det-box-thresh 0.3 --det-unclip-ratio 2.2` gave 97.7% / 98.6%. It recovered the one
callout the defaults missed, lost five others and invented three.

The cause is the size band. A higher unclip ratio enlarges every box, which raises the
page's median glyph height (45px → 51px on one page) and moves filter 7's band away from
the real callouts. If you do loosen the detector, re-check the size band.

`--upscale` doesn't help either, because `--det-limit-type min` already scales the short
side up to `--det-limit-side-len` (1600). On the AVIF pages it found 105 callouts at
1.0x, 105 at 2.0x and 100 at 3.0x.

## Output schema

`build_hotspots.py` writes the same format as the old YOLO pipeline, so `build_html.py`
needed no changes:

```json
[{"number": "557", "x_pct": 41.2, "y_pct": 63.5, "box_conf": 0.98, "ocr_conf": 0.99}]
```

- **Numbers are not deduplicated.** The same callout can appear more than once on a page,
  for example when a part is used in two symmetric places (`250` and `18` twice on
  `G2401562-00001`, `142` three times on `G0606110-00001`). Each occurrence is its own
  hotspot, and they all map to one `parts.json` entry, so the hotspot count is not a
  part count.
- **`number` can be `null`.** A read below `--ocr-min-conf` (0.30) keeps its hotspot
  without a number, and `template.html` shows it in red for review. With the default
  settings this never happens, because filter 3 already rejects reads below 0.60.

## Ground truth and evaluation

`data/groundtruth/{brand}/{model}/{name}.gt.json` lists the callouts on the page:

```json
{"image": "50047587-00003.png", "key": "Samsung/RB12J8896S4:AA-00/50047587-00003",
 "reviewed": true,
 "callouts": [{"number": "18-2", "x_pct": 30.1, "y_pct": 7.3}]}
```

These are numbers with approximate positions, not box annotations. The positions only
decide which prediction is matched to which callout, so a page with `18` twice is scored
as two callouts.

### How it is built

`build_groundtruth.py` starts from the pipeline's own output and applies reviewer
corrections from `data/groundtruth_corrections.json`:

```
drop   a false positive the pipeline emitted
fix    a value it misread, keeping the position
add    a callout the detector never proposed a box for
```

So a diagram nobody reviewed is compared with its own output and scores 100% by
construction. Each file has a `reviewed` flag. `evaluate.py` prints reviewed and seeded
diagrams on separate rows and computes F1 from the reviewed ones only.

16 of the 22 diagrams are reviewed. To review another, open its
`outputs/**/*.overlay.png` beside the source diagram, add an entry to
`groundtruth_corrections.json` with `"reviewed": true`, and re-run
`build_groundtruth.py`. Corrections are matched by value and approximate position,
so they still apply after a filter change.

A reviewed score is still not fully independent: a false positive that the reviewer also
missed stays invisible.

### What `evaluate.py` reports

- **Detection recall**: the share of callouts that were found, whatever number was read.
  When it's low, check the overlay: a red box means a filter rejected the callout, no box
  means the detector missed it.
- **Read correctly** (`correct` in the output): the share of callouts found with the right
  number. The gap between this and detection recall is misreads.
- **Precision**: the share of hotspots that are a real callout with the right number. When
  it's low, the filter chain is too permissive; retune it against the cached `.ocr.json`.
- **F1**: combines "read correctly" and precision.

## Known limitations

Besides the three failure modes under "Results":

- **Crossing leader lines.** In a dense cluster a number can be read correctly but
  attributed to the wrong part. Nothing here traces leader lines.
- **Shared callout numbers.** Where two rows in `results.json` share one callout number
  (~2% of rows in the real corpus) the first wins, because a hotspot can point at only one
  part.
- **New manufacturers.** Samsung's sub-parts and LG's letter suffixes each needed a change
  to filter 2. Expect the next brand to need one too, and check its overlays first.
