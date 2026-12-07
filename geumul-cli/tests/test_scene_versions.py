# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""A scene's versions are its saves (scene/versions.py)."""

from __future__ import annotations

from geumul.scene import versions as sv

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
    assert [(r["v"], r["by"], r["changes"], r["through"]) for r in rows] == [
        (1, "agent", 3, 3),
        (2, "julia", 1, 4),
        (3, "agent", 1, 5),
    ]
    assert rows[0]["thread"] == T
    assert sv.next_v(log) == 4


def test_lines_with_a_version_group_by_it() -> None:
    # two saves in the same millisecond by the same agent: v tells them apart
    at = "2026-12-01T10:00:00.000Z"
    log = [line("a", at, v=1), line("b", at, v=1), line("c", at, v=2)]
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
    assert [sv.version_at(log, n) for n in (0, 1, 2, 3, 9)] == [0, 1, 1, 2, 2]
    assert sv.through(log, 0) == 0
    assert sv.through(log, 3) is None
