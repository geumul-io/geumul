# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""`geumul fit`: things in a scene given a size, measured on their own box."""

from __future__ import annotations

import json
import shutil
from pathlib import Path

import pytest

from geumul.scene.fit import new_scale, parse_size, side_length, tidy

REPO = Path(__file__).resolve().parents[2]


def test_a_size_is_width_height_depth_with_the_last_unit_for_all() -> None:
    assert parse_size("50x90x40cm", "m") == pytest.approx([0.5, 0.9, 0.4])
    assert parse_size("50cm × 0.9m × 400mm", "ft") == pytest.approx([0.5, 0.9, 0.4])  # each its own
    assert parse_size("50 × 90 × 0.4m", "cm") == pytest.approx(
        [50, 90, 0.4]
    )  # the last's for the rest
    assert parse_size("50x90x40", "cm") == pytest.approx([0.5, 0.9, 0.4])  # the scene's units
    assert "isn't a size" in parse_size("50x90", "m")  # type: ignore[operator]
    assert "isn't a unit" in parse_size("1x1x1yd", "m")  # type: ignore[operator]
    assert side_length("90cm", "m") == pytest.approx(0.9)
    assert side_length("90", "cm") == pytest.approx(0.9)
    assert isinstance(side_length("tall", "m"), str)


def test_one_side_keeps_proportions_and_several_fit_inside() -> None:
    size, scale = [0.5, 1.0, 0.25], [1.0, 1.0, 1.0]
    assert new_scale(size, scale, {1: 0.5}, False) == pytest.approx([0.5, 0.5, 0.5])
    # fits inside 1 x 1 x 1: the height is the side that limits it
    assert new_scale(size, scale, {0: 1, 1: 1, 2: 1}, False) == pytest.approx([1, 1, 1])
    assert new_scale(size, [2, 2, 2], {0: 0.5}, False) == pytest.approx([2, 2, 2])
    # stretched: each side on its own, the rest as it was
    assert new_scale(size, scale, {0: 1.0}, True) == pytest.approx([2, 1, 1])
    assert "flat" in new_scale([1, 0, 1], scale, {1: 1}, False)  # type: ignore[operator]
    assert "more than 0" in new_scale(size, scale, {1: 0}, False)  # type: ignore[operator]


def test_a_scale_is_written_as_the_scene_wrote_it() -> None:
    assert tidy([1.7821782178, 1.7821782178, 1.7821782178], None) == 1.78218
    assert tidy([2.0, 2.0, 2.0], 1) == 2
    assert tidy([2.0, 2.0, 2.0], [1, 2, 1]) == [2, 2, 2]  # it wrote three, and they differed
    assert tidy([1.25, 5 / 9, 2.0], 1) == [1.25, 0.555556, 2]


@pytest.fixture
def hall(project: Path) -> Path:
    (project / "models").mkdir()
    shutil.copy(
        REPO / "parity/project/models/chair.glb", project / "models"
    )  # 0.48 x 0.505 x 0.48 m
    (project / "scenes").mkdir()
    scene = {
        "geumul": 1,
        "units": "cm",
        "objects": {
            "chair-A1": {"source": "models/chair.glb", "at": [0, 0, 0]},
            "chair-A2": {
                "source": "models/chair.glb",
                "at": [80, 0, 0],
                "rotate": [0, 45, 0],
                "scale": 2,
            },
            "lectern": {"build": {"primitive": "box", "size": [60, 310, 40]}, "at": [0, 0, -300]},
            "stage": {"build": {"primitive": "plane", "size": [800, 400]}},
        },
    }
    (project / "scenes/hall.scene.json").write_text(json.dumps(scene))
    return project


def sizes(geumul, scene: str = "hall") -> dict[str, list[float]]:
    code, out, err = geumul("--json", "inspect", scene)
    assert code == 0, err
    return {o["name"]: o["size"] for o in json.loads(out)["objects"]}


def test_fit_gives_each_object_the_height_keeping_its_proportions(hall: Path, geumul) -> None:
    code, out, err = geumul("--json", "fit", "hall", "chair-*", "--height", "90cm")
    assert code == 0, err
    got = json.loads(out)
    assert [f["name"] for f in got["fitted"]] == ["chair-A1", "chair-A2"]
    assert all(f["after"][1] == pytest.approx(0.9, abs=1e-5) for f in got["fitted"])
    # chair-A2 is turned 45° and twice the size: it's measured on its own box, so both end the same
    assert (
        got["fitted"][0]["scale"]
        == got["fitted"][1]["scale"]
        == pytest.approx(0.9 / 0.505, rel=1e-5)
    )
    s = sizes(geumul)
    assert s["chair-A1"] == pytest.approx([0.48 * 0.9 / 0.505, 0.9, 0.48 * 0.9 / 0.505], rel=1e-4)
    assert s["chair-A2"][1] == pytest.approx(0.9, rel=1e-4)


