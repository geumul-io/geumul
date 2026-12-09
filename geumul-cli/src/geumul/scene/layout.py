# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""Where a layout's objects go (``layouts`` in a scene; ``geumul layout``).

A layout places copies of one thing, ``of``: an object in the scene, copied, or a
model file. The floor is x–z (scenes are +y up) and a thing's front is +z, as in
glTF, so turning one to face a point is a turn about y.

- ``rows``: row A's middle is ``at``; the rows go back from what they face, each
  ``rowPitch`` behind the last. Seat 1 is on the left as you sit.
- ``arc``: rows as above, curved round a point toward ``facing``, ``radius`` from
  row A's middle (by default, as far as ``facing`` is). Seats are ``seatPitch``
  apart along the curve.
- ``grid``: rows and columns round ``at``; row A is the front, toward ``facing``,
  or +z when it faces nothing. Column 1 is on the left.
- ``along-path``: one every ``pitch`` along ``path``, measured along it, from its
  first point; heights follow the path.
- ``scatter``: ``copies`` of it over an ``area`` (width in x, depth in z) round
  ``at``, none closer than ``spacing`` to another. Where each lands comes from
  ``seed``: the same seed places the same. When the area fills up first, fewer
  are placed.

An aisle after seat (or column) k adds ``aisleWidth`` between k and k + 1. With a
``facing``, rows and a grid all face the same way, toward it from ``at``, as straight
rows do: turned on its own, a seat at the end of a long row near the stage would
swing into its neighbor. An arc's each face the middle of its curve, which is how
it curves round what it faces. Along a path or scattered, each is turned toward
it on its own.

Positions are worked out in metres from the scene as read (validate.py), and
written in the file's own units, each placed object carrying ``meta.layout`` and
its row and seat (or its n), which is how a layout run again finds its own.
"""

from __future__ import annotations

import copy
import math
import random
from dataclasses import dataclass, field
from typing import Any

from geumul.scene.units import LENGTH_UNITS


class LayoutError(ValueError):
    """A layout that can't be placed as it stands."""


@dataclass
class Spot:
    """One place a layout puts a copy."""

    name: str
    row: str
    #: The seat's number, or in a grid the column's; along a path or scattered, its n.
    seat: int
    #: 1, 2, … over the whole layout, row by row.
    n: int
    #: Metres.
    at: list[float]
    #: Degrees about +y that turn +z (the front) toward what it faces; None faces as ``of`` does.
    yaw: float | None


@dataclass
class Plan:
    """What placing a layout changes in the scene: objects by name, as written."""

    spots: list[Spot]
    #: Every placed object, as it will be written, by name.
    objects: dict[str, dict[str, Any]]
    #: Names of objects that aren't in the scene yet.
    added: list[str] = field(default_factory=list)
    #: Names of the layout's objects that are written again: moved or changed since it last ran.
    changed: list[str] = field(default_factory=list)
    #: The layout's objects that it no longer places, by name.
    removed: list[str] = field(default_factory=list)
    unchanged: int = 0
    #: How many the rule places, before any are left out.
    total: int = 0
    #: Copies left out, by name: what each would hit (web/src/checks/layout.ts's Hit).
    skipped: dict[str, list[dict[str, Any]]] = field(default_factory=dict)


def row_letter(i: int) -> str:
    """0 → A, 25 → Z, 26 → AA, as rows are lettered."""
    out = ""
    i += 1
    while i:
        i, r = divmod(i - 1, 26)
        out = chr(65 + r) + out
    return out


def stem(of: str) -> str:
    """What a layout's {of} says: an object's name, or a model file's without its folder or ending."""
    base = of.replace("\\", "/").rsplit("/", 1)[-1]
    return base.split(".", 1)[0] if "/" in of or "." in base else of


def _flat(v: list[float]) -> tuple[float, float]:
    """A direction on the floor, x and z, of length 1."""
    x, z = v[0], v[2]
    n = math.hypot(x, z)
    if n == 0:
        raise LayoutError("at and facing are the same point on the floor")
    return x / n, z / n


def _yaw(frm: list[float], to: list[float]) -> float:
    """Degrees about +y that turn +z toward ``to``, seen from ``frm``."""
    return math.degrees(math.atan2(to[0] - frm[0], to[2] - frm[2]))


def _across(layout: dict[str, Any]) -> list[float]:
    """Each seat's (or column's) distance from the first, aisles counted."""
    grid = layout["kind"] == "grid"
    count = layout["columns" if grid else "seats"]
    pitch = layout["columnPitch" if grid else "seatPitch"]
    aisles = layout.get("aisles", [])
    width = layout.get("aisleWidth", 0)
    return [s * pitch + width * sum(1 for a in aisles if a <= s) for s in range(count)]


