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
