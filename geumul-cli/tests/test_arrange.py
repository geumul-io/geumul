# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""``geumul face`` and ``geumul snap``: turning objects toward something, and
setting them down on what's under them."""

from __future__ import annotations

import json
import shutil
from pathlib import Path
from typing import Any

import pytest

pytest.importorskip("pxr")

from geumul.scene import usd  # noqa: E402

CHAIR = Path(__file__).resolve().parents[2] / "parity" / "project" / "models" / "chair.glb"

ROOM = {
    "geumul": 1,
    "units": "cm",
    "objects": {
        "table": {"build": {"primitive": "box", "size": [120, 75, 80]}, "at": [0, 37.5, 0]},
        "vase": {"build": {"primitive": "cylinder", "radius": 6, "height": 30}, "at": [10, 100, 5]},
        "chair-1": {"source": "models/chair.glb", "at": [-100, 12, 0]},
        "chair-2": {"source": "models/chair.glb", "at": [100, -5, 0], "rotate": [0, 45, 0]},
        "stage": {"build": {"primitive": "box", "size": [400, 40, 200]}, "at": [0, 20, -400]},
    },
    "lights": {"key": {"type": "directional"}},
}


@pytest.fixture
def room(project: Path) -> Path:
    (project / "models").mkdir()
    shutil.copy(CHAIR, project / "models" / "chair.glb")
    file = project / "scenes" / "room.scene.json"
    file.parent.mkdir()
    file.write_text(json.dumps(ROOM))
    return project


def objects(project: Path) -> dict[str, Any]:
    return usd.read(project / "scenes" / f"room{usd.SUFFIX}")["objects"]


def test_face_turns_each_toward_the_stage_on_its_own(room: Path, geumul) -> None:
    code, out, err = geumul("face", "room", "chair-*", "--toward", "stage")
    assert code == 0, err
    got = json.loads(out)
    assert (got["facing"], got["of"]) == ("stage", 2)
    assert got["objects"] == [
        {"name": "chair-1", "from": 0, "to": 165.964},
        {"name": "chair-2", "from": 45, "to": -165.964},
    ]
    assert objects(room)["chair-2"]["rotate"] == [0, -165.964, 0]
    code, out, err = geumul("face", "room", "chair-*", "--toward", "stage")
    got = json.loads(out)
    assert (got["objects"], got["changes"]) == ([], [])  # none turned: no change


def test_face_takes_a_point_with_units(room: Path, geumul) -> None:
    code, out, _ = geumul("--json", "face", "room", "vase", "--toward", "10,0,-3m")
    got = json.loads(out)
    assert (code, got["facing"], got["objects"]) == (0, "(10, 0, -3m)", [{"name": "vase", "from": 0, "to": 180}])  # fmt: skip


def test_snap_sets_each_on_what_is_under_it_or_the_floor(room: Path, geumul) -> None:
    code, out, err = geumul("snap", "room", "vase", "chair-*")
    assert code == 0, err
    assert json.loads(out)["of"] == 3
    # vase down 10 cm on the table; chair-1 down 12 cm, chair-2 up 5 cm, on the floor
    assert [(m["name"], m["onto"], m["over"], m["to"][1] - m["from"][1]) for m in json.loads(out)["objects"]] == [
        ("vase", "table", True, -10),
        ("chair-1", "floor", True, -12),
        ("chair-2", "floor", True, 5),
    ]  # fmt: skip
    o = objects(room)
    assert o["vase"]["at"] == [10, 90, 5]  # the table's top is 75; the vase is 30 tall
    assert o["chair-1"]["at"][1] == 0 and o["chair-2"]["at"][1] == 0


def test_snap_onto_an_object_and_to_a_grid(room: Path, geumul) -> None:
    code, out, _ = geumul("snap", "room", "vase", "--onto", "stage", "--grid", "20cm")
    assert code == 0
    # vase: down 45 cm, on stage, at its height: it is not over it
    assert json.loads(out)["objects"] == [
        {"name": "vase", "onto": "stage", "over": False, "from": [10, 100, 5], "to": [20, 55, 0]}
    ]
    assert objects(room)["vase"]["at"] == [20, 55, 0]  # 10 cm is half way: up, as 30 is


def test_snap_and_face_say_what_they_cannot_use(room: Path, geumul) -> None:
    assert geumul("snap", "room", "sofa")[2].strip().endswith('no object named "sofa"')
    assert geumul("snap", "room", "lamp-*")[2].strip().endswith('no object matches "lamp-*"')
    assert "--onto takes floor or an object" in geumul("snap", "room", "vase", "--onto", "roof")[2]
    assert "--grid takes a length more than 0" in geumul("snap", "room", "vase", "--grid", "-1")[2]
    code, _, err = geumul("face", "room", "vase", "--toward", "1,,2")
    assert code == 2 and "--toward takes an object's name, or a point" in err


