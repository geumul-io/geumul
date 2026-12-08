# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""Changes between two versions of a scene file, and how a change reads in
words, as web/src/scene/changes.ts has them. A change is one leaf: a number, a
string, a flag, or a whole list. Values are as the file wrote them.

A change is a dict ``{"path", "from", "to"}``; "from" or "to" is left out when
there was nothing there (JavaScript's undefined, which JSON.stringify drops)."""

from __future__ import annotations

from typing import Any

from geumul.js import js_str, stringify, to_precision
from geumul.scene.paths import MISSING, Path, format_path


def diff_scenes(before: Any, after: Any, path: Path | None = None) -> list[dict[str, Any]]:
    path = path or []
    if isinstance(before, dict) and isinstance(after, dict):
        out: list[dict[str, Any]] = []
        for key in dict.fromkeys([*before, *after]):
            out += diff_scenes(before.get(key, MISSING), after.get(key, MISSING), [*path, key])
        return out
    if _same(before, after):
        return []
    change: dict[str, Any] = {"path": format_path(path)}
    if before is not MISSING:
        change["from"] = before
    if after is not MISSING:
        change["to"] = after
    return [change]


def _same(a: Any, b: Any) -> bool:
    if a is MISSING or b is MISSING:
        return a is b
    return stringify(a) == stringify(b)


def show_value(v: Any = MISSING) -> str:
    """A value as a log line shows it: short, and "—" for nothing."""
    if v is MISSING:
        return "—"
    if isinstance(v, str):
        return v
    if isinstance(v, list) and all(not isinstance(x, dict | list) for x in v):
        return "[" + ", ".join(show_value(x) for x in v) + "]"
    if isinstance(v, int | float) and not isinstance(v, bool):
        return js_str(float(to_precision(float(v), 6)))
    text = stringify(v)
    return text[:45] + "…" if len(text) > 48 else text


def describe_change(c: dict[str, Any]) -> str:
    """ "lights.key.intensity 3 → 5", "added objects.cube", "removed lights.fill"."""
    if "from" not in c:
        return (
            f"added {c['path']}"
            if isinstance(c.get("to"), dict)
            else f"{c['path']} set to {show_value(c.get('to', MISSING))}"
        )
    if "to" not in c:
        return f"removed {c['path']}"
    return f"{c['path']} {show_value(c['from'])} → {show_value(c['to'])}"


def is_agent(who: str) -> bool:
    """A change log's ``who``: ``agent`` or ``agent:<handle>`` is an agent; anything else is a
    person, by name (``user.name``; logs from before say ``julia``)."""
    return who == "agent" or who.startswith("agent:")


def who_name(who: str) -> str:
    """A person by name (``julia`` as Julia, as logs from before say her), ``agent``, or an
    agent by name: ``agent:lead`` is lead."""
    if who == "julia":
        return "Julia"
    if not is_agent(who):
        return who or "someone"
    return who[6:] if who.startswith("agent:") and who[6:] else "agent"