def test_fit_says_what_it_changed_as_one_version(hall: Path, geumul) -> None:
    code, out, err = geumul(
        "fit", "hall", "lectern", "--height", "1.2m", "--note", "lectern to size"
    )
    assert code == 0, err
    got = json.loads(out)
    assert got["path"].endswith("hall.scene.usda")
    # lectern: 60 × 310 × 40 → 23.2 × 120 × 15.5 cm (scale 0.387097)
    (lectern,) = got["fitted"]
    assert (lectern["name"], lectern["scale"], lectern["changed"]) == ("lectern", 0.387097, True)
    assert lectern["before"] == pytest.approx([0.6, 3.1, 0.4])
    assert lectern["after"] == pytest.approx([0.232, 1.2, 0.155], abs=5e-4)
    code, out, _ = geumul("--json", "changes", "hall")
    changes = json.loads(out)["changes"]
    assert [(c["path"], c["v"]) for c in changes] == [("objects.lectern.scale", 2)]
    assert sizes(geumul)["lectern"][1] == pytest.approx(1.2, rel=1e-5)


def test_fit_stretches_only_when_asked(hall: Path, geumul) -> None:
    code, _, err = geumul("fit", "hall", "lectern", "--size", "60x120x40cm", "--stretch")
    assert code == 0, err
    assert sizes(geumul)["lectern"] == pytest.approx([0.6, 1.2, 0.4], rel=1e-5)
    # --size without --stretch: as big as fits inside, proportions as they are now
    code, _, err = geumul("fit", "hall", "lectern", "--size", "30x30x30cm")
    assert code == 0, err
    assert sizes(geumul)["lectern"] == pytest.approx([0.15, 0.3, 0.1], rel=1e-5)


def test_a_dry_run_changes_nothing(hall: Path, geumul) -> None:
    before = (hall / "scenes/hall.scene.json").read_text()
    code, out, err = geumul("fit", "hall", "chair-A1", "--width", "60cm", "--dry-run")
    assert code == 0, err
    got = json.loads(out)
    # chair-A1: 48 × 50.5 × 48 → 60 × 63.1 × 60 cm (scale 1.25), which it would change
    (chair,) = got["fitted"]
    assert (chair["name"], chair["scale"], chair["changed"]) == ("chair-A1", 1.25, True)
    assert chair["before"] == pytest.approx([0.48, 0.505, 0.48])
    assert chair["after"] == pytest.approx([0.6, 0.631, 0.6], abs=5e-4)
    assert (got["dryRun"], got["units"]) == (True, "m")
    assert (hall / "scenes/hall.scene.json").read_text() == before
    assert not (hall / "scenes/hall.scene.usda").exists()


def test_fit_already_that_size_writes_nothing(hall: Path, geumul) -> None:
    before = (hall / "scenes/hall.scene.json").read_text()
    code, out, err = geumul("fit", "hall", "lectern", "--height", "310cm")
    assert code == 0, err
    got = json.loads(out)
    # already that size: nothing to change
    assert got["dryRun"] is False
    assert [(f["name"], f["changed"]) for f in got["fitted"]] == [("lectern", False)]
    assert (hall / "scenes/hall.scene.json").read_text() == before


def test_fit_says_when_a_model_does_not_read(hall: Path, geumul) -> None:
    (hall / "models/broken.glb").write_bytes(b"not a glb")
    scene = json.loads((hall / "scenes/hall.scene.json").read_text())
    scene["objects"]["crate"] = {"source": "models/broken.glb"}
    (hall / "scenes/hall.scene.json").write_text(json.dumps(scene))
    code, _, err = geumul("fit", "hall", "crate", "--height", "1m")
    assert code == 2
    assert "objects.crate: can't measure it: models/broken.glb didn't read" in err


@pytest.mark.parametrize(
    ("argv", "says"),
    [
        (["fit", "hall"], "fit needs a scene and its objects"),
        (["fit", "hall", "chair-A1"], "fit needs a size"),
        (["fit", "hall", "chair-A1", "--height", "1m", "--size", "1x1x1m"], "not both"),
        (
            ["fit", "hall", "sofa-*", "--height", "1m"],
            'no object in scenes/hall.scene.json is "sofa-*"',
        ),
        (["fit", "hall", "stage", "--height", "1m"], "objects.stage: it's flat in its height"),
        (["fit", "hall", "chair-A1", "--height", "tall"], "--height"),
        (["fit", "hall", "chair-A1", "--size", "1x1"], "--size"),
    ],
)
def test_fit_refuses_what_it_can_not_do(hall: Path, geumul, argv: list[str], says: str) -> None:
    code, _, err = geumul(*argv)
    assert code == 2
    assert says in err
