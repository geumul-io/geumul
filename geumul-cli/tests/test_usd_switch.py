# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""USD switched on (0.1.4 step 8): a new scene is USD, and a JSON scene becomes USD on its
first change, not when it's looked at. Its JSON moves to .geumul/studio, so there's one
file to edit, and its change log and links carry on, since both go by its name."""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from conftest import Run
from geumul.scene import usd
from geumul.scene.edit import Edit
from geumul.scene.files import find_scenes, read_log, write_scene

SCENE = """{
  // the desk, as 0.1.3 wrote it
  "geumul": 1,
  "objects": { "desk": { "build": { "primitive": "box", "size": [1, 0.75, 0.6] } } },
  "lights": { "key": { "type": "point", "intensity": 30 } }
}
"""


@pytest.fixture
def desk(project: Path) -> Path:
    (project / "scenes").mkdir()
    f = project / "scenes/desk.scene.json"
    f.write_text(SCENE)
    return f


def test_new_starts_a_usd_scene(project: Path, geumul: Run) -> None:
    code, out, err = geumul("new", "hall")
    assert code == 0, err
    assert json.loads(out)["path"] == str(project / "scenes/hall.scene.usda")
    assert (project / "scenes/hall/base.usda").exists()
    assert not (project / "scenes/hall.scene.json").exists()


def test_looking_at_a_json_scene_writes_nothing(desk: Path, project: Path, geumul: Run) -> None:
    for argv in (("inspect", "desk"), ("changes", "desk"), ("shot", "desk")):
        assert geumul(*argv)[0] == 0
    assert desk.read_text() == SCENE
    assert not (project / "scenes/desk.scene.usda").exists()


def test_the_first_change_makes_it_usd_and_says_where_the_json_went(
    desk: Path, project: Path, geumul: Run
) -> None:
    code, out, err = geumul("set", "desk", "lights.key.intensity=40")
    assert code == 0, err
    usda = project / "scenes/desk.scene.usda"
    assert json.loads(out)["path"] == str(usda)
    assert (
        "desk is now scenes/desk.scene.usda; its JSON moved to .geumul/studio/desk.scene.json"
        in err
    )
    assert not desk.exists()
    # the JSON as it was, comment and all
    assert (project / ".geumul/studio/desk.scene.json").read_text() == SCENE
    raw = usd.read(usda)
    assert raw["lights"]["key"]["intensity"] == 40
    assert raw["objects"]["desk"]["build"]["size"] == [1, 0.75, 0.6]
    assert [r.rel for r in find_scenes(project)] == ["scenes/desk.scene.usda"]
    # the change is change 1 of the scene, as any other
    ref = find_scenes(project)[0]
    assert [(e["path"], e["from"], e["to"]) for e in read_log(project, ref)] == [
        ("lights.key.intensity", 30, 40)
    ]
    # the next change is an ordinary USD write, said once only
    code, _, err = geumul("set", "desk", "lights.key.intensity=50")
    assert code == 0 and "is now" not in err
    assert usd.read(usda)["lights"]["key"]["intensity"] == 50


def test_a_refused_change_leaves_the_json_scene_alone(
    desk: Path, project: Path, geumul: Run
) -> None:
    code, _, _ = geumul("set", "desk", "objects.desk.build.primitive=blob")
    assert code != 0
    assert desk.read_text() == SCENE
    assert not (project / "scenes/desk.scene.usda").exists()


def test_a_json_moved_aside_before_isnt_written_over(desk: Path, project: Path) -> None:
    earlier = project / ".geumul/studio/desk.scene.json"
    earlier.parent.mkdir(parents=True)
    earlier.write_text("{}")
    ref = find_scenes(project)[0]
    result = write_scene(project, ref, [Edit(["lights", "key", "intensity"], 40)], "agent")
    assert earlier.read_text() == "{}"
    moved = list(earlier.parent.glob("desk.*.scene.json"))
    assert len(moved) == 1 and moved[0].read_text() == SCENE
    assert result.note and moved[0].name in result.note


def test_a_scene_usd_wouldnt_read_back_the_same_stays_json(
    desk: Path, project: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    real = usd.read
    monkeypatch.setattr(usd, "read", lambda f: {**real(f), "geumul": 2})
    ref = find_scenes(project)[0]
    result = write_scene(project, ref, [Edit(["lights", "key", "intensity"], 40)], "agent")
    assert result.note is None and result.ref == ref
    assert (
        json.loads("\n".join(x for x in desk.read_text().splitlines() if "//" not in x))["lights"][
            "key"
        ]["intensity"]
        == 40
    )
    assert not (project / "scenes/desk.scene.usda").exists()
    assert not (project / "scenes/desk").exists()


def test_a_caller_holding_the_json_ref_writes_the_usd_scene(desk: Path, project: Path) -> None:
    ref = find_scenes(project)[0]
    write_scene(project, ref, [Edit(["lights", "key", "intensity"], 40)], "agent")
    again = write_scene(project, ref, [Edit(["lights", "key", "intensity"], 41)], "agent")
    assert again.ref is not None and again.ref.rel == "scenes/desk.scene.usda"
    assert usd.read(project / "scenes/desk.scene.usda")["lights"]["key"]["intensity"] == 41


def test_the_line_says_when_git_ignores_where_the_json_went(
    desk: Path, project: Path, geumul: Run
) -> None:
    import subprocess

    subprocess.run(["git", "init", "-q"], cwd=project, check=True)
    (project / ".gitignore").write_text(".geumul/\n")
    code, _, err = geumul("set", "desk", "lights.key.intensity=40")
    assert code == 0, err
    assert (
        "its JSON moved to .geumul/studio/desk.scene.json, which git ignores; "
        "git's history has it if it was committed" in err
    )


def test_a_move_leaves_a_json_scene_json(project: Path, geumul: Run) -> None:
    """`geumul mv` fixes a scene's paths as part of a move its own undo can put back; that
    isn't the scene's first change, so the scene stays JSON."""
    (project / "models").mkdir()
    (project / "scenes").mkdir()
    (project / "models/box.glb").write_bytes(b"glTF")
    (project / "scenes/desk.scene.json").write_text(
        json.dumps({"geumul": 1, "objects": {"box": {"source": "models/box.glb"}}})
    )
    code, _, err = geumul("mv", "models", "kit")
    assert code == 0, err
    assert '"models/box.glb"' not in (project / "scenes/desk.scene.json").read_text()
    assert not (project / "scenes/desk.scene.usda").exists()
