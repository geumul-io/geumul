# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""Real-world sizes: what a thing in a scene is (a chair, a door), the size things like it
usually are (geumul/data/sizes.json), and whether it's that size. One module, so
``geumul test``'s sizes check, ``fit --like`` and ``add --normalize`` can't disagree.

A size is ``[width, height, depth]`` in meters, measured on the thing's own box at its
scale, not turned: a chair turned 45° isn't measured wider than it is. Height is up;
width and depth are compared as the longer and the shorter, so a chair facing any way
is the same chair."""

from __future__ import annotations

import json
import re
from dataclasses import dataclass
from functools import cache
from importlib import resources
from pathlib import PurePosixPath
from typing import Any

#: How far outside the usual range a size may be before it fails: a quarter of the range's
#: nearer end. A 3 m chair fails; a tall bar stool doesn't.
SLACK = 0.25

#: Words that name a part of a thing, not the thing: "chair-leg" is no chair, "table top" no table.
PARTS = frozenset(
    [
        "top",
        "leg",
        "legs",
        "back",
        "backrest",
        "arm",
        "arms",
        "armrest",
        "base",
        "frame",
        "panel",
        "cushion",
        "handle",
        "knob",
        "hinge",
        "shade",
        "bulb",
        "cord",
        "wheel",
        "wheels",
        "foot",
        "feet",
        "part",
        "piece",
        "surface",
        "slat",
        "slats",
        "rail",
        "stand",
        "cover",
        "lid",
        "glass",
        "seatback",
        "trim",
        "edge",
    ]
)

#: How a model made in other units is off, and what to scale it by.
UNIT_MISTAKES = (
    (100.0, "centimeters", 0.01),
    (1000.0, "millimeters", 0.001),
    (1 / 0.0254, "inches", 0.0254),
    (0.01, "meters in a scene in centimeters", 100.0),
)


@dataclass(frozen=True)
class Usual:
    category: str
    #: [least, most] meters, each.
    height: tuple[float, float]
    long: tuple[float, float]
    short: tuple[float, float]
    hangs: bool


@dataclass(frozen=True)
class Verdict:
    """How a size compares with its category's usual one."""

    ok: bool
    #: The worst dimension's name ("tall", "wide", "deep"), its size, and the usual range.
    what: str = ""
    size: float = 0.0
    usual: tuple[float, float] = (0.0, 0.0)
    #: When it looks made in other units: what (``centimeters``) and the scale that fixes it.
    units: str | None = None
    scale: float | None = None


@cache
def table() -> dict[str, Any]:
    return json.loads(resources.files("geumul").joinpath("data/sizes.json").read_text())


def version() -> int:
    return int(table()["version"])


@cache
def _all() -> dict[str, Usual]:
    return {
        name: Usual(
            name,
            tuple(c["height"]),
            tuple(c["long"]),
            tuple(c["short"]),
            bool(c.get("hangs")),
        )  # type: ignore[arg-type]
        for name, c in table()["categories"].items()
    }


@cache
def _words() -> list[tuple[tuple[str, ...], str]]:
    """Every word (or words) for a category, longest first, so "office chair" wins over "chair"."""
    out: list[tuple[tuple[str, ...], str]] = []
    for name, c in table()["categories"].items():
        for w in {name, *c["words"]}:
            out.append((tuple(w.split()), name))
    return sorted(out, key=lambda x: -len(x[0]))


def usual(category: str) -> Usual | None:
    return _all().get(category)


def _tokens(text: str) -> list[str]:
    """ "OfficeChair_02-b" → ["office", "chair", "b"]: words, lower case, plurals made single."""
    text = re.sub(r"([a-z])([A-Z])", r"\1 \2", text)
    out = []
    for w in re.split(r"[^A-Za-z]+", text.lower()):
        if len(w) < 2:
            continue
        if w.endswith("ies") and len(w) > 4:
            w = w[:-3] + "y"
        elif w.endswith("s") and not w.endswith("ss") and len(w) > 3:
            w = w[:-1]
        out.append(w)
    return out


def _guess(text: str) -> str | None:
    words = _tokens(text)
    parts: set[int] = set()  # words a part's name took ("chair leg"), so "chair" alone can't
    for phrase, name in _words():
        n = len(phrase)
        for i in range(len(words) - n + 1):
            if tuple(words[i : i + n]) == phrase:
                if parts & set(range(i, i + n)):
                    continue
                # "chair leg", "table top": a part of one; and "desk lamp arm" isn't a desk
                after = words[i + n] if i + n < len(words) else None
                if after in PARTS:
                    parts.update(range(i, i + n + 1))
                    continue
                return name
    return None


def category_of(name: str, obj: dict[str, Any]) -> tuple[str | None, str]:
    """What a scene object is, and how that's known: ``meta`` (its ``meta.category``), ``id``
    (a word in its id) or ``model`` (a word in its model's file name). (None, "") when it
    can't tell. A ``meta.category`` the table doesn't have is its own answer: no size check."""
    meta = obj.get("meta") or {}
    said = meta.get("category") if isinstance(meta, dict) else None
    if isinstance(said, str) and said.strip():
        c = said.strip().lower()
        return (c if c in _all() else (_guess(c) or c)), "meta"
    if found := _guess(name):
        return found, "id"
    source = obj.get("source")
    if isinstance(source, str) and (found := _guess(PurePosixPath(source).stem)):
        return found, "model"
    return None, ""


def judge(category: str, size: list[float]) -> Verdict | None:
    """``size`` ([w, h, d] meters) against the category's usual one; None for a category the
    table doesn't have."""
    u = usual(category)
    if u is None:
        return None
    w, h, d = (abs(x) for x in size)
    dims = (("tall", h, u.height), ("long", max(w, d), u.long), ("short", min(w, d), u.short))

    def miss(x: float, lo: float, hi: float) -> float:
        """How far outside [lo, hi] x is, as a ratio (1 = inside)."""
        if x <= 0:
            return float("inf")
        return max(x / hi, lo / x, 1.0)

    worst = max(dims, key=lambda t: miss(t[1], *t[2]))
    if miss(worst[1], *worst[2]) <= 1 + SLACK:
        return Verdict(True)
    what = {"tall": "tall", "long": "wide", "short": "deep"}[worst[0]]
    # made in other units: every dimension lands in range once scaled
    for _factor, units, scale in UNIT_MISTAKES:
        scaled = [x * scale for x in (h, max(w, d), min(w, d))]
        if all(
            miss(x, *rng) <= 1 + SLACK
            for x, rng in zip(scaled, (u.height, u.long, u.short), strict=True)
        ):
            return Verdict(False, what, worst[1], worst[2], units, scale)
    return Verdict(False, what, worst[1], worst[2])
