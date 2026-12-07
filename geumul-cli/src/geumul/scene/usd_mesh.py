"""Shapes as meshes: the one builder of a box, sphere, cylinder, cone, capsule, plane and
torus as points, faces, normals and texture coordinates, with three.js's segments, so
every mesh geumul makes of a shape is the one the studio draws (web/src/studio/scene-view.ts).

Three places use it: the scene writer's torus (USD has no torus prim, scene/usd.py),
`export --usdz`'s shapes (some tools draw only meshes, scene/usd_export.py), and USD's
shape prims (Cube, Sphere, Cylinder, Cone, Capsule, Plane) turned to meshes for three's
USDLoader when the server flattens a USD for the browser (assets/display.usd_display), with
`inspect` counting their triangles from the same meshes (scene/meshes.read_usd).

Every face winds counterclockwise seen from outside, as USD's default orientation wants.
"""

from __future__ import annotations

import math
from dataclasses import dataclass, field
from typing import Any

SHAPES = ("Cube", "Sphere", "Cylinder", "Cone", "Capsule", "Plane")
#: three.js's segments, as the studio builds each shape: around the axis, and pole to pole.
AROUND = 48
ROWS = 24
#: A torus's rings around its tube, and segments along it (three's TorusGeometry(r, t, 24, 64)).
TORUS = (24, 64)

Vec = tuple[float, float, float]
#: points, face sizes, and their indices: a mesh as USD writes it.
Mesh = tuple[list[Vec], list[int], list[int]]


@dataclass
class Geometry:
    points: list[Vec]
    counts: list[int]
    indices: list[int]
    #: One per point.
    normals: list[Vec]
    #: One per point, where the shape has a natural unwrap (the torus); else empty.
    st: list[tuple[float, float]] = field(default_factory=list)

    @property
    def extent(self) -> tuple[Vec, Vec]:
        xs, ys, zs = zip(*self.points, strict=True)
        return (min(xs), min(ys), min(zs)), (max(xs), max(ys), max(zs))

    def mesh(self) -> Mesh:
        return self.points, self.counts, self.indices


def _unit(v: Vec) -> Vec:
    n = math.sqrt(v[0] * v[0] + v[1] * v[1] + v[2] * v[2]) or 1.0
    return (v[0] / n, v[1] / n, v[2] / n)


class _Build:
    """Points with their normals, and faces turned to face out (by their points' normals)."""

    def __init__(self) -> None:
        self.points: list[Vec] = []
        self.normals: list[Vec] = []
        self.counts: list[int] = []
        self.indices: list[int] = []

    def point(self, p: Vec, n: Vec) -> int:
        self.points.append(p)
        self.normals.append(_unit(n))
        return len(self.points) - 1

    def face(self, q: list[int]) -> None:
        # drop a point repeated (a pole's quad is a triangle)
        q = [i for k, i in enumerate(q) if self.points[i] != self.points[q[k - 1]]]
        if len(q) < 3:
            return
        a, b, c = (self.points[i] for i in q[:3])
        e1 = (b[0] - a[0], b[1] - a[1], b[2] - a[2])
        e2 = (c[0] - a[0], c[1] - a[1], c[2] - a[2])
        turn = (e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0])  # fmt: skip
        out = [sum(self.normals[i][k] for i in q) for k in range(3)]
        if turn[0] * out[0] + turn[1] * out[1] + turn[2] * out[2] < 0:
            q = list(reversed(q))
        self.counts.append(len(q))
        self.indices += q

    def done(self, st: list[tuple[float, float]] | None = None) -> Geometry:
        return Geometry(self.points, self.counts, self.indices, self.normals, st or [])


def _lathe(g: _Build, profile: list[tuple[float, float, float, float]], around: int = AROUND) -> None:  # fmt: skip
    """A surface turned about Y: ``profile`` is (radius, y, the normal's radius part, its y),
    end to end; each ring has its own points, so its normals are its own."""
    rows = []
    for r, y, nr, ny in profile:
        row = []
        for i in range(around + 1):
            a = 2 * math.pi * i / around
            s, c = math.sin(a), math.cos(a)
            row.append(g.point((r * s, y, r * c), (nr * s, ny, nr * c)))
        rows.append(row)
    for lo, hi in zip(rows, rows[1:], strict=False):
        for i in range(around):
            g.face([lo[i], lo[i + 1], hi[i + 1], hi[i]])


