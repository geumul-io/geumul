# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""A scene's versions are its saves (scene/versions.py)."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import pytest

from geumul.render.jobs import Target, _as_at_change, _load
from geumul.scene import versions as sv
from geumul.scene.edit import Edit
from geumul.scene.files import SceneRef, load_scene, read_lines, write_scene

T = {"room": "geumul", "task": "work/kitchen"}


def line(path: str, at: str, who: str = "agent", **more: object) -> dict[str, object]:
    return {"path": path, "to": 1, "who": who, "at": at, **more}


def test_an_old_log_reads_as_one_version_per_save() -> None:
    # written before versions: one `set` of three values, then a studio edit, then another set
    log = [
        line("a", "2026-12-01T10:00:00.000Z", thread=T),
        line("b", "2026-12-01T10:00:00.000Z", thread=T),
        line("c", "2026-12-01T10:00:00.000Z", thread=T),
        line("a", "2026-12-01T10:05:00.000Z", who="julia"),
        line("d", "2026-12-01T10:06:00.000Z"),
    ]
    rows = sv.versions(log)
    # v1 is the file before geumul's first change: the log doesn't start with it being made
    assert rows[0] == sv.ORIGINAL
    assert [(r["v"], r["by"], r["changes"], r["through"]) for r in rows[1:]] == [
        (2, "agent", 3, 3),
        (3, "julia", 1, 4),
        (4, "agent", 1, 5),
    ]
    assert rows[1]["thread"] == T
    assert sv.next_v(log) == 5


def test_each_line_is_numbered_as_its_version_is() -> None:
    old = [
        line("a", "2026-12-01T10:00:00.000Z"),
        line("b", "2026-12-01T10:00:00.000Z"),
        line("c", "2026-12-01T10:05:00.000Z"),
    ]
    rows = sv.versions(old)
    assert sv.numbered(old) == [rows[-2]["v"], rows[-2]["v"], rows[-1]["v"]]
    made = [
        {"op": "create", "who": "agent", "at": "2026-12-01T09:00:00.000Z", "v": 1},
        line("a", "2026-12-01T10:00:00.000Z", v=2),
    ]
    assert sv.numbered(made) == [1, 2]


def test_lines_with_a_version_group_by_it() -> None:
    # two saves in the same millisecond by the same agent: v tells them apart
    at = "2026-12-01T10:00:00.000Z"
    log = [line("a", at, v=1), line("b", at, v=1), line("c", at, v=2)]
    # a first change saved as v1 (before the original was a version) keeps its number
    assert [r["changes"] for r in sv.versions(log)] == [2, 1]


def test_a_made_scene_is_v1_with_who_made_it() -> None:
    log = [
        {
            "op": "create",
            "who": "agent:design",
            "at": "2026-12-01T09:00:00.000Z",
            "v": 1,
            "thread": T,
        },
        line("a", "2026-12-01T10:00:00.000Z", v=2),
    ]
    rows = sv.versions(log)
    assert rows[0] == {
        "v": 1,
        "at": "2026-12-01T09:00:00.000Z",
        "by": "agent:design",
        "thread": T,
        "changes": 0,
        "through": 0,
        "made": True,
    }
    assert sv.through(log, 1) == 0
    assert sv.through(log, 2) == 1
    # the value lines alone, as the server's changes route sends them, number the same
    values = [e for e in log if sv.is_change(e)]
    assert [r["v"] for r in sv.versions(values)] == [1, 2]
    assert sv.through(values, 1) == 0
    assert sv.through(values, 2) == 1
    assert sv.next_v(log) == 3


def test_a_restore_an_outside_edit_and_a_note_say_so() -> None:
    log = [
        line("a", "2026-12-01T10:00:00.000Z", v=1, note="before the lighting pass"),
        line("a", "2026-12-01T10:01:00.000Z", v=2, via="disk"),
        line("a", "2026-12-01T10:02:00.000Z", v=3, restored="v1"),
    ]
    rows = sv.versions(log)
    assert rows[0]["note"] == "before the lighting pass"
    assert rows[1]["from"] == "disk"
    assert rows[2]["from"] == "v1"


def test_an_older_change_number_names_its_version() -> None:
    log = [
        line("a", "2026-12-01T10:00:00.000Z"),
        line("b", "2026-12-01T10:00:00.000Z"),
        line("c", "2026-12-01T10:01:00.000Z"),
    ]
    # "change 2" was only ever written at a save's end, but any count maps to the save holding it
    assert [sv.version_at(log, n) for n in (0, 1, 2, 3, 9)] == [1, 2, 2, 3, 3]
    assert sv.through(log, 1) == 0
    assert sv.through(log, 3) == 3
    assert sv.through(log, 4) is None


# ── a scene at a version, saved for real ─────────────────────────────────────


def _saved(tmp_path: Path) -> tuple[Path, SceneRef]:
    (tmp_path / ".geumul").mkdir()
    (tmp_path / "scenes").mkdir()
    file = tmp_path / "scenes" / "desk.scene.json"
    file.write_text(
        json.dumps(
            {"geumul": 1, "objects": {"box": {"build": {"primitive": "box"}, "at": [0, 0, 0]}}}
        )
    )
    ref = SceneRef("desk", file, "scenes/desk.scene.json")
    # its first change makes it USD (0.1.4): the scene is the .scene.usda after it
    ref = (
        write_scene(tmp_path, ref, [Edit(["objects", "box", "at"], [1, 0, 0])], "agent").ref or ref
    )
    write_scene(
        tmp_path,
        ref,
        [Edit(["objects", "box", "at"], [2, 0, 0]), Edit(["objects", "box", "scale"], 2)],
        "julia",
    )
    return tmp_path, ref


