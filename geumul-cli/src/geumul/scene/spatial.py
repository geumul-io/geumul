# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""``geumul measure``'s answer (#215, Phase 3): how big things are, how far apart, and which
way, in the scene's units, so an agent needn't judge it from a picture. The render page
finds each thing's box and front and the closest points of the real shapes (web/src/checks
/run.ts's measure); this words them."""

from __future__ import annotations

import math
from pathlib import Path
from typing import Any

from geumul.scene.checks import FRONTS, _len, _point
from geumul.scene.inspect import length
from geumul.scene.measure import own_size
from geumul.scene.units import is_length_unit

#: Closer than this is said as nothing: a centimeter.
NOTHING = 0.01


def _r(v: Any) -> Any:
    """Meters to a tenth of a millimeter, so float noise never shows: a value or a list."""
    return [_r(x) for x in v] if isinstance(v, list) else round(v, 4) + 0.0


def fronts(scene: dict[str, Any], ids: list[str]) -> dict[str, str]:
    """Each thing's front as its ``meta.front`` says, where it says one."""
    out: dict[str, str] = {}
    for i in ids:
        meta = scene["objects"][i].get("meta") or {}
        front = meta.get("front") if isinstance(meta, dict) else None
        if front in FRONTS:
            out[i] = front
    return out


def _size(size: list[float], unit: str) -> str:
    """45 × 87 × 45 cm."""
    u = unit if is_length_unit(unit) else "m"
    return " × ".join(length(x, u) for x in size) + f" {u}"


def _thing(root: Path, scene: dict[str, Any], files: list[dict[str, Any]], i: str, box: dict[str, Any] | None) -> dict[str, Any]:  # fmt: skip
    unit = scene["units"]
    size = own_size(root, files, scene["objects"][i], unit)
    size = None if size is None else _r(size)
    thing: dict[str, Any] = {"id": i, "size": None if size is None else _point(size, unit)}
    words = [] if size is None else [_size(size, unit)]
    if box is not None:
        lo, hi = _r(box["min"]), _r(box["max"])
        thing |= {
            "bottom": _point([lo[1]], unit)[0],
            "top": _point([hi[1]], unit)[0],
            "center": _point([(a + b) / 2 for a, b in zip(lo, hi, strict=True)], unit),
        }
        words.append(f"from {_len(lo[1], unit)} to {_len(hi[1], unit)} high")
    thing["says"] = f"{i} is " + ", ".join(words) if words else f"{i} has no shape to measure"
    return thing


def _way(d: list[float], front: list[float], unit: str, b: str) -> tuple[dict[str, float], str]:
    """Where ``b`` is from a thing facing ``front``: ahead, to the right, above, in meters,
    and said ("stage is 610 cm in front, 120 cm to the left")."""
    f = [front[0], 0.0, front[2]]
    n = math.hypot(f[0], f[2]) or 1.0
    f = [f[0] / n, 0.0, f[2] / n]
    right = [-f[2], 0.0, f[0]]  # facing f with y up
    ahead = _r(d[0] * f[0] + d[2] * f[2])
    side = _r(d[0] * right[0] + d[2] * right[2])
    up = _r(d[1])
    words = []
    for v, pos, neg in ((ahead, "in front", "behind"), (side, "to the right", "to the left"), (up, "higher", "lower")):  # fmt: skip
        if abs(v) >= NOTHING:
            words.append(f"{_len(abs(v), unit)} {pos if v > 0 else neg}")
    said = f"{b} is " + ", ".join(words) if words else f"{b} is in the same place"
    return {"ahead": _point([ahead], unit)[0], "right": _point([side], unit)[0], "up": _point([up], unit)[0]}, said  # fmt: skip


def measured(root: Path, scene: dict[str, Any], files: list[dict[str, Any]], a: list[str], b: list[str], found: dict[str, Any]) -> dict[str, Any]:  # fmt: skip
    """The answer: each thing, then how the closest pair stands, when there are two sets."""
    unit = scene["units"]
    boxes = found["things"]
    things = [_thing(root, scene, files, i, boxes.get(i)) for i in dict.fromkeys([*a, *b])]
    out: dict[str, Any] = {"units": unit, "things": things, "between": None}
    near = found.get("closest")
    if b and near is not None:
        x, y = near["a"], near["b"]
        cx = _r([(p + q) / 2 for p, q in zip(boxes[x]["min"], boxes[x]["max"], strict=True)])
        cy = _r([(p + q) / 2 for p, q in zip(boxes[y]["min"], boxes[y]["max"], strict=True)])
        d = [q - p for p, q in zip(cx, cy, strict=True)]
        centers = _r(math.dist(cx, cy))
        way, said = _way(d, boxes[x]["front"], unit, y)
        apart = _r(near["distance"])
        gap = "they touch" if apart < NOTHING else f"{_len(apart, unit)} apart at the closest"
        out["between"] = {
            "a": x,
            "b": y,
            "centers": _point([centers], unit)[0],
            "closest": _point([apart], unit)[0],
            "at": [_point(_r(near["onA"]), unit), _point(_r(near["onB"]), unit)],
            "from": way,
            "says": f"{x} and {y}: {_len(centers, unit)} center to center; {gap}; {said} (as {x} faces)",
        }
    return out
