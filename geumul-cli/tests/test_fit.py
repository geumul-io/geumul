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
    # in the scene's units, with what was measured
    assert all(f["after"][1] == pytest.approx(90, abs=1e-3) for f in got["fitted"])
    assert {(f["units"], f["measured"]) for f in got["fitted"]} == {("cm", "height")}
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
    assert lectern["before"] == pytest.approx([60, 310, 40])
    assert lectern["after"] == pytest.approx([23.2, 120, 15.5], abs=0.05)
    code, out, _ = geumul("--json", "changes", "hall")
    changes = json.loads(out)["changes"]
    # its base stays where it was (155 cm below its middle), so it moves up by what it lost below
    assert sorted((c["path"], c["v"]) for c in changes) == [
        ("objects.lectern.at", 2),
        ("objects.lectern.scale", 2),
    ]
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
    assert chair["before"] == pytest.approx([48, 50.5, 48])
    assert chair["after"] == pytest.approx([60, 63.1, 60], abs=0.05)
    assert (chair["measured"], chair["units"]) == ("width", "cm")
    assert (got["dryRun"], got["units"]) == (True, "cm")  # the scene's units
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


# ── a model file ─────────────────────────────────────────────────────────────

from geumul.scene.gltf import read_gltf  # noqa: E402
from geumul.scene.gltf_scale import scale_doc  # noqa: E402
from geumul.scene.inspect import size_of  # noqa: E402


def test_a_model_is_scaled_under_a_node_of_its_own_and_again_on_that_node() -> None:
    doc = {
        "scenes": [{"nodes": [0, 1]}],
        "nodes": [{"name": "a"}, {"name": "b", "scale": [2, 2, 2]}],
    }
    scale_doc(doc, [0.5, 0.5, 0.5])
    assert doc["scenes"][0]["nodes"] == [2]
    assert doc["nodes"][2] == {
        "name": "fit",
        "scale": [0.5, 0.5, 0.5],
        "children": [0, 1],
        "extras": {"geumul": {"fit": True}},
    }
    assert doc["nodes"][1]["scale"] == [2, 2, 2]  # the model's own nodes are as they were
    scale_doc(doc, [2, 4, 2])
    assert len(doc["nodes"]) == 3 and doc["nodes"][2]["scale"] == [1, 2, 1]


@pytest.fixture
def models(project: Path) -> Path:
    (project / "models").mkdir()
    for m in ("chair.glb", "robot-arm.glb"):
        shutil.copy(REPO / "parity/project/models" / m, project / "models")
    return project


def test_fit_scales_a_model_in_its_file(models: Path, geumul) -> None:
    glb = models / "models/chair.glb"
    bin_before = glb.read_bytes()[-1000:]
    code, out, err = geumul("fit", "models/chair.glb", "--height", "90cm")
    assert code == 0, err
    got = json.loads(out)
    assert got["path"] == str(glb)
    (f,) = got["fitted"]
    assert f["path"] == "models/chair.glb" and f["changed"]
    assert (f["measured"], f["units"]) == ("height", "m")  # a model file: meters
    assert f["before"] == pytest.approx([0.48, 0.505, 0.48], abs=1e-4)
    assert f["after"] == pytest.approx([0.855, 0.9, 0.855], abs=1e-3)
    assert f["scale"] == pytest.approx(1.78218, abs=1e-5)
    assert size_of(read_gltf(glb)) == pytest.approx(
        [0.48 * 0.9 / 0.505, 0.9, 0.48 * 0.9 / 0.505], rel=1e-6
    )
    assert glb.read_bytes()[-1000:] == bin_before  # the meshes' data is as it was
    # fitted again to the same size: nothing to do, nothing written
    written = glb.read_bytes()
    code, out, err = geumul("fit", "models/chair.glb", "--height", "0.9")  # a bare number is meters
    assert code == 0 and [f["changed"] for f in json.loads(out)["fitted"]] == [False]
    assert glb.read_bytes() == written


def test_fitting_an_asset_makes_a_new_version(models: Path, geumul) -> None:
    assert geumul("add", "models/robot-arm.glb")[0] == 0
    code, out, err = geumul(
        "--json", "fit", "models/robot-arm.glb", "--size", "1x2x1m", "--stretch"
    )
    assert code == 0, err
    got = json.loads(out)
    assert got["asset"]["v"] == 2 and got["fitted"][0]["after"] == pytest.approx([1, 2, 1])
    info = read_gltf(models / "models/robot-arm.glb")
    assert size_of(info) == pytest.approx([1, 2, 1], rel=1e-6)
    assert len(info["clips"]) == 3  # its clips are still there
    code, out, _ = geumul("--json", "versions", "models/robot-arm.glb")
    assert "fit: models/robot-arm.glb" in json.dumps(json.loads(out))