def test_each_save_is_a_version_in_the_log(tmp_path: Path) -> None:
    root, ref = _saved(tmp_path)
    assert [e["v"] for e in read_lines(root, ref)] == [2, 3, 3]
    rows = sv.versions(read_lines(root, ref))
    assert [(r["v"], r["by"], r["changes"]) for r in rows] == [
        (1, None, 0),
        (2, "agent", 1),
        (3, "julia", 2),
    ]


def test_a_scene_renders_as_it_was_at_a_version(tmp_path: Path) -> None:
    root, ref = _saved(tmp_path)
    target = Target("scene", root, "p", ref=ref)
    base = _load(target)
    seen = sv.through(read_lines(root, ref), 2)
    assert seen == 1
    then, words, said = _as_at_change(base, target, seen, 2)
    assert then.raw["objects"]["box"]["at"] == [1, 0, 0]
    assert "scale" not in then.raw["objects"]["box"]
    assert words == "as at v2"
    assert said == ["desk as at v2; it's at v3 now"]
    # v1: the file before its first change
    then, _, _ = _as_at_change(base, target, sv.through(read_lines(root, ref), 1), 1)
    assert then.raw["objects"]["box"]["at"] == [0, 0, 0]


def test_a_set_with_a_note_says_it_on_its_version(project: Path, geumul: Any) -> None:
    root, ref = _saved(project)
    code, _, err = geumul(
        "set", "desk", "objects.box.at=[3,0,0]", "--note", "before the lighting pass"
    )
    assert code == 0, err
    rows = sv.versions(read_lines(root, ref))
    assert rows[-1]["note"] == "before the lighting pass"
    assert rows[-1]["v"] == 4


def test_a_scene_restores_an_old_version_as_a_new_one(project: Path, geumul: Any) -> None:
    root, ref = _saved(project)  # v1: the file, box at 0; v2: at x 1; v3: at x 2, scale 2
    code, _, err = geumul("set", "desk", 'objects.lamp={"build":{"primitive":"sphere"}}')
    assert code == 0, err  # v4: a lamp
    code, _, err = geumul("restore", "desk@v2", "--note", "back to the first layout")
    assert code == 0, err
    rows = sv.versions(read_lines(root, ref))
    assert rows[-1]["v"] == 5
    assert rows[-1]["from"] == "v2"
    assert rows[-1]["note"] == "back to the first layout"
    raw = load_scene(root, ref).raw
    assert raw["objects"]["box"]["at"] == [1, 0, 0]
    assert "scale" not in raw["objects"]["box"] and "lamp" not in raw["objects"]
    # and taken back, by restoring the version before it
    assert geumul("restore", "desk", "v4")[0] == 0
    assert "lamp" in load_scene(root, ref).raw["objects"]
    # the file as it was before geumul changed it is always there to go back to
    assert geumul("restore", "desk", "v1")[0] == 0
    raw = load_scene(root, ref).raw
    assert raw["objects"]["box"]["at"] == [0, 0, 0] and "lamp" not in raw["objects"]


def test_restoring_a_version_the_scene_hasnt_says_so(project: Path, geumul: Any) -> None:
    _saved(project)
    code, _, err = geumul("restore", "desk", "v9")
    assert code != 0
    assert "there's no v9; it has 3 versions" in err


def test_an_unchanged_scene_has_its_file_as_v1(project: Path, geumul: Any) -> None:
    (project / "scenes").mkdir(exist_ok=True)
    (project / "scenes" / "shelf.scene.json").write_text('{ "geumul": 1, "objects": {} }\n')
    code, out, err = geumul("versions", "shelf")
    assert code == 0, err
    assert out.splitlines() == [
        "v1  the file before its first change in Geumul",
        "No changes yet: v1 is the file as it is.",
    ]
    assert geumul("set", "shelf", "look.exposure=1")[0] == 0
    code, out, _ = geumul("versions", "shelf")
    assert out.splitlines()[1].startswith("v2 ") and "1 change" in out


def test_a_new_scene_is_its_v1_with_who_made_it(
    project: Path, geumul: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("MYCELIUM_ROOM_ID", "geumul")  # --thread names a task in this room
    code, _, err = geumul("new", "desk", "--thread", "work/kitchen")
    assert code == 0, err
    ref = SceneRef("desk", project / "scenes" / "desk.scene.usda", "scenes/desk.scene.usda")
    rows = sv.versions(read_lines(project, ref))
    assert len(rows) == 1 and rows[0]["made"] and rows[0]["changes"] == 0
    assert rows[0]["by"].startswith("agent")
    assert geumul("set", "desk", "look.exposure=1")[0] == 0
    assert [r["v"] for r in sv.versions(read_lines(project, ref))] == [1, 2]
    code, out, _ = geumul("versions", "desk")
    first = out.splitlines()[0]
    assert first.startswith("v1 ") and "  made  in " in first and first.endswith("/work/kitchen")