def _cap(g: _Build, r: float, y: float, up: float, around: int = AROUND) -> None:
    mid = g.point((0.0, y, 0.0), (0.0, up, 0.0))
    ring = [
        g.point(
            (r * math.sin(2 * math.pi * i / around), y, r * math.cos(2 * math.pi * i / around)),
            (0.0, up, 0.0),
        )  # fmt: skip
        for i in range(around)
    ]
    for i in range(around):
        g.face([mid, ring[i], ring[(i + 1) % around]])


def _arc(r: float, y0: float, start: float, end: float, n: int) -> list[tuple[float, float, float, float]]:  # fmt: skip
    """Points on a circle's arc in the profile plane, centre (0, y0), with their normals."""
    out = []
    for k in range(n + 1):
        t = start + (end - start) * k / n
        c = math.cos(t)
        c = 0.0 if abs(c) < 1e-12 else c  # a pole: one point, not a ring of near-ones
        out.append((r * c, y0 + r * math.sin(t), c, math.sin(t)))
    return out


def box(x: float, y: float, z: float) -> Geometry:
    g = _Build()
    size = (x, y, z)
    for axis in range(3):
        for sign in (-1.0, 1.0):
            n: Vec = (
                sign if axis == 0 else 0.0,
                sign if axis == 1 else 0.0,
                sign if axis == 2 else 0.0,
            )
            a, b = [i for i in range(3) if i != axis]
            corners = []
            for u, v in ((-1, -1), (1, -1), (1, 1), (-1, 1)):
                p = [0.0, 0.0, 0.0]
                p[axis], p[a], p[b] = sign * size[axis] / 2, u * size[a] / 2, v * size[b] / 2
                corners.append(g.point((p[0], p[1], p[2]), n))
            g.face(corners)
    return g.done()


def sphere(r: float) -> Geometry:
    g = _Build()
    _lathe(g, _arc(r, 0.0, -math.pi / 2, math.pi / 2, ROWS))
    return g.done()


def cylinder(r: float, height: float, top: float | None = None) -> Geometry:
    """A cylinder, or a cone with ``top`` 0, ``height`` tall about the origin, capped."""
    g = _Build()
    top = r if top is None else top
    h = height / 2
    slope = math.hypot(height, r - top) or 1.0
    nr, ny = height / slope, (r - top) / slope
    _lathe(g, [(r, -h, nr, ny), (top, h, nr, ny)])
    _cap(g, r, -h, -1.0)
    if top > 0:
        _cap(g, top, h, 1.0)
    return g.done()


def capsule(r: float, height: float) -> Geometry:
    """USD's Capsule: a cylinder ``height`` long with a half sphere of ``r`` on each end."""
    g = _Build()
    h, half = height / 2, ROWS // 2
    _lathe(g, _arc(r, -h, -math.pi / 2, 0, half) + _arc(r, h, 0, math.pi / 2, half))
    return g.done()


def plane(width: float, length: float) -> Geometry:
    """Flat on y = 0, facing up."""
    g = _Build()
    w, d = width / 2, length / 2
    up = (0.0, 1.0, 0.0)
    g.face([g.point((-w, 0.0, -d), up), g.point((w, 0.0, -d), up), g.point((w, 0.0, d), up), g.point((-w, 0.0, d), up)])  # fmt: skip
    return g.done()


def torus(radius: float, tube: float) -> Geometry:
    """A ring of ``radius`` around +Z, its tube ``tube`` thick, as three's TorusGeometry builds
    it: quads, each one of three's triangle pairs, with texture coordinates."""
    radial, tubular = TORUS
    g = _Build()
    st = []
    for j in range(radial + 1):
        v = j / radial * 2 * math.pi
        for i in range(tubular + 1):
            u = i / tubular * 2 * math.pi
            x = (radius + tube * math.cos(v)) * math.cos(u)
            y = (radius + tube * math.cos(v)) * math.sin(u)
            z = tube * math.sin(v)
            cx, cy = radius * math.cos(u), radius * math.sin(u)
            g.point((x, y, z), (x - cx, y - cy, z))
            st.append((i / tubular, j / radial))
    for j in range(1, radial + 1):
        for i in range(1, tubular + 1):
            a = (tubular + 1) * j + i - 1
            b = (tubular + 1) * (j - 1) + i - 1
            c = (tubular + 1) * (j - 1) + i
            d = (tubular + 1) * j + i
            g.face([a, b, c, d])
    return g.done(st)


