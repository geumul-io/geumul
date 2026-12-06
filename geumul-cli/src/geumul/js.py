# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""What JavaScript does to numbers and strings, where Python does it
differently and the TypeScript geumul's answers depend on it: so the port's
output matches the parity goldens and the files the TypeScript CLI writes.

- ``to_fixed`` / ``to_precision``: Number.prototype.toFixed and toPrecision
  (the exact binary value, ties away from zero; Python's round() is banker's).
- ``js_round``: Math.round (halves go up, towards +∞).
- ``js_str``: String(n): ``1`` not ``1.0``, ``1e-7`` not ``1e-07``, exponent
  from 1e21.
- ``locale_key``: a sort key giving String.prototype.localeCompare's order (ICU's
  root collation) for ASCII and accented Latin: punctuation, then digits, then
  letters with accents and case ignored; then accents (none first), then case
  (lowercase first) break ties. Other characters sort after these by code
  point, where ICU's order may differ.
"""

from __future__ import annotations

import json
import math
import unicodedata
from decimal import ROUND_HALF_UP, Decimal
from typing import Any

#: ICU root collation for printable ASCII, as Node's localeCompare sorts it
#: (measured; letters are listed once, lowercase, since case is ignored at first).
_ICU_ASCII = " _-,;:!?.'\"()[]{}@*/\\&#%`^+<=>|~$0123456789abcdefghijklmnopqrstuvwxyz"
_PRIMARY = {c: i for i, c in enumerate(_ICU_ASCII)}
for _c in "abcdefghijklmnopqrstuvwxyz":
    _PRIMARY[_c.upper()] = _PRIMARY[_c]

#: ICU's secondary order for the common combining accents (measured from Node);
#: others follow by code point.
_ACCENTS = {int(h, 16): i for i, h in enumerate(
    ["301", "300", "306", "302", "30c", "30a", "308", "30b", "303", "307", "338", "327", "328", "304", "335", "309", "30f", "311", "31b", "323", "324", "325", "32d", "330", "331"]
)}  # fmt: skip


def locale_key(s: str) -> tuple[tuple[int, ...], tuple[tuple[int, ...], ...], tuple[int, ...]]:
    primary: list[int] = []
    secondary: list[tuple[int, ...]] = []
    tertiary: list[int] = []
    for c in unicodedata.normalize("NFD", s):
        if unicodedata.combining(c) and primary:  # an accent: weighs on the letter before it
            secondary[-1] += (_ACCENTS.get(ord(c), 1000 + ord(c)),)
            continue
        primary.append(_PRIMARY.get(c, 1000 + ord(c)))
        secondary.append(())
        tertiary.append(1 if c.isupper() else 0)
    return tuple(primary), tuple(secondary), tuple(tertiary)


def to_fixed(x: float, digits: int) -> str:
    if not math.isfinite(x) or abs(x) >= 1e21:
        return js_str(x)
    if x == 0:
        x = 0.0  # (-0).toFixed() is "0"
    if (
        x < 0
    ):  # the sign is kept even when the digits round to zero: (-0.0004).toFixed(3) is "-0.000"
        return "-" + to_fixed(-x, digits)
    q = Decimal(x).quantize(Decimal(1).scaleb(-digits), rounding=ROUND_HALF_UP)
    return f"{q:.{digits}f}"


def fixed(x: float, digits: int) -> float:
    """``+x.toFixed(digits)``: the number rounded as toFixed rounds it."""
    return float(to_fixed(x, digits))


def to_precision(x: float, p: int) -> str:
    if not math.isfinite(x) or x == 0:
        return js_str(x) if x != 0 else (f"{0:.{p - 1}f}" if p > 1 else "0")
    d = Decimal(x)
    exp = d.adjusted()
    q = d.quantize(Decimal(1).scaleb(exp - p + 1), rounding=ROUND_HALF_UP)
    if q.adjusted() != exp:  # rounding carried a digit (9.99 → 10.0)
        exp = q.adjusted()
        q = d.quantize(Decimal(1).scaleb(exp - p + 1), rounding=ROUND_HALF_UP)
    if exp < -6 or exp >= p:
        digits = f"{abs(q).scaleb(-exp):.{p - 1}f}"
        return f"{'-' if x < 0 else ''}{digits}e{'+' if exp >= 0 else '-'}{abs(exp)}"
    return f"{q:.{max(0, p - 1 - exp)}f}"


def js_round(x: float) -> float:
    """Math.round: the nearest integer, halves up. (Not floor(x + 0.5), which
    rounds 0.49999999999999994 to 1 because the sum rounds.)"""
    if not math.isfinite(x):
        return x
    r = math.floor(x)
    return r + 1 if x - r >= 0.5 else r


def js_str(x: Any) -> str:
    """String(n) for a number."""
    if isinstance(x, bool):
        return "true" if x else "false"
    if isinstance(x, int):
        return str(x)
    if math.isnan(x):
        return "NaN"
    if math.isinf(x):
        return "Infinity" if x > 0 else "-Infinity"
    if x == 0:
        return "0"
    # repr is the shortest round-tripping decimal, the digits String(n) uses too.
    t = Decimal(repr(abs(x))).normalize().as_tuple()
    digits = "".join(map(str, t.digits))
    exp = len(digits) + int(t.exponent)  # the decimal point after `exp` digits
    sign = "-" if x < 0 else ""
    k, n = len(digits), exp
    if k <= n <= 21:
        return sign + digits + "0" * (n - k)
    if 0 < n <= 21:
        return sign + digits[:n] + "." + digits[n:]
    if -6 < n <= 0:
        return sign + "0." + "0" * (-n) + digits
    e = n - 1
    tail = f"e{'+' if e >= 0 else '-'}{abs(e)}"
    return sign + digits[0] + ("." + digits[1:] if k > 1 else "") + tail


def stringify(v: Any) -> str:
    """JSON.stringify(v), compact: numbers as JavaScript writes them, NaN and
    ±Infinity as null, None as null, other characters left as they are."""
    if v is None:
        return "null"
    if v is True:
        return "true"
    if v is False:
        return "false"
    if isinstance(v, int):
        return str(v)
    if isinstance(v, float):
        return js_str(v) if math.isfinite(v) else "null"
    if isinstance(v, str):
        return json.dumps(v, ensure_ascii=False)
    if isinstance(v, dict):
        return (
            "{"
            + ",".join(
                f"{json.dumps(str(k), ensure_ascii=False)}:{stringify(x)}" for k, x in v.items()
            )
            + "}"
        )
    if isinstance(v, list | tuple):
        return "[" + ",".join(stringify(x) for x in v) + "]"
    raise TypeError(f"{type(v).__name__} isn't JSON")
