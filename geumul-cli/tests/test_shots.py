# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""A scene's shots, checked and played, held to the same cases as the page's
(schema/shots.json; web/src/scene/shots.test.ts)."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import pytest

from geumul.scene.paths import get_at, parse_path
from geumul.scene.shots import scene_at_time, value_at
from geumul.scene.validate import check_scene

CASES = json.loads(
    (Path(__file__).parents[2] / "schema" / "shots.json").read_text(encoding="utf-8")
)


@pytest.mark.parametrize("case", CASES["checks"], ids=lambda c: c["name"])
def test_checks_each_case(case: dict[str, Any]) -> None:
    assert check_scene({**CASES["base"], **case["scene"]}).problems == case["problems"]


def _close(got: Any, want: Any) -> bool:
    if isinstance(want, list):
        return isinstance(got, list) and len(got) == len(want) and all(map(_close, got, want))
    if isinstance(want, float | int) and not isinstance(want, bool):
        return isinstance(got, float | int) and abs(got - want) < 1e-9
    return got == want


@pytest.mark.parametrize("moment", CASES["moments"], ids=lambda m: f"t={m['t']}")
def test_plays_the_move_at_each_moment(moment: dict[str, Any]) -> None:
    scene = check_scene({**CASES["base"], **CASES["move"]}).scene
    assert scene
    at = scene_at_time(scene, "move", moment["t"])
    for path, want in moment["values"].items():
        assert _close(get_at(at, parse_path(path)), want), path


def test_leaves_the_scene_as_it_was_and_knows_its_shots() -> None:
    scene = check_scene({**CASES["base"], **CASES["move"]}).scene
    assert scene
    scene_at_time(scene, "move", 3)
    assert scene["camera"]["fov"] == 35
    with pytest.raises(KeyError, match='no shot named "nope"'):
        scene_at_time(scene, "nope", 0)


def test_one_key_holds_and_mixed_values_hold() -> None:
    assert value_at([{"t": 2, "value": 5}], 0) == 5
    keys = [{"t": 0, "value": "chair"}, {"t": 1, "value": [0, 0, 0]}]
    assert value_at(keys, 0.5) == "chair"
    assert value_at(keys, 1) == [0, 0, 0]
