# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""geumul add --normalize: a model in meters, on its bottom center, facing +Z (scene/normalize.py),
on the same root node fit uses (scene/gltf_scale.py)."""

from __future__ import annotations

import json
import shutil
from pathlib import Path

import pytest

from geumul.scene.gltf import read_gltf
from geumul.scene.gltf_scale import place, read_doc, root_nodes, scale_doc, write_doc
from geumul.scene.normalize import normalize, plan

REPO = Path(__file__).resolve().parents[2]
CHAIR = REPO / "parity/project/models/chair.glb"  # 0.48 x 0.505 x 0.48 m, on its bottom center


def made_wrong(dest: Path, factor: float = 1, turn: float = 0, move: tuple = (0, 0, 0)) -> Path:
    """chair.glb as another tool might have left it: under a root node that isn't ours."""
    shutil.copy(CHAIR, dest)
    doc, bin_ = read_doc(dest)
    for n in root_nodes(doc):
        place(n, [factor] * 3, turn, list(move))
        n["extras"] = {}
        n["name"] = "Root"
    write_doc(dest, doc, bin_)
    return dest


def box(file: Path) -> tuple[list[float], list[float]]:
    i = read_gltf(file)
    return i["min"], i["max"]


def test_a_model_made_in_centimeters_off_center_and_turned_is_put_right(tmp_path: Path) -> None:
    f = made_wrong(tmp_path / "bar-stool.glb", factor=100, turn=-90, move=(30, -20, 10))
    said = normalize(f, "-x")
    assert said[0] == "turned 90° so its front, -x, faces +Z"
    assert said[1] == "looked made in centimeters for a stool: scale 0.01"
    assert said[2].startswith("its origin moved to its bottom center")
    lo, hi = box(f)
    assert lo == pytest.approx([-0.24, 0, -0.24], abs=1e-6)
    assert hi == pytest.approx([0.24, 0.505, 0.24], abs=1e-6)
    assert normalize(f, "+z") == []  # already: the file isn't written
    doc, _ = read_doc(f)
    assert sum(1 for n in doc["nodes"] if n.get("name") == "fit") == 1


def test_a_model_already_right_is_left_as_it_was(tmp_path: Path) -> None:
    f = tmp_path / "chair.glb"
    shutil.copy(CHAIR, f)
    before = f.read_bytes()
    assert normalize(f) == []
    assert f.read_bytes() == before
    # a name the size table doesn't know: no units guessed, the rest still done
    g = made_wrong(tmp_path / "thing.glb", factor=100, move=(0, 5, 0))
    assert plan(read_gltf(g), "thing")["scale"] == 1


def test_fit_after_a_turn_stretches_the_side_asked_for(tmp_path: Path) -> None:
    f = made_wrong(tmp_path / "bench.glb", move=(1, 0, 0))
    normalize(f, "-x")  # a quarter turn on our node
    doc, bin_ = read_doc(f)
    scale_doc(doc, [2, 1, 1], hold=0)  # twice as wide, along the model's own x
    write_doc(f, doc, bin_)
    lo, hi = box(f)
    assert [h - lo_ for lo_, h in zip(lo, hi, strict=True)] == pytest.approx(
        [0.96, 0.505, 0.48], abs=1e-6
    )
    assert lo[1] == pytest.approx(0, abs=1e-9)
    assert (lo[0] + hi[0]) / 2 == pytest.approx(0, abs=1e-6)  # still about its middle


def test_add_normalize_keeps_the_model_as_it_was_one_version_back(project: Path, geumul) -> None:
    (project / "models").mkdir()
    made_wrong(project / "models/bar-stool.glb", factor=100, move=(0, -10, 0))
    code, out, err = geumul("--json", "add", "models/bar-stool.glb", "--normalize")
    assert code == 0, err
    assert [(a["v"], a["result"]) for a in json.loads(out)["assets"]] == [
        (1, "added"),
        (2, "version"),
    ]
    assert "looked made in centimeters for a stool: scale 0.01" in err
    assert err.count("records written to") <= 1
    code, out, _ = geumul("--json", "versions", "models/bar-stool.glb")
    assert "normalized: looked made in centimeters" in out
    # again: nothing to do, no third version
    code, out, err = geumul("--json", "add", "models/bar-stool.glb", "--normalize")
    assert code == 0 and "already normalized" in err
    assert [(a["v"], a["result"]) for a in json.loads(out)["assets"]] == [(2, "same")]


def test_less_than_half_a_millimeter_off_is_already_normalized(tmp_path: Path) -> None:
    from geumul.scene.normalize import normalize

    near = made_wrong(tmp_path / "chair.glb", move=(0.0002, 0, -0.0004))
    before = near.read_bytes()
    assert normalize(near) == []
    assert near.read_bytes() == before  # not written, so no version
    off = made_wrong(tmp_path / "chair2.glb", move=(0.0002, 0, -0.003))
    said = normalize(off)
    assert said == ["its origin moved to its bottom center (+0, +0, +3 mm)"]


def test_add_normalize_says_what_it_leaves(project: Path, geumul) -> None:
    (project / "models").mkdir()
    (project / "models/part.stl").write_bytes(b"solid x\nendsolid x\n")
    code, _, err = geumul("add", "models/part.stl", "--normalize")
    assert code == 0, err
    assert "run `geumul toolkit convert models/part.stl` first" in err


@pytest.mark.parametrize(
    ("argv", "says"),
    [
        (["add", "models/chair.glb", "--front", "-x"], "--front goes with --normalize"),
        (["add", "models/chair.glb", "--normalize", "--front", "up"], "isn't a side"),
    ],
)
def test_add_normalize_refuses(project: Path, geumul, argv: list[str], says: str) -> None:
    (project / "models").mkdir()
    shutil.copy(CHAIR, project / "models")
    code, _, err = geumul(*argv)
    assert code == 2
    assert says in err


def test_a_thing_that_hangs_gets_its_origin_at_its_top(tmp_path: Path) -> None:
    f = made_wrong(tmp_path / "ceiling-lamp.glb", move=(0.003, 0.4, 0))
    said = normalize(f)
    assert said == ["its origin moved to its top center (-3, -905, +0 mm)"]  # no "-0"
    lo, hi = box(f)
    assert hi[1] == pytest.approx(0, abs=1e-6) and lo[1] == pytest.approx(-0.505, abs=1e-6)