TABLES = {
    "geumul": 1,
    "units": "cm",
    "objects": {
        "stage": {"build": {"primitive": "box", "size": [400, 40, 200]}, "at": [0, 20, -400]},
        "table-1": {"build": {"primitive": "box", "size": [100, 75, 60]}, "at": [-300, 37.5, 10]},
        "table-2": {"build": {"primitive": "box", "size": [100, 75, 80]}, "at": [-80, 37.5, -20]},
        "table-3": {"build": {"primitive": "box", "size": [200, 75, 60]}, "at": [150, 37.5, 0]},
        "table-4": {"build": {"primitive": "box", "size": [100, 75, 60]}, "at": [400, 37.5, 30]},
    },
}


@pytest.fixture
def tables(project: Path) -> Path:
    file = project / "scenes" / "room.scene.json"
    file.parent.mkdir()
    file.write_text(json.dumps(TABLES))
    return project


def test_align_lines_up_their_backs_on_the_furthest_back(tables: Path, geumul) -> None:
    code, out, err = geumul("align", "room", "table-*", "--z", "back")
    assert code == 0, err
    # table-2's back is at -60 cm, the furthest back; each other moves back to it
    got = json.loads(out)
    assert (got["sides"], got["to"], got["of"]) == ({"z": "back"}, None, 4)
    moved = {m["name"]: m["to"][2] - m["from"][2] for m in got["objects"]}
    assert moved == {"table-1": -40, "table-3": -30, "table-4": -60}
    o = objects(tables)
    assert [o[f"table-{i}"]["at"][2] for i in range(1, 5)] == [-30, -20, -30, -30]
    code, out, err = geumul("align", "room", "table-*", "--z", "back")
    got = json.loads(out)
    assert (got["objects"], got["changes"]) == ([], [])


def test_align_on_another_object_and_on_two_axes(tables: Path, geumul) -> None:
    code, out, err = geumul("--json", "align", "room", "table-2", "--x", "middle", "--z", "front", "--to", "stage")  # fmt: skip
    assert code == 0, err
    got = json.loads(out)
    assert (got["sides"], got["to"], got["of"]) == ({"x": "middle", "z": "front"}, "stage", 1)
    # the stage's middle in x is 0 and its front is -300; table-2 is 80 deep
    assert got["objects"] == [{"name": "table-2", "from": [-80, 37.5, -20], "to": [0, 37.5, -340]}]  # fmt: skip


def test_distribute_evens_the_space_between_the_first_and_last(tables: Path, geumul) -> None:
    code, out, err = geumul("distribute", "room", "table-*", "--along", "x")
    assert code == 0, err
    # from table-1's left (-350) to table-4's right (450) is 800; the tables fill 500: 100 between each
    got = json.loads(out)
    assert (got["along"], got["gap"], got["of"]) == ("x", 100, 4)
    assert [(m["name"], m["to"][0] - m["from"][0]) for m in got["objects"]] == [("table-2", -20)]
    o = objects(tables)
    assert [o[f"table-{i}"]["at"][0] for i in range(1, 5)] == [-300, -100, 150, 400]
    assert o["table-2"]["at"][2] == -20  # only along x


def test_distribute_at_a_gap_from_the_first(tables: Path, geumul) -> None:
    code, out, err = geumul("--json", "distribute", "room", "table-3", "table-1", "--along", "x", "--gap", "1m")  # fmt: skip
    assert code == 0, err
    got = json.loads(out)
    assert (got["gap"], got["objects"]) == (100, [{"name": "table-3", "from": [150, 37.5, 0], "to": [-50, 37.5, 0]}])  # fmt: skip


def test_what_align_and_distribute_refuse(tables: Path, geumul) -> None:
    assert geumul("align", "room", "table-*")[0] == 2
    code, _, err = geumul("align", "room", "table-*", "--x", "front")
    assert code == 2 and "--x takes left, middle, right; not front" in err
    assert geumul("align", "room", "table-*", "--x", "left", "--to", "nothing")[0] == 2
    code, _, err = geumul("distribute", "room", "table-1", "table-2", "--along", "x")
    assert code == 2 and "needs three (the first and last stay put) or more" in err
    code, _, err = geumul("distribute", "room", "table-*", "--along", "x", "--gap", "-1m")
    assert code == 2 and "--gap takes a length of 0 or more" in err
    assert geumul("distribute", "room", "table-*", "--along", "w")[0] == 2
