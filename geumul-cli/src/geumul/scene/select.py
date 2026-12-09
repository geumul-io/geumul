# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""Which objects a word picks, as a scene's checks (and a layout) name them:

- an object's id (``lectern``);
- ids with ``*`` or ``?`` in them (``chair-*``);
- a group, with every group inside it (``Seating`` picks ``Seating / Left`` and ``Seating / Right``);
- a category (``chair``), what scene/sizes.py says a thing is.

Tried in that order; the first that picks anything wins. Only shown objects are picked."""

from __future__ import annotations

import fnmatch
from typing import Any

from geumul.scene import sizes
from geumul.scene.validate import group_path


def select(word: Any, scene: dict[str, Any]) -> tuple[list[str], str | None]:
    """The ids ``word`` picks, in the scene's order, and None; or [] and what's wrong."""
    if not isinstance(word, str) or not word.strip():
        return [], "names no objects: write an id, ids with *, a group or a category"
    word = word.strip()
    shown = [(name, o) for name, o in scene["objects"].items() if o.get("visible", True)]
    if any(name == word for name, _ in shown):
        return [word], None
    if any(c in word for c in "*?["):
        ids = [name for name, _ in shown if fnmatch.fnmatchcase(name, word)]
        if ids:
            return ids, None
    parts = group_path(word)
    ids = [name for name, o in shown if group_path(o.get("group"))[: len(parts)] == parts]
    if ids:
        return ids, None
    lower = word.lower()
    ids = [name for name, o in shown if sizes.category_of(name, o)[0] in (lower, lower.rstrip("s"))]
    if ids:
        return ids, None
    return [], f'nothing matches "{word}"'
