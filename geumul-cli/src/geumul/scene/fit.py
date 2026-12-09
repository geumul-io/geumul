# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""``geumul fit``'s arithmetic: the scale that gives a thing a size.

Sizes are an object's own (scene/measure.py), in meters, as width × height × depth
(x, y, z), the order ``inspect`` prints them in. A size given for one side keeps the
thing's proportions; given for several, the thing grows or shrinks until it fits
inside all of them. ``stretch`` sets each given side on its own instead.
"""

from __future__ import annotations

import re
from typing import Any

from geumul.scene.units import LENGTH_UNITS, to_metres

SIDES = ("width", "height", "depth")

_PART = re.compile(r"\s*(-?[0-9]*\.?[0-9]+(?:e[-+]?[0-9]+)?)\s*([a-z]*)\s*", re.I)


def parse_size(text: str, units: str) -> list[float] | str:
    """``50x90x50cm`` (width × height × depth) in meters, or what's wrong with it. A
    unit on the last applies to the ones without; a bare number is in ``units``."""
    parts = re.split(r"[x×]", text, flags=re.I) if text else []
    if len(parts) != 3:
        return f'"{text}" isn\'t a size; write width x height x depth, such as 50x90x50cm'
    found = [_PART.fullmatch(p) for p in parts]
    if not all(found):
        return f'"{text}" isn\'t a size; write width x height x depth, such as 50x90x50cm'
    last_unit = found[-1][2].lower() if found[-1] else ""  # type: ignore[index]
    out: list[float] = []
    for m in found:
        assert m is not None
        unit = (m[2] or last_unit).lower()
        if unit and unit not in LENGTH_UNITS:
            return f'"{m[2] or last_unit}" in "{text}" isn\'t a unit; use mm, cm, m, km, in or ft'
        v = to_metres(f"{m[1]}{unit}" if unit else float(m[1]), units)
        if isinstance(v, str):
            return f'"{text}": {v}'
        out.append(v)
    return out


def side_length(text: str, units: str) -> float | str:
    """A side's length in meters (``90cm``, or a number in ``units``), or what's wrong."""
    try:
        value: Any = float(text)
    except ValueError:
        value = text.strip()
    return to_metres(value, units)


def new_scale(
    size: list[float], scale: list[float], want: dict[int, float], stretch: bool
) -> list[float] | str:
    """The object's scale once it has the wanted sides (axis → meters), or why it can't."""
    for axis, length in want.items():
        if length <= 0:
            return f"its {SIDES[axis]} must be more than 0"
        if size[axis] <= 0:
            return f"it's flat in its {SIDES[axis]}, so it can't be made {_m(length)}"
    if stretch:
        return [scale[a] * want[a] / size[a] if a in want else scale[a] for a in range(3)]
    f = min(want[a] / size[a] for a in want)
    return [s * f for s in scale]


def tidy(scale: list[float], written: Any) -> float | list[float]:
    """The scale as the scene writes it: one number when it's the same on every side and
    the scene wrote one number (or the three are equal), else three; short decimals."""
    short = [float(f"{s:.6g}") for s in scale]
    short = [int(s) if s.is_integer() else s for s in short]
    if len(set(short)) == 1 and (not isinstance(written, list) or len(set(written)) == 1):
        return short[0]
    return short


def _m(metres: float) -> str:
    return f"{float(f'{metres:.4g}')} m"
