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
- A version's other words are on its lines: ``note``, ``restored`` (the version it
  put back, "v3") and ``via: "disk"`` (an edit made outside geumul, seen afterwards).

"Change N", in a message's older ↳ line, counts value lines: the scene after its first
N. A version's ``through`` is that count for the scene after it, so both name a state.
"""

from __future__ import annotations

import json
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


def versions(lines: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Each version as a row, oldest first, in a model version's shape where they share
    words: ``v, at, by`` and, when said, ``from`` ("v3" for a restore, "disk" for an edit
    outside geumul), ``note`` and ``thread``; then ``changes`` (how many values it changed),
    ``through`` (the change count after it) and ``made`` (it made the scene)."""
    rows: list[dict[str, Any]] = []
    through = 0
    for n, group in enumerate(groups(lines), 1):
        first = group[0]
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


def next_v(lines: list[dict[str, Any]]) -> int:
    """The number the next save gets."""
    return len(groups(lines)) + 1


def through(lines: list[dict[str, Any]], v: int) -> int | None:
    """How many value lines the log has up to and with version ``v``: what
    linked.scene_at rebuilds the scene at. None for a version the log doesn't have."""
    rows = versions(lines)
    if v == 0:
        return 0
    return rows[v - 1]["through"] if 1 <= v <= len(rows) else None


def version_at(lines: list[dict[str, Any]], change: int) -> int:
    """The version a change count (an older ↳ line's "change N") belongs to: the first
    version whose state has ``change`` value lines in it. 0 for change 0 on a log whose
    first version changed values (the scene before any logged save)."""
    if change <= 0:
        rows = versions(lines)
        return 1 if rows and rows[0].get("made") else 0
    for row in versions(lines):
        if row["through"] >= change:
            return row["v"]
    return len(groups(lines))