def torus_of(points: list[Vec], counts: list[int]) -> tuple[float, float] | None:
    """The radius and tube of a mesh that is ``torus``'s, as the writer wrote it, though a tool
    dropped the attributes that say so; None for any other mesh."""
    radial, tubular = TORUS
    if len(counts) != radial * tubular or len(points) != (radial + 1) * (tubular + 1):
        return None
    tube = max(p[2] for p in points)
    radius = max(p[0] for p in points) - tube
    if not (radius > 0 and tube > 0):
        return None
    ours = torus(radius, tube).points
    near = 1e-4 * (radius + tube)
    if all(abs(a - b) <= near for p, q in zip(points, ours, strict=True) for a, b in zip(p, q, strict=True)):  # fmt: skip
        return radius, tube
    return None


def _turned(geo: Geometry, axis: str) -> Geometry:
    """Made around Y, turned to go around ``axis`` (a rotation: handedness and winding stay)."""
    if axis == "X":
        f = lambda v: (v[1], -v[0], v[2])  # noqa: E731
    elif axis == "Z":
        f = lambda v: (v[0], -v[2], v[1])  # noqa: E731
    else:
        return geo
    return Geometry([f(p) for p in geo.points], geo.counts, geo.indices, [f(n) for n in geo.normals], geo.st)  # fmt: skip


def _get(prim: Any, name: str, default: Any) -> Any:
    a = prim.GetAttribute(name)
    v = a.Get() if a else None
    return default if v is None else v


def prim_geometry(prim: Any) -> Geometry | None:
    """A USD shape prim's mesh, in its own space; None for a prim that isn't a shape."""
    t = prim.GetTypeName()
    axis = str(_get(prim, "axis", "Z"))
    if t == "Cube":
        s = float(_get(prim, "size", 2.0))
        return box(s, s, s)
    if t == "Sphere":
        return sphere(float(_get(prim, "radius", 1.0)))
    if t in ("Cylinder", "Cone", "Capsule"):
        r, h = float(_get(prim, "radius", 1.0)), float(_get(prim, "height", 2.0))
        made = capsule(r, h) if t == "Capsule" else cylinder(r, h, 0.0 if t == "Cone" else None)
        return _turned(made, axis)
    if t == "Plane":
        # around Y it lies flat, facing up; a Plane's axis is the way it faces. USD lays width
        # along X for axes Y and Z but along Z for X, and turning to X takes our X to Y.
        w, length = float(_get(prim, "width", 2.0)), float(_get(prim, "length", 2.0))
        return _turned(plane(length, w) if axis == "X" else plane(w, length), axis)
    return None


def shape_mesh(prim: Any) -> Mesh | None:
    """A USD shape prim's points, face sizes and indices; None for a prim that isn't a shape."""
    geo = prim_geometry(prim)
    return geo.mesh() if geo else None


def triangles(counts: list[int]) -> int:
    return sum(max(n - 2, 0) for n in counts)


def mesh_shapes(stage: Any) -> int:
    """Turns each shape prim on the stage into a Mesh with the same transform and look.
    Returns how many it turned."""
    from geumul.scene.usd import _pxr

    Gf, _, _, UsdGeom, _, _ = _pxr()
    done = 0
    for prim in list(stage.Traverse()):
        geo = prim_geometry(prim) if prim.GetTypeName() in SHAPES else None
        if geo is None:
            continue
        prim.SetTypeName("Mesh")
        mesh = UsdGeom.Mesh(prim)
        mesh.CreatePointsAttr([Gf.Vec3f(*p) for p in geo.points])
        mesh.CreateFaceVertexCountsAttr(geo.counts)
        mesh.CreateFaceVertexIndicesAttr(geo.indices)
        mesh.CreateNormalsAttr([Gf.Vec3f(*n) for n in geo.normals])
        mesh.SetNormalsInterpolation(UsdGeom.Tokens.vertex)
        mesh.CreateSubdivisionSchemeAttr(UsdGeom.Tokens.none)
        mesh.CreateExtentAttr([Gf.Vec3f(*v) for v in geo.extent])
        for name in ("size", "radius", "height", "axis", "width", "length"):
            if prim.HasAttribute(name):
                prim.RemoveProperty(name)
        done += 1
    return done
