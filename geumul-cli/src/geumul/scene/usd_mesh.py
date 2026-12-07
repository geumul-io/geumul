# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""USD's shape prims (Cube, Sphere, Cylinder, Cone, Capsule, Plane) as meshes.

three.js's USDLoader draws only Mesh prims, so the server turns shapes into meshes when it
flattens a USD for the browser (assets/display.usd_display), and `inspect` counts their
triangles from the same meshes (scene/meshes.read_usd), so both agree.
"""

from __future__ import annotations

import math
from typing import Any

SHAPES = ("Cube", "Sphere", "Cylinder", "Cone", "Capsule", "Plane")
#: Around the axis, and from pole to pole of a sphere.
SEGMENTS = 32
RINGS = 16

Mesh = tuple[list[tuple[float, float, float]], list[int], list[int]]


def _get(prim: Any, name: str, default: Any) -> Any:
    a = prim.GetAttribute(name)
    v = a.Get() if a else None
    return default if v is None else v


def _axis(points: list[tuple[float, float, float]], axis: str) -> list[tuple[float, float, float]]:
    """Points made around Y, turned to go around ``axis``."""
    if axis == "X":
        return [(y, -x, z) for x, y, z in points]
    if axis == "Z":
        return [(x, -z, y) for x, y, z in points]
    return points


def _revolve(profile: list[tuple[float, float]], axis: str) -> Mesh:
    """A profile of (radius, height) points, bottom to top, turned around the axis."""
    points: list[tuple[float, float, float]] = []
    counts: list[int] = []
    indices: list[int] = []
    rows = []
    for r, h in profile:
        if r <= 1e-9:
            rows.append([len(points)])
            points.append((0.0, h, 0.0))
            continue
        rows.append(list(range(len(points), len(points) + SEGMENTS)))
        for i in range(SEGMENTS):
            a = 2 * math.pi * i / SEGMENTS
            points.append((r * math.cos(a), h, -r * math.sin(a)))
    for lo, hi in zip(rows, rows[1:], strict=False):
        for i in range(SEGMENTS):
            j = (i + 1) % SEGMENTS
            if len(lo) == 1 and len(hi) == 1:
                continue
            if len(lo) == 1:
                counts.append(3)
                indices += [lo[0], hi[j], hi[i]]
            elif len(hi) == 1:
                counts.append(3)
                indices += [lo[i], lo[j], hi[0]]
            else:
                counts.append(4)
                indices += [lo[i], lo[j], hi[j], hi[i]]
    return _axis(points, axis), counts, indices


def _arc(r: float, center: float, start: float, end: float, n: int) -> list[tuple[float, float]]:
    return [
        (r * math.cos(t), center + r * math.sin(t))
        for t in (start + (end - start) * k / n for k in range(n + 1))
    ]


def shape_mesh(prim: Any) -> Mesh | None:
    """A shape prim's mesh, in its own space; None for a prim that isn't a shape."""
    t = prim.GetTypeName()
    axis = str(_get(prim, "axis", "Z"))
    if t == "Cube":
        s = float(_get(prim, "size", 2.0)) / 2
        p = [(x, y, z) for x in (-s, s) for y in (-s, s) for z in (-s, s)]
        faces = [[0, 1, 3, 2], [4, 6, 7, 5], [0, 4, 5, 1], [2, 3, 7, 6], [0, 2, 6, 4], [1, 5, 7, 3]]
        return p, [4] * 6, [i for f in faces for i in f]
    if t == "Sphere":
        r = float(_get(prim, "radius", 1.0))
        return _revolve(_arc(r, 0.0, -math.pi / 2, math.pi / 2, RINGS), "Y")
    if t in ("Cylinder", "Cone", "Capsule"):
        r = float(_get(prim, "radius", 1.0))
        h = float(_get(prim, "height", 2.0)) / 2
        if t == "Cylinder":
            profile = [(0.0, -h), (r, -h), (r, h), (0.0, h)]
        elif t == "Cone":
            profile = [(0.0, -h), (r, -h), (0.0, h)]
        else:
            half = RINGS // 2
            profile = _arc(r, -h, -math.pi / 2, 0, half) + _arc(r, h, 0, math.pi / 2, half)
        return _revolve(profile, axis)
    if t == "Plane":
        w = float(_get(prim, "width", 2.0)) / 2
        length = float(_get(prim, "length", 2.0)) / 2
        p = [(-w, 0.0, length), (w, 0.0, length), (w, 0.0, -length), (-w, 0.0, -length)]
        # around Y it lies flat, facing up; a Plane's axis is the way it faces
        return _axis(p, axis), [4], [0, 1, 2, 3]
    return None


def triangles(counts: list[int]) -> int:
    return sum(max(n - 2, 0) for n in counts)


def mesh_shapes(stage: Any) -> int:
    """Turns each shape prim on the stage into a Mesh with the same transform and look.
    Returns how many it turned."""
    from geumul.scene.usd import _pxr

    Gf, _, _, UsdGeom, _, _ = _pxr()
    done = 0
    for prim in list(stage.Traverse()):
        made = shape_mesh(prim) if prim.GetTypeName() in SHAPES else None
        if made is None:
            continue
        points, counts, indices = made
        prim.SetTypeName("Mesh")
        mesh = UsdGeom.Mesh(prim)
        mesh.CreatePointsAttr([Gf.Vec3f(*p) for p in points])
        mesh.CreateFaceVertexCountsAttr(counts)
        mesh.CreateFaceVertexIndicesAttr(indices)
        mesh.CreateSubdivisionSchemeAttr(UsdGeom.Tokens.none)
        lo = [min(p[i] for p in points) for i in range(3)]
        hi = [max(p[i] for p in points) for i in range(3)]
        mesh.CreateExtentAttr([Gf.Vec3f(*lo), Gf.Vec3f(*hi)])
        for name in ("size", "radius", "height", "axis", "width", "length"):
            if prim.HasAttribute(name):
                prim.RemoveProperty(name)
        done += 1
    return done
