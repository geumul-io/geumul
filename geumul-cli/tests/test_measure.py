# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""``geumul measure``: sizes, distances and which way, in the scene's units (#215, Phase 3)."""

from __future__ import annotations

import json
import shutil
from pathlib import Path
from typing import Any

import pytest

from conftest import LAST, Run
from geumul.scene.files import load_scene, resolve_scene
from geumul.scene.spatial import fronts, measured
from geumul.server import client

HALL = Path(__file__).parent / "fixtures" / "hall"


@pytest.fixture
def hall(tmp_path: Path) -> Path:
    p = tmp_path / "hall"
    shutil.copytree(HALL, p)
    (p / ".git").mkdir()
    return p


def _loaded(root: Path) -> Any:
    ref = resolve_scene(root, "hall", root)
    assert ref is not None
    return load_scene(root, ref)


#: What the render page finds for chair-F12 (turned to face the stage) and the stage, in meters,
#: with the float noise the page gives.
CHAIR = {"min": [3.4, 0.0, 0.025], "max": [3.85, 0.87, 0.475], "front": [0.0, 0.0, -1.0]}
STAGE = {"min": [-4.5, -1.2e-8, -10.5], "max": [4.5, 0.6000001, -6.5], "front": [0.0, 0.0, 1.0]}
NEAR = {
    "a": "chair-F12",
    "b": "stage",
    "distance": 6.5250000001,
    "onA": [3.4, 0.43, 0.025],
    "onB": [3.4, 0.43, -6.5],
}


def test_two_things_their_sizes_and_how_they_stand(hall: Path) -> None:
    loaded = _loaded(hall)
    found = {"things": {"chair-F12": CHAIR, "stage": STAGE}, "closest": NEAR}
    got = measured(hall, loaded.scene, loaded.files, ["chair-F12"], ["stage"], found)
    chair, stage = got["things"]
    assert got["units"] == "cm"
    assert chair == {
        "id": "chair-F12",
        "size": [45, 87, 45],
        "bottom": 0,
        "top": 87,
        "center": [362.5, 43.5, 25],
        "says": "chair-F12 is 45 × 87 × 45 cm, from 0 cm to 87 cm high",
    }
    # no float noise, in the data or the sentence
    assert (
        stage["bottom"] == 0
        and stage["says"] == "stage is 900 × 60 × 400 cm, from 0 cm to 60 cm high"
    )
    between = got["between"]
    assert (between["a"], between["b"], between["closest"]) == ("chair-F12", "stage", 652.5)
    assert between["at"] == [[340, 43, 2.5], [340, 43, -650]]
    # facing -z with y up, +x is to its right: the stage, at x 0, is to its left
    assert between["from"] == {"ahead": 875, "right": -362.5, "up": -13.5}
    assert between["says"] == (
        "chair-F12 and stage: 947.2 cm center to center; 652.5 cm apart at the closest; "
        "stage is 875 cm in front, 362.5 cm to the left, 13.5 cm lower (as chair-F12 faces)"
    )


def test_one_thing_is_only_its_size(hall: Path) -> None:
    loaded = _loaded(hall)
    got = measured(
        hall,
        loaded.scene,
        loaded.files,
        ["chair-F12"],
        [],
        {"things": {"chair-F12": CHAIR}, "closest": None},
    )
    assert [t["id"] for t in got["things"]] == ["chair-F12"] and got["between"] is None


def test_touching_and_a_thing_with_no_shape(hall: Path) -> None:
    loaded = _loaded(hall)
    lectern = {"min": [2.2, 0.6, -8.25], "max": [2.8, 1.75, -7.75], "front": [0, 0, 1]}
    touch = {
        "a": "lectern",
        "b": "stage",
        "distance": 0,
        "onA": [2.5, 0.6, -8],
        "onB": [2.5, 0.6, -8],
    }
    got = measured(hall, loaded.scene, loaded.files, ["lectern"], ["stage"], {"things": {"lectern": lectern, "stage": STAGE}, "closest": touch})  # fmt: skip
    assert "; they touch; " in got["between"]["says"] and got["between"]["closest"] == 0
    got = measured(
        hall, loaded.scene, loaded.files, ["lectern"], [], {"things": {}, "closest": None}
    )
    # its size is its own, read from the scene; where it stands needs its shape
    assert got["things"][0]["says"] == "lectern is 60 × 115 × 50 cm"
    assert "bottom" not in got["things"][0]


def test_a_models_front_is_its_meta(hall: Path) -> None:
    scene = _loaded(hall).scene
    scene["objects"]["lectern"]["meta"] = {"front": "-x"}
    scene["objects"]["chair-A01"]["meta"] = {"front": "sideways"}  # not a front: left out, +z
    assert fronts(scene, ["lectern", "chair-A01", "stage"]) == {"lectern": "-x"}


# ── the command ───────────────────────────────────────────────────────────────


@pytest.fixture
def server(monkeypatch: pytest.MonkeyPatch) -> list[Any]:
    """The geumul server, stood in for: what it was asked; set ``answer`` to change its reply."""
    asked: list[Any] = [{"status": 200, "body": {"scene": "hall", "file": "scenes/hall.scene.json", "units": "cm", "things": [], "between": None, "shapeless": [], "warnings": ["a warning"], "browser": "x", "cold": False, "ms": 3}}]  # fmt: skip

    class Chosen:
        port = 5999
        note = None
        started = False

    def call(port: int, path: str, body: dict[str, Any]) -> tuple[int, dict[str, Any]]:
        asked.append({"path": path, **body})
        return asked[0]["status"], asked[0]["body"]

    monkeypatch.setattr(client, "choose_server", lambda *a, **k: Chosen())
    monkeypatch.setattr(client, "call", call)
    return asked


def test_the_command_asks_the_server_and_gives_its_answer(
    hall: Path, monkeypatch: pytest.MonkeyPatch, geumul: Run, server: list[Any]
) -> None:
    monkeypatch.chdir(hall)
    code, out, _ = geumul("measure", "hall", "chair-F12", "stage")
    assert code == 0
    assert server[1] == {"path": "/api/measure", "root": str(hall), "target": "hall", "cwd": str(hall), "a": "chair-F12", "b": "stage"}  # fmt: skip
    got = json.loads(out)
    assert "browser" not in got and got["units"] == "cm"
    assert (LAST["command"], LAST["warnings"]) == ("measure", ["a warning"])
    geumul("measure", "hall", "lectern")
    assert "b" not in server[2]


def test_what_the_server_refuses_is_the_error(
    hall: Path, monkeypatch: pytest.MonkeyPatch, geumul: Run, server: list[Any]
) -> None:
    monkeypatch.chdir(hall)
    server[0] = {"status": 422, "body": {"error": 'nothing matches "organ" in hall'}}
    code, _, err = geumul("measure", "hall", "organ")
    assert code == 2 and err == '[geumul] error: nothing matches "organ" in hall\n'
    server[0] = {"status": 404, "body": {}}
    code, _, err = geumul("measure", "hall", "stage")
    assert code == 3 and "is older than `geumul measure`" in err
    code, _, err = geumul("measure", "nowhere", "stage")
    assert code == 2 and 'no scene "nowhere"' in err
