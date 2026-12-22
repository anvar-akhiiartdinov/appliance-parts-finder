"""The synthetic catalog is deterministic, internally consistent, and its
ground truth matches what is drawn."""
from __future__ import annotations

import csv
import importlib.util
import json
import re
from pathlib import Path

import pytest
from generator.__main__ import write
from generator.catalog import MODELS, build_catalog
from generator.draw import REGION, H, W, render

DATA = Path(__file__).resolve().parents[1]


@pytest.fixture(scope="module")
def cat():
    return build_catalog()


def _rows(c):
    return [(m.number, d.id, x.number, x.part.number, x.part.price, x.part.status, x.part.replaced_by)
            for m in c.models for d in m.diagrams for x in d.callouts]


def test_deterministic(cat):
    assert _rows(build_catalog()) == _rows(cat)
    assert _rows(build_catalog(seed=1)) != _rows(cat)


def test_shape(cat):
    assert [m.number for m in cat.models] == [m[1] for m in MODELS]
    assert {m.brand for m in cat.models} == {"Norvik", "Calden"}
    for m in cat.models:
        assert 3 <= len(m.diagrams) <= 4
        for d in m.diagrams:
            assert 12 <= len(d.callouts) <= 30
            numbers = [c.number for c in d.callouts]
            assert len(numbers) == len(set(numbers)), d.id
            assert all(re.fullmatch(r"\d{1,4}(-\d{1,3})?", n) for n in numbers), d.id
            assert re.fullmatch(r"(NV24|CD31)\d{4}-\d{5}", d.id)


def test_part_numbers_follow_each_brand_format(cat):
    for n in cat.parts:
        assert re.fullmatch(r"N\d{8}|CD\d{2}-\d{5}[A-HJK]", n), n


def test_variants_share_most_parts(cat):
    by = {m.number: {c.part.number for d in m.diagrams for c in d.callouts} for m in cat.models}
    a, b = by["NVW4510SW0"], by["NVW4510SW1"]
    assert len(a & b) / len(a | b) > 0.6


def test_supersession(cat):
    superseded = [p for p in cat.parts.values() if p.replaced_by]
    assert 15 <= len(superseded) <= 45
    assert all(p.status == "discontinued" for p in superseded)
    assert all(p.replaced_by in cat.parts for p in superseded)
    # Chains end, and are at most two hops long.
    for p in superseded:
        hops, cur = 0, p
        while cur.replaced_by:
            cur, hops = cat.parts[cur.replaced_by], hops + 1
        assert hops <= 2
    assert any(cat.parts[p.replaced_by].replaced_by for p in superseded), "expected a two-hop chain"
    on_diagrams = {c.part.number for m in cat.models for d in m.diagrams for c in d.callouts}
    assert not on_diagrams & {p.number for p in cat.replacement_parts()}


def test_rendered_labels_match_the_callouts(cat):
    model = cat.models[5]  # Calden washer: sub-callouts and repeated hardware
    diagram = model.diagrams[0]
    img, labels = render(model, diagram, seed=7)
    assert img.size == (W, H)
    expected = sorted(c.number for c in diagram.callouts for _ in range(c.copies))
    assert sorted(lb.number for lb in labels) == expected
    for lb in labels:
        assert REGION[0] <= lb.cx <= REGION[2] and REGION[1] <= lb.cy <= REGION[3]
    # The ink at each recorded centre's neighbourhood is dark: a label is really there.
    for lb in labels:
        box = img.crop((int(lb.cx) - 20, int(lb.cy) - 20, int(lb.cx) + 20, int(lb.cy) + 20))
        assert box.getextrema()[0] < 100, lb


def test_write_outputs(cat, tmp_path):
    small = type(cat)(cat.models[:1], cat.parts)
    stats = write(small, tmp_path, seed=7)
    rows = list(csv.DictReader(open(tmp_path / "catalog.csv")))
    assert len(rows) == stats["callouts"] == sum(len(d.callouts) for d in small.models[0].diagrams)
    gt_files = sorted((tmp_path / "groundtruth").rglob("*.gt.json"))
    assert len(gt_files) == len(small.models[0].diagrams)
    gt = json.loads(gt_files[0].read_text())
    assert gt["reviewed"] is True and gt["key"].startswith("Norvik/NVW4510SW0/")
    assert (tmp_path / "plates" / "NVW4510SW0.png").exists()
    assert (tmp_path / "images" / "Norvik" / "NVW4510SW0" / "results.json").exists()


def _build_r2():
    spec = importlib.util.spec_from_file_location("build_r2", DATA / "seed" / "build_r2.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def test_build_r2_fills_only_missed_callouts():
    merge = _build_r2().merge
    gt = [{"number": "1", "x_pct": 10, "y_pct": 10}, {"number": "2", "x_pct": 50, "y_pct": 50},
          {"number": "2", "x_pct": 80, "y_pct": 80}]
    pred = [{"number": "1", "x_pct": 10.5, "y_pct": 9.8}, {"number": "2", "x_pct": 50.2, "y_pct": 50.1},
            {"number": "7", "x_pct": 30, "y_pct": 30}]  # a false positive stays: no silent cleanup
    merged, filled = merge(gt, pred, tol=4.24)
    assert filled == 1
    assert merged[-1] == {"number": "2", "x_pct": 80, "y_pct": 80, "box_conf": None, "ocr_conf": None,
                          "source": "ground_truth"}
    assert len(merged) == 4
