# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""A scene's versions: its saves (0.1.4).

A scene's change log (``.geumul/studio/<name>.log.jsonl``) has one line per value a
save changed. A version is one save: the lines one write appended together, whatever
made it (`geumul set`, a studio edit, a shot key, a restore, an edit made outside
geumul). Versions are numbered from 1 in the order they were saved, as a model's are
(assets/log.py): v1, v2…

- Each line a save writes carries its version's number, ``v``. Lines written before
  versions have none: a run of them with the same ``at``, ``who`` and ``thread`` is one
  save, since one write gives all its lines one time.
- A line with ``op`` and no ``path`` is a version that changed no value:
  ``{"op": "create"}`` is the scene being made, its v1.
- A scene whose log doesn't start with it being made (one from 0.1.3, or a file put in
  the project) has an *original* v1, written nowhere: the file as it was before
  geumul's first change, which is then v2. Its log, empty or not, still reads as it is.
  A log whose first change already says ``"v": 1`` (saved before this rule) keeps it.
- A version's other words are on its lines: ``note``, ``restored`` (the version it
  put back, "v3") and ``via: "disk"`` (an edit made outside geumul, seen afterwards).

"Change N", in a message's older ↳ line, counts value lines: the scene after its first
N. A version's ``through`` is that count for the scene after it, so both name a state.
"""

from __future__ import annotations

import json
import re
from typing import Any


def _key(line: dict[str, Any]) -> Any:
    if isinstance(line.get("v"), int):
        return ("v", line["v"])
    return ("at", line.get("at"), line.get("who"), json.dumps(line.get("thread"), sort_keys=True))


def groups(lines: list[dict[str, Any]]) -> list[list[dict[str, Any]]]:
    """The log's lines, one list per save, oldest first."""
    out: list[list[dict[str, Any]]] = []
    last: Any = object()
    for line in lines:
        k = _key(line)
        if out and k == last:
            out[-1].append(line)
        else:
            out.append([line])
        last = k
    return out


def is_change(line: dict[str, Any]) -> bool:
    """A line that changed a value, as opposed to one that marks a version (``op``)."""
    return "path" in line


def has_original(saves: list[list[dict[str, Any]]]) -> bool:
    """Whether a log's v1 is the file before geumul's first change (see above)."""
    if not saves:
        return True
    first = saves[0]
    return not any(line.get("op") == "create" for line in first) and first[0].get("v") != 1


ORIGINAL: dict[str, Any] = {
    "v": 1, "at": None, "by": None, "changes": 0, "through": 0, "original": True,
}  # fmt: skip


def versions(lines: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Each version as a row, oldest first, in a model version's shape where they share
    words: ``v, at, by`` and, when said, ``from`` ("v3" for a restore, "disk" for an edit
    outside geumul), ``note`` and ``thread``; then ``changes`` (how many values it changed),
    ``through`` (the change count after it) and ``made`` (it made the scene) or ``original``
    (the file before geumul's first change, with no time or signer)."""
    saves = groups(lines)
    rows: list[dict[str, Any]] = [dict(ORIGINAL)] if has_original(saves) else []
    through = 0
    n = len(rows)
    for group in saves:
        first = group[0]
        # its own number when its lines say it (so the value lines alone, without a
        # version's own line, number the same); counted for lines from before versions
        n = first["v"] if isinstance(first.get("v"), int) else n + 1
        changed = sum(1 for line in group if is_change(line))
        through += changed
        row: dict[str, Any] = {"v": n, "at": first.get("at"), "by": first.get("who")}
        said = next((line for line in group if line.get("restored") or line.get("via")), None)
        if said is not None:
            row["from"] = said.get("restored") or said.get("via")
        note = next((line["note"] for line in group if line.get("note")), None)
        if note:
            row["note"] = note
        if isinstance(first.get("thread"), dict):
            row["thread"] = first["thread"]
        row["changes"] = changed
        row["through"] = through
        if any(line.get("op") == "create" for line in group):
            row["made"] = True
        rows.append(row)
    return rows


def next_v(lines: list[dict[str, Any]], made: bool = False) -> int:
    """The number the next save gets: 1 for the save that makes a scene (``made``), into an
    empty log; else the one after the newest, which on a log with an original v1 is 2 at least."""
    if made and not lines:
        return 1
    rows = versions(lines)
    return rows[-1]["v"] + 1 if rows else 1


def through(lines: list[dict[str, Any]], v: int) -> int | None:
    """How many value lines the log has up to and with version ``v``: what
    linked.scene_at rebuilds the scene at. None for a version the log doesn't have."""
    if v == 0:
        return 0
    rows = versions(lines)
    if not rows or not 1 <= v <= rows[-1]["v"]:
        return None
    # the last version at or before v: one with no value lines (the scene being made)
    # isn't among the value lines a server sends
    return max((r["through"] for r in rows if r["v"] <= v), default=0)


def version_at(lines: list[dict[str, Any]], change: int) -> int:
    """The version a change count (an older ↳ line's "change N") belongs to: the first
    version whose state has ``change`` value lines in it. 0 for change 0 on a log whose
    first version changed values (the scene before any logged save)."""
    if change <= 0:
        rows = versions(lines)
        return 1 if rows and (rows[0].get("made") or rows[0].get("original")) else 0
    rows = versions(lines)
    for row in rows:
        if row["through"] >= change:
            return row["v"]
    return rows[-1]["v"] if rows else 0


def said_of(body: Any) -> dict[str, str]:
    """A save's own words from a request or a command: ``note`` (a line of text) and
    ``restored`` ("v3"), when they are those; nothing else."""
    out: dict[str, str] = {}
    if not isinstance(body, dict):
        return out
    note = body.get("note")
    if isinstance(note, str) and note.strip():
        out["note"] = " ".join(note.split())[:200]
    restored = body.get("restored")
    if isinstance(restored, str) and re.fullmatch(r"v[1-9][0-9]*", restored):
        out["restored"] = restored
    return out


def restore_edits(raw: Any, lines: list[dict[str, Any]], v: int) -> list[Any]:
    """The edits that put a scene (``raw``, as it is now) back as it was after version ``v``:
    a restore, written as one new version. Raises ValueError, saying why, for a version the
    log doesn't have, or one it can't rebuild (the file was changed outside geumul since)."""
    from geumul.linked import scene_at
    from geumul.scene.changes import diff_scenes
    from geumul.scene.edit import Edit
    from geumul.scene.paths import parse_path

    seen = through(lines, v)
    if seen is None:
        rows = versions(lines)
        have = rows[-1]["v"] if rows else 0
        raise ValueError(f"there's no v{v}; it has {have} {'version' if have == 1 else 'versions'}")
    then = scene_at(raw, [e for e in lines if is_change(e)], seen)
    if then is None:
        raise ValueError(
            f"its file was changed outside geumul since v{v}, so the log can't rebuild v{v}"
        )
    return [
        Edit(parse_path(c["path"]), c["to"])
        if "to" in c
        else Edit(parse_path(c["path"]), None, remove=True)
        for c in diff_scenes(raw, then)
    ]