def test_a_dry_run_leaves_the_model_file_as_it_was(models: Path, geumul) -> None:
    before = (models / "models/chair.glb").read_bytes()
    code, out, err = geumul("fit", "models/chair.glb", "--width", "96cm", "--dry-run")
    assert code == 0, err
    (f,) = json.loads(out)["fitted"]
    assert f["after"] == pytest.approx([0.96, 1.01, 0.96], abs=1e-4) and f[
        "scale"
    ] == pytest.approx(2)
    assert (models / "models/chair.glb").read_bytes() == before


@pytest.mark.parametrize(
    ("argv", "says"),
    [
        (
            ["fit", "models/chair.stl", "--height", "1m"],
            "run `geumul toolkit convert models/chair.stl` first",
        ),
        (["fit", "models/gone.glb", "--height", "1m"], "no file models/gone.glb"),
        (["fit", "models/chair.glb", "seat", "--height", "1m"], "seat isn't needed"),
        (["fit", "models/chair.glb"], "fit needs a size"),
    ],
)
def test_fit_refuses_a_model_it_can_not_fit(
    models: Path, geumul, argv: list[str], says: str
) -> None:
    code, _, err = geumul(*argv)
    assert code == 2
    assert says in err


# ── --like: the usual size of a kind of thing ────────────────────────────────

from geumul.scene.fit import like_factor, unlike  # noqa: E402
from geumul.scene.sizes import judge  # noqa: E402


def test_like_brings_a_thing_into_its_usual_range_and_leaves_one_already_there() -> None:
    made_in_cm = [50, 90, 45]  # a chair modeled in centimeters, read as meters
    f = like_factor(made_in_cm, "chair", stretch=False)
    assert isinstance(f, list) and len(set(f)) == 1
    assert judge("chair", [s * f[0] for s in made_in_cm]).ok  # type: ignore[union-attr]
    assert like_factor([0.5, 0.9, 0.45], "chair", stretch=False) == [1, 1, 1]
    assert like_factor([0.5, 0.9, 0.45], "Chairs", stretch=False) == [1, 1, 1]  # its words
    # stretched: only the side out of range moves, to the middle of its range
    tall = like_factor([0.5, 2.0, 0.45], "chair", stretch=True)
    assert tall == pytest.approx([1, (0.75 * 1.1) ** 0.5 / 2, 1])


def test_like_says_what_it_does_not_know() -> None:
    said = like_factor([1, 1, 1], "spaceship", stretch=False)
    assert isinstance(said, str) and '"spaceship" isn\'t in the size table' in said
    assert "chair" in said
    assert "flat" in like_factor([1, 0, 1], "rug", stretch=False)  # type: ignore[operator]


def test_fit_like_makes_scene_objects_the_usual_size(hall: Path, geumul) -> None:
    # chair-A1 is 50.5 cm tall, short for a chair; chair-A2 at scale 2 is 96 cm wide, too wide
    code, out, err = geumul("--json", "fit", "hall", "chair-*", "--like", "chair")
    assert code == 0, err
    got = json.loads(out)["fitted"]
    assert all(f["changed"] for f in got)
    assert all(judge("chair", [v / 100 for v in f["after"]]).ok for f in got)  # type: ignore[union-attr]
    # again: nothing to change, nothing written
    code, out, err = geumul("fit", "hall", "chair-*", "--like", "chair")
    assert code == 0 and not any(f["changed"] for f in json.loads(out)["fitted"])


def test_like_says_what_no_one_scale_can_fix() -> None:
    desk = [1.6, 1.12, 0.8]  # a desk, fitted like a lectern: too wide for its height
    f = like_factor(desk, "lectern", stretch=False)
    assert isinstance(f, list)
    off = unlike([s * f[0] for s in desk], "lectern")
    assert off == "it'd be 0.75 m tall; a lectern is usually 0.95–1.35 m"
    assert unlike([0.6, 1.1, 0.5], "lectern") is None
    assert unlike([0.5, 0.7, 0.45], "chair") is None  # as test judges it: a little short is fine
    assert unlike([1, 1, 1], "spaceship") is None


def test_fit_like_warns_when_no_one_scale_makes_it_the_usual_size(hall: Path, geumul) -> None:
    # a chair is far too deep for a wall of any height
    code, _, err = geumul("fit", "hall", "chair-A1", "--like", "wall", "--dry-run")
    assert code == 0, err
    assert "chair-A1: no one scale makes it a usual wall: it'd be " in err
    assert "--stretch fits each side on its own" in err
    code, _, err = geumul("fit", "hall", "chair-A1", "--like", "chair", "--dry-run")
    assert code == 0 and "no one scale" not in err
    code, out, err = geumul("fit", "hall", "chair-A1", "--like", "wall", "--stretch", "--dry-run")
    assert code == 0 and "no one scale" not in err


