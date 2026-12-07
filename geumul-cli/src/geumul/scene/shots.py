# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""A shot's tracks, played: the scene at a moment. A port of
web/src/scene/shots.ts, held to the same cases (schema/shots.json), so the
studio, the CLI and a render agree on every frame. That file says how the curve
moves; the arithmetic here is written in the same order, so both give the same
numbers.
"""

from __future__ import annotations

import math
import re
from typing import Any

from geumul.scene.paths import js_keys, parse_path, set_at

_HEX = re.compile(r"#[0-9a-f]{6}")


def _tangent(ts: list[float], ys: list[float], k: int) -> float:
    """The slope the curve passes key k at: flat at the ends and where the keys turn back."""
    if k == 0 or k == len(ts) - 1:
        return 0.0
    h0 = ts[k] - ts[k - 1]
    h1 = ts[k + 1] - ts[k]
    d0 = (ys[k] - ys[k - 1]) / h0
    d1 = (ys[k + 1] - ys[k]) / h1
    if d0 * d1 <= 0:
        return 0.0
    return (3 * (h0 + h1)) / ((2 * h1 + h0) / d0 + (h1 + 2 * h0) / d1)


def curve(ts: list[float], ys: list[float], t: float) -> float:
    """One number's curve through its keys, at t."""
    n = len(ts)
    if n == 1 or t <= ts[0]:
        return ys[0]
    if t >= ts[n - 1]:
        return ys[n - 1]
    i = 0
    while t >= ts[i + 1]:
        i += 1
    h = ts[i + 1] - ts[i]
    s = (t - ts[i]) / h
    s2 = s * s
    s3 = s2 * s
    return (
        (2 * s3 - 3 * s2 + 1) * ys[i]
        + (s3 - 2 * s2 + s) * h * _tangent(ts, ys, i)
        + (-2 * s3 + 3 * s2) * ys[i + 1]
        + (s3 - s2) * h * _tangent(ts, ys, i + 1)
    )


def _to_linear(c: float) -> float:
    return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4


def _to_srgb(lin: float) -> float:
    return 12.92 * lin if lin <= 0.0031308 else 1.055 * lin ** (1 / 2.4) - 0.055


def _channels(hex_: str) -> list[float]:
    return [_to_linear(int(hex_[i : i + 2], 16) / 255) for i in (1, 3, 5)]


def _byte(lin: float) -> int:
    return math.floor(min(1.0, max(0.0, _to_srgb(lin))) * 255 + 0.5)


def _is_number(v: Any) -> bool:
    return isinstance(v, int | float) and not isinstance(v, bool)


def _is_vector(v: Any, n: int) -> bool:
    return isinstance(v, list) and len(v) == n and all(_is_number(x) for x in v)


def value_at(keys: list[dict[str, Any]], t: float) -> Any:
    """A track's value at t."""
    ts = [k["t"] for k in keys]
    vs = [k["value"] for k in keys]
    if all(_is_number(v) for v in vs):
        return curve(ts, vs, t)
    n = len(vs[0]) if isinstance(vs[0], list) else -1
    if all(_is_vector(v, n) for v in vs):
        return [curve(ts, [v[j] for v in vs], t) for j in range(n)]
    if all(isinstance(v, str) and _HEX.fullmatch(v) for v in vs):
        cs = [_channels(v) for v in vs]
        lin = [curve(ts, [c[j] for c in cs], t) for j in range(3)]
        return "#" + "".join(f"{_byte(x):02x}" for x in lin)
    at = 0
    while at + 1 < len(keys) and keys[at + 1]["t"] <= t:
        at += 1
    return vs[at]


def scene_at_time(scene: dict[str, Any], shot: str, t: float) -> dict[str, Any]:
    """The scene at t seconds into one of its shots: each track's value written
    in, the rest as the scene has it. (scene_at, in linked.py, is a scene at a
    change of its log.)"""
    s = scene["shots"].get(shot)
    if s is None:
        raise KeyError(f'the scene has no shot named "{shot}"')
    out = scene
    for path in js_keys(s["tracks"]):
        keys = s["tracks"][path]
        if keys:
            out = set_at(out, parse_path(path), value_at(keys, t))
    return out