def facing_point(layout: dict[str, Any], scene: dict[str, Any]) -> list[float] | None:
    f = layout.get("facing")
    if isinstance(f, str):
        return list(scene["objects"][f]["at"])
    return list(f) if f is not None else None


#: Tries for each copy a scatter places, before the area counts as full.
TRIES = 30


def _label(layout: dict[str, Any], n: int) -> str:
    return layout["names"].replace("{of}", stem(layout["of"])).replace("{n}", str(n))


def _loose(layout: dict[str, Any], target: list[float] | None) -> list[Spot]:
    """An along-path or scatter layout's spots, each turned toward ``target`` on its own."""
    points = _along(layout) if layout["kind"] == "along-path" else _scatter(layout)
    return [
        Spot(_label(layout, n), "", n, n, p, _yaw(p, target) if target is not None else None)
        for n, p in enumerate(points, start=1)
    ]


def _along(layout: dict[str, Any]) -> list[list[float]]:
    pts: list[list[float]] = [list(p) for p in layout["path"]]
    pitch = layout["pitch"]
    out: list[list[float]] = []
    walked = 0.0  # how far along the path the segment starts
    want = 0.0  # where the next copy goes, along the path
    for a, b in zip(pts, pts[1:], strict=False):
        seg = math.dist(a, b)
        while want <= walked + seg + 1e-9:
            t = (want - walked) / seg if seg else 0.0
            out.append([a[k] + (b[k] - a[k]) * min(t, 1.0) for k in range(3)])
            want += pitch
        walked += seg
    return out


def _scatter(layout: dict[str, Any]) -> list[list[float]]:
    """Points over the area, none closer than ``spacing``: tried at random from ``seed``,
    each kept when it's far enough from those before."""
    rng = random.Random(layout["seed"])
    at, (w, d) = layout["at"], layout["area"]
    gap, want = layout["spacing"], layout["copies"]
    cells: dict[tuple[int, int], list[list[float]]] = {}
    out: list[list[float]] = []
    for _ in range(want * TRIES):
        if len(out) == want:
            break
        p = [at[0] + (rng.random() - 0.5) * w, at[1], at[2] + (rng.random() - 0.5) * d]
        cx, cz = math.floor(p[0] / gap), math.floor(p[2] / gap)
        near = (q for i in (-1, 0, 1) for j in (-1, 0, 1) for q in cells.get((cx + i, cz + j), ()))  # fmt: skip
        if any(math.hypot(q[0] - p[0], q[2] - p[2]) < gap for q in near):
            continue
        cells.setdefault((cx, cz), []).append(p)
        out.append(p)
    return out


def spots(name: str, layout: dict[str, Any], scene: dict[str, Any]) -> list[Spot]:
    """Where each copy goes: row by row from the front, along the path, or scattered."""
    target = facing_point(layout, scene)
    kind = layout["kind"]
    if kind in ("along-path", "scatter"):
        return _loose(layout, target)
    at = list(layout["at"])
    if target is not None:
        dx, dz = _flat([target[0] - at[0], 0, target[2] - at[2]])
    else:
        dx, dz = 0.0, 1.0
    left = (dz, -dx)  # up × forward
    offsets = _across(layout)
    mid = offsets[-1] / 2
    rows = layout["rows"]
    pitch = layout["rowPitch"]
    of = stem(layout["of"])
    out: list[Spot] = []
    for r in range(rows):
        letter = row_letter(r)
        for s, off in enumerate(offsets, start=1):
            side = mid - off  # how far left of the row's middle
            if kind == "arc":
                assert target is not None  # an arc always faces something (validate.py)
                radius0 = layout.get("radius") or math.hypot(target[0] - at[0], target[2] - at[2])
                radius = radius0 + r * pitch
                centre = (at[0] + dx * radius0, at[2] + dz * radius0)
                phi = side / radius
                x = centre[0] - dx * radius * math.cos(phi) + left[0] * radius * math.sin(phi)
                z = centre[1] - dz * radius * math.cos(phi) + left[1] * radius * math.sin(phi)
            else:
                back = r * pitch if kind != "grid" else (r - (rows - 1) / 2) * pitch
                x = at[0] - dx * back + left[0] * side
                z = at[2] - dz * back + left[1] * side
            p = [x, at[1], z]
            n = len(out) + 1
            label = (
                layout["names"]
                .replace("{of}", of)
                .replace("{row}", letter)
                .replace("{seat}", str(s))
                .replace("{column}", str(s))
                .replace("{n}", str(n))
            )
            if target is None:
                yaw = None
            elif kind == "arc":
                yaw = _yaw(p, [centre[0], 0, centre[1]])
            else:
                yaw = _yaw(at, target)
            out.append(Spot(label, letter, s, n, p, yaw))
    return out


def _clean(x: float) -> float | int:
    """A number as a file holds it: rounded to a ten-thousandth, -0 as 0, whole as whole."""
    x = round(x, 4) + 0.0
    return int(x) if x.is_integer() else x


