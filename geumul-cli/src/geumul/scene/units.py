# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""Lengths in a scene file: a bare number in the file's ``units``, or a string
with its unit written on, as "44cm" or "1.2m". Everything inside geumul is in
metres, glTF's unit. A port of web/src/scene/units.ts.
"""

from __future__ import annotations

import math
import re
from typing import Any

LENGTH_UNITS: dict[str, float] = {"mm": 0.001, "cm": 0.01, "m": 1, "km": 1000, "in": 0.0254, "ft": 0.3048}  # fmt: skip

#: JavaScript's \s (Python's differs: it takes \x1c-\x1f and \x85, and not ﻿).
_S = "[\t\n\v\f\r    -     　﻿]"
#: re.ASCII: under /i JavaScript doesn't fold the Kelvin sign into "k", as Python would.
_LENGTH = re.compile(
    rf"{_S}*(-?(?:[0-9]+\.?[0-9]*|\.[0-9]+)(?:e[+-]?[0-9]+)?){_S}*(mm|cm|m|km|in|ft){_S}*",
    re.I | re.ASCII,
)


def is_number(v: Any) -> bool:
    """``typeof v === "number"``: a bool is not one."""
    return isinstance(v, int | float) and not isinstance(v, bool)


def is_finite(v: Any) -> bool:
    """``Number.isFinite(v)``."""
    if not is_number(v):
        return False
    try:
        return math.isfinite(v)
    except OverflowError:  # an int past a double's range: Infinity in JavaScript
        return False


def is_length_unit(u: Any) -> bool:
    return isinstance(u, str) and u in LENGTH_UNITS


def to_metres(value: Any, units: str) -> float | str:
    """Metres, or a message saying what is wrong with it."""
    if is_number(value):
        return value * LENGTH_UNITS[units] if is_finite(value) else "must be a finite number"
    if isinstance(value, str):
        m = _LENGTH.fullmatch(value)
        if not m:
            return f'"{value}" isn\'t a length; write a number, or one with a unit such as "44cm"'
        return float(m[1]) * LENGTH_UNITS[m[2].lower()]
    return 'must be a length: a number, or a string such as "44cm"'
