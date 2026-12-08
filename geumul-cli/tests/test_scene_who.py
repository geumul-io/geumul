# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""Who a scene's change log says made a change: a person by name (user.name, as
asset writes are), ``agent`` or ``agent:<handle>``. Logs from before say
``julia`` for the person, and still read as Julia."""

from __future__ import annotations

import json
import shutil
from pathlib import Path

import pytest

from geumul.scene.changes import is_agent, who_name
from geumul.scene.edit import Edit
from geumul.scene.files import append_log, find_scenes, read_log, write_scene

REPO = Path(__file__).resolve().parents[2]


@pytest.fixture
def lineup(project: Path) -> Path:
    shutil.copytree(REPO / "parity/project/models", project / "models")
    (project / "scenes").mkdir()
    shutil.copy(REPO / "parity/project/scenes/lineup.scene.json", project / "scenes")
    return project


def _set(root: Path, who: str, value: list[float]) -> list[str]:
    (ref,) = find_scenes(root)
    return write_scene(root, ref, [Edit(["objects", "ball", "at"], value)], who).warnings


def test_who_reads_a_person_by_name_and_old_logs_as_before() -> None:
    assert [who_name(w) for w in ("ana", "julia", "agent", "agent:lead")] == [
        "ana",
        "Julia",
        "agent",
        "lead",
    ]
    assert [is_agent(w) for w in ("ana", "julia", "agent", "agent:lead")] == [
        False,
        False,
        True,
        True,
    ]


def test_an_agent_overwriting_a_person_s_change_says_whose(lineup: Path) -> None:
    assert _set(lineup, "ana", [1, 0, 0]) == []
    (ref,) = find_scenes(lineup)
    assert read_log(lineup, ref)[-1]["who"] == "ana"
    (warning,) = _set(lineup, "agent:coder", [2, 0, 0])
    assert warning.startswith("overwrote ana's objects.ball.at")
    # an agent after an agent: nobody's change to warn about
    assert _set(lineup, "agent:design", [3, 0, 0]) == []


def test_a_change_from_before_by_julia_still_reads_as_hers(lineup: Path) -> None:
    _set(lineup, "agent", [1, 0, 0])
    (ref,) = find_scenes(lineup)
    last = read_log(lineup, ref)[-1]
    append_log(lineup, ref, [{**last, "who": "julia", "from": last["to"], "to": [5, 0, 0]}])
    (warning,) = _set(lineup, "agent:coder", [6, 0, 0])
    assert warning.startswith("overwrote Julia's objects.ball.at")


def test_a_move_s_scene_changes_are_the_person_s(lineup: Path, geumul) -> None:
    assert geumul("config", "set", "user.name", "ana")[0] == 0
    assert geumul("add", "models")[0] == 0
    code, out, err = geumul("--json", "mv", "models/ball.glb", "props/")
    assert code == 0, err
    assert json.loads(out)["scenes"]
    (ref,) = find_scenes(lineup)
    assert read_log(lineup, ref)[-1]["who"] == "ana"
