# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""When a scene was last edited, for Home and every scene list (newest edit first),
and the activity of a scene made or changed without geumul writing its change log."""

from __future__ import annotations

import json
import os
from datetime import datetime
from pathlib import Path

import pytest

from geumul.home import project_item, register_project
from geumul.scene.files import find_scenes, last_edited, log_file
from geumul.server.activity import _scene_events

SCENE = json.dumps({"geumul": 1, "objects": {"box": {"build": {"primitive": "box", "size": 1}}}})


def at(iso: str) -> float:
    return datetime.fromisoformat(iso).timestamp()


def touch(file: Path, iso: str) -> None:
    os.utime(file, (at(iso), at(iso)))


def changes(root: Path, name: str, *entries: tuple[str, str]) -> None:
    ref = next(r for r in find_scenes(root) if r.name == name)
    file = log_file(root, ref)
    file.parent.mkdir(parents=True, exist_ok=True)
    file.write_text(
        "".join(
            json.dumps({"path": f"objects.box.at.{i}", "from": 0, "to": 1, "who": who, "at": when})
            + "\n"
            for i, (when, who) in enumerate(entries)
        )
    )


@pytest.fixture
def scenes(project: Path) -> Path:
    (project / "scenes").mkdir()
    for name in ("kitchen", "desk", "lamp"):
        (project / "scenes" / f"{name}.scene.json").write_text(SCENE)
    # kitchen: changed through geumul, the file written with its last change
    changes(project, "kitchen", ("2026-12-07T09:00:00.000Z", "agent:coder"), ("2026-12-07T10:00:00.000Z", "agent:coder"))  # fmt: skip
    touch(project / "scenes/kitchen.scene.json", "2026-12-07T10:00:00.400Z")
    # desk: changed through geumul, then written on disk an hour later
    changes(project, "desk", ("2026-12-07T08:00:00.000Z", "julia"))
    touch(project / "scenes/desk.scene.json", "2026-12-07T11:00:00.000Z")
    # lamp: made, never changed
    touch(project / "scenes/lamp.scene.json", "2026-12-07T07:00:00.000Z")
    return project


def by_name(root: Path) -> dict:
    return {r.name: last_edited(root, r) for r in find_scenes(root)}


def test_last_edited_is_the_newest_change_or_the_files_when_newer(scenes: Path) -> None:
    got = by_name(scenes)
    assert got["kitchen"] == {"at": "2026-12-07T10:00:00.000Z", "who": "agent:coder"}
    assert got["desk"] == {"at": "2026-12-07T11:00:00.000Z"}  # on disk: nobody recorded
    assert got["lamp"] == {"at": "2026-12-07T07:00:00.000Z"}


def test_the_projects_list_says_when_each_scene_was_edited(scenes: Path) -> None:
    p = register_project(scenes)
    assert p
    item = project_item(p)
    assert set(item["edited"]) == {"kitchen", "desk", "lamp"}
    assert item["edited"]["kitchen"]["who"] == "agent:coder"
    assert list(item)[-1] == "room"


def test_a_torn_last_line_reads_the_one_before(scenes: Path) -> None:
    ref = next(r for r in find_scenes(scenes) if r.name == "kitchen")
    with open(log_file(scenes, ref), "a") as f:
        f.write('{"path": "objects.box.at", "who"')
    assert last_edited(scenes, ref) == {"at": "2026-12-07T10:00:00.000Z", "who": "agent:coder"}


def test_a_scene_made_or_changed_on_disk_is_one_event(scenes: Path) -> None:
    events = _scene_events(scenes, None)
    files = sorted((e["scene"], e["at"], e["made"]) for e in events if e["kind"] == "scene-file")
    assert files == [
        ("desk", "2026-12-07T11:00:00.000Z", False),
        ("lamp", "2026-12-07T07:00:00.000Z", True),
    ]
    assert sum(e["kind"] == "scene" for e in events) == 3  # the change log, as it was
    # nobody's recorded as doing those, so asking for one person's leaves them out
    assert all(e["kind"] == "scene" for e in _scene_events(scenes, "julia"))


def test_a_usd_scene_is_edited_when_its_layer_is(
    project: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("GEUMUL_USD", "1")
    (project / "scenes/shelf").mkdir(parents=True)
    top, base = project / "scenes/shelf.scene.usda", project / "scenes/shelf/base.usda"
    top.write_text("#usda 1.0\n")
    base.write_text("#usda 1.0\n")
    touch(top, "2026-12-07T07:00:00.000Z")
    touch(base, "2026-12-07T12:00:00.000Z")
    assert by_name(project)["shelf"] == {"at": "2026-12-07T12:00:00.000Z"}


def test_an_edit_seen_on_disk_says_so_on_its_event(scenes: Path) -> None:
    # an edit made outside geumul, logged afterwards as a version of its own (log_outside)
    ref = next(r for r in find_scenes(scenes) if r.name == "kitchen")
    with open(log_file(scenes, ref), "a") as f:
        line = {"path": "objects.box.at.9", "from": 1, "to": 2, "who": "agent", "at": "2026-12-07T10:30:00.000Z"}  # fmt: skip
        f.write(json.dumps({**line, "via": "disk"}) + "\n")
    kitchen = [e for e in _scene_events(scenes, None) if e.get("scene") == "kitchen"]
    # nobody in Geumul made it, whatever `who` says: Activity says "changed outside Geumul"
    assert [e.get("via") for e in kitchen] == [None, None, "disk"]
    assert kitchen[-1]["v"] == kitchen[-2]["v"] + 1