def _turn(degrees: float) -> float | int:
    """A turn between -180 and 180, to a thousandth of a degree."""
    d = round((degrees + 180) % 360 - 180, 3)
    return _clean(180.0 if d == -180 else d)


def _same(a: Any, b: Any) -> bool:
    if isinstance(a, dict) and isinstance(b, dict):
        return set(a) == set(b) and all(_same(a[k], b[k]) for k in a)
    if isinstance(a, list) and isinstance(b, list):
        return len(a) == len(b) and all(_same(x, y) for x, y in zip(a, b, strict=True))
    if isinstance(a, (int, float)) and isinstance(b, (int, float)) and not isinstance(a, bool):
        return math.isclose(a, b, rel_tol=1e-9, abs_tol=1e-6)
    return a == b


def _objects(raw: dict[str, Any]) -> dict[str, Any]:
    o = raw.get("objects")
    return o if isinstance(o, dict) else {}


def ours(raw: dict[str, Any], name: str) -> list[str]:
    """The objects a layout placed, by its name in their meta."""
    return [
        k
        for k, o in _objects(raw).items()
        if isinstance(o, dict)
        and isinstance(o.get("meta"), dict)
        and o["meta"].get("layout") == name
    ]


def plan(name: str, raw: dict[str, Any], scene: dict[str, Any]) -> Plan:
    """What running the layout ``name`` writes: the scene as written (``raw``) and as read."""
    layout = scene["layouts"][name]
    objects = _objects(raw)
    unit = LENGTH_UNITS[scene["units"]]
    of = layout["of"]
    template = copy.deepcopy(objects[of]) if of in scene["objects"] else {"source": of}
    written = template.get("rotate")
    turned: list[Any] = list(written) if isinstance(written, list) else [0, 0, 0]
    for k in ("at", "rotate", "group", "visible", "meta"):
        template.pop(k, None)
    meta = scene["objects"][of].get("meta", {}) if of in scene["objects"] else {}
    mine = set(ours(raw, name))
    found = spots(name, layout, scene)
    total = layout["copies"] if layout["kind"] == "scatter" else len(found)
    p = Plan(found, {}, total=total)
    for s in found:
        if s.name in p.objects:
            raise LayoutError(f"names two objects {s.name}; give names a {{n}}, or {{row}} and {{seat}}")  # fmt: skip
        if s.name == of or (s.name in objects and s.name not in mine):
            raise LayoutError(f"{s.name} is already an object in the scene, not one {name} placed; change names")  # fmt: skip
        obj = dict(template)
        obj["at"] = [_clean(x / unit) for x in s.at]
        if s.yaw is not None:
            obj["rotate"] = [turned[0], _turn(s.yaw + turned[1]), turned[2]]
        elif "rotate" in objects.get(of, {}):
            obj["rotate"] = list(turned)
        obj["group"] = layout["group"]
        obj["meta"] = {**copy.deepcopy(meta), "layout": name, **where(layout, s)}
        p.objects[s.name] = obj
        if s.name not in objects:
            p.added.append(s.name)
        elif _same(objects[s.name], obj):
            p.unchanged += 1
        else:
            p.changed.append(s.name)
    p.removed = [k for k in objects if k in mine and k not in p.objects]
    return p


def where(layout: dict[str, Any], s: Spot) -> dict[str, Any]:
    """Where a copy is in its layout, as its meta and ``--json`` say: row and seat (or column),
    or its n."""
    if layout["kind"] in ("along-path", "scatter"):
        return {"n": s.n}
    return {"row": s.row, "column" if layout["kind"] == "grid" else "seat": s.seat}


def with_copies(raw: dict[str, Any], name: str, p: Plan) -> dict[str, Any]:
    """The scene as written with the layout's copies as the plan places them, and its old ones
    gone: what its collisions are tried on (web/src/checks/layout.ts)."""
    old = set(ours(raw, name))
    objects = {k: v for k, v in _objects(raw).items() if k not in old}
    return {**raw, "objects": {**objects, **p.objects}}


def leave_out(p: Plan, raw: dict[str, Any], skipped: dict[str, list[dict[str, Any]]]) -> None:
    """Takes copies that don't fit out of the plan: one it placed before is removed."""
    objects = _objects(raw)
    skipped = {s.name: skipped[s.name] for s in p.spots if s.name in skipped}  # in seat order
    for k in skipped:
        if k not in p.objects:
            continue
        del p.objects[k]
        if k in p.added:
            p.added.remove(k)
        elif k in p.changed:
            p.changed.remove(k)
            p.removed.append(k)
        elif k in objects:
            p.unchanged -= 1
            p.removed.append(k)
    p.spots = [s for s in p.spots if s.name in p.objects]
    p.skipped = {k: v for k, v in skipped.items() if k not in p.objects}