def test_fit_like_makes_a_model_file_the_usual_size(models: Path, geumul) -> None:
    code, out, err = geumul("--json", "fit", "models/chair.glb", "--like", "chair")
    assert code == 0, err
    assert judge("chair", size_of(read_gltf(models / "models/chair.glb"))).ok  # type: ignore[union-attr]


@pytest.mark.parametrize(
    ("argv", "says"),
    [
        (
            ["fit", "hall", "chair-A1", "--like", "chair", "--height", "1m"],
            "give one of: a size, --like, --seat or --tabletop",
        ),
        (
            ["fit", "hall", "chair-A1", "--like", "spaceship"],
            '"spaceship" isn\'t in the size table',
        ),
    ],
)
def test_fit_like_refuses(hall: Path, geumul, argv: list[str], says: str) -> None:
    code, _, err = geumul(*argv)
    assert code == 2
    assert says in err


# ── where it stands ──────────────────────────────────────────────────────────


def placed(geumul, scene: str = "hall") -> dict[str, dict]:
    code, out, err = geumul("--json", "inspect", scene)
    assert code == 0, err
    return {o["name"]: o for o in json.loads(out)["objects"]}


def test_a_fitted_thing_stays_standing_where_it_stood(hall: Path, geumul) -> None:
    scene = json.loads((hall / "scenes/hall.scene.json").read_text())
    scene["objects"]["crate"] = {
        "build": {"primitive": "box", "size": [50, 50, 50]},
        "at": [0, 25, 0],
    }
    scene["objects"]["pendant-1"] = {
        "build": {"primitive": "cylinder", "radius": 20, "height": 60},
        "at": [0, 270, 0],  # hangs from a ceiling at 300
    }
    (hall / "scenes/hall.scene.json").write_text(json.dumps(scene))
    before = placed(geumul)
    code, out, err = geumul(
        "--json", "fit", "hall", "crate", "pendant-1", "chair-*", "--height", "40cm"
    )
    assert code == 0, err
    after = placed(geumul)

    # primitives are built around their middle
    def bottom(o: dict) -> float:
        return o["at"][1] - o["size"][1] / 2

    def top(o: dict) -> float:
        return o["at"][1] + o["size"][1] / 2

    # the crate, a box with its origin in its middle, is still on the floor
    assert bottom(after["crate"]) == pytest.approx(0, abs=1e-6)
    assert after["crate"]["size"][1] == pytest.approx(0.4, rel=1e-5)
    # a pendant lamp hangs, so its top stays at the ceiling
    assert top(after["pendant-1"]) == pytest.approx(top(before["pendant-1"]), abs=1e-6)
    assert top(after["pendant-1"]) == pytest.approx(3.0, abs=1e-6)
    # the chairs' origin is at their feet, turned or not: they don't move
    fitted = {f["name"]: f for f in json.loads(out)["fitted"]}
    assert "at" not in fitted["chair-A1"] and "at" not in fitted["chair-A2"]
    assert fitted["crate"]["at"] == [0, 20, 0]


def test_a_model_fitted_in_its_file_keeps_its_bottom_where_it_was(models: Path, geumul) -> None:
    # a model built around its middle: its bottom 0.5 below its origin
    doc = {"scenes": [{"nodes": [0]}], "nodes": [{"name": "crate"}]}
    scale_doc(doc, [0.5, 0.5, 0.5], hold=-0.5)
    fit = doc["nodes"][1]
    assert fit["translation"] == [0, -0.25, 0]  # -0.25 + 0.5 × -0.5 = -0.5
    scale_doc(doc, [2, 2, 2], hold=-0.5)  # and back: no move left over
    assert "translation" not in fit and "scale" not in fit  # back as it was
    # a model standing on its origin doesn't move
    glb = models / "models/chair.glb"
    floor = read_gltf(glb)["min"][1]
    assert geumul("fit", "models/chair.glb", "--height", "90cm")[0] == 0
    assert read_gltf(glb)["min"][1] == pytest.approx(floor, abs=1e-9)


def test_fit_like_notes_a_big_change(hall: Path, geumul) -> None:
    # the lectern at scale 2 is 620 cm tall: as a chair it's scaled by 0.29, and may not be one
    assert geumul("set", "hall", "objects.lectern.scale=2")[0] == 0
    code, out, err = geumul("fit", "hall", "lectern", "--like", "chair")
    assert code == 0, err
    assert json.loads(out)["fitted"][0]["scale"] == pytest.approx(0.5806, rel=1e-4)  # 2 × 0.29
    assert "objects.lectern: scaled by 0.29 to a usual chair" in err
    assert "if it really is this size, it may be another kind of thing" in err
    # a units slip isn't noted: that's what --like is for
    code, _, err = geumul("fit", "hall", "chair-A1", "--like", "chair")
    assert code == 0 and "another kind" not in err
