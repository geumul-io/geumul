# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""One builder of shapes as meshes (0.1.4 step 8b): the writer's torus, `export --usdz`'s
shapes and USD shape prims for the browser and `inspect` are the same meshes, with the
studio's segments, closed and wound to face out."""

from __future__ import annotations

import math

import pytest

from geumul.scene import usd_mesh
from geumul.scene.usd_mesh import Geometry


def volume(g: Geometry) -> float:
    """The signed volume a closed mesh holds: positive when every face winds counterclockwise
    seen from outside, as USD's default orientation has it."""
    total, at = 0.0, 0
    for n in g.counts:
        q = g.indices[at : at + n]
        at += n
        a = g.points[q[0]]
        for i in range(1, n - 1):
            b, c = g.points[q[i]], g.points[q[i + 1]]
            total += (
                a[0] * (b[1] * c[2] - b[2] * c[1])
                - a[1] * (b[0] * c[2] - b[2] * c[0])
                + a[2] * (b[0] * c[1] - b[1] * c[0])
            ) / 6
    return total


@pytest.mark.parametrize(
    ("geo", "want"),
    [
        (usd_mesh.box(2, 3, 4), 24.0),
        (usd_mesh.sphere(1.5), 4 / 3 * math.pi * 1.5**3),
        (usd_mesh.cylinder(1, 2), math.pi * 2),
        (usd_mesh.cylinder(1, 3, 0.0), math.pi * 1),
        (usd_mesh.capsule(0.5, 2), math.pi * 0.25 * 2 + 4 / 3 * math.pi * 0.125),
        (usd_mesh.torus(1, 0.25), 2 * math.pi**2 * 1 * 0.25**2),
    ],
    ids=["box", "sphere", "cylinder", "cone", "capsule", "torus"],
)
def test_each_closed_shape_faces_out_and_holds_its_volume(geo: Geometry, want: float) -> None:
    got = volume(geo)
    assert got > 0  # wound to face out
    assert got == pytest.approx(want, rel=0.02)  # the studio's segments, close to the true shape
    assert len(geo.normals) == len(geo.points)
    assert sum(geo.counts) == len(geo.indices)
    assert all(abs(math.hypot(*n) - 1) < 1e-9 for n in geo.normals)


class Prim:
    def __init__(self, kind: str, **attrs: object) -> None:
        self.kind, self.attrs = kind, attrs

    def GetTypeName(self) -> str:  # noqa: N802 - pxr's names
        return self.kind

    def GetAttribute(self, name: str) -> object:  # noqa: N802
        v = self.attrs.get(name)

        class A:
            def __bool__(self) -> bool:
                return v is not None

            def Get(self) -> object:  # noqa: N802
                return v

        return A()


def test_a_turned_shape_still_faces_out() -> None:
    for axis in ("X", "Y", "Z"):
        for kind in ("Cylinder", "Cone", "Capsule"):
            geo = usd_mesh.prim_geometry(Prim(kind, radius=1.0, height=2.0, axis=axis))
            assert geo is not None and volume(geo) > 0, (kind, axis)
        flat = usd_mesh.prim_geometry(Prim("Plane", width=2.0, length=2.0, axis=axis))
        assert flat is not None
        # a plane faces its axis
        assert flat.normals[0] == pytest.approx({"X": (1, 0, 0), "Y": (0, 1, 0), "Z": (0, 0, 1)}[axis])  # fmt: skip


@pytest.mark.parametrize(
    ("axis", "size"),
    # USD's Plane: width along X and length along Y for axis Z; X and Z for Y; Z and Y for X
    [("X", (0, 2, 4)), ("Y", (4, 0, 2)), ("Z", (4, 2, 0))],
)
def test_a_plane_lays_its_width_and_length_where_usd_does(axis: str, size: tuple) -> None:
    geo = usd_mesh.prim_geometry(Prim("Plane", width=4.0, length=2.0, axis=axis))
    assert geo is not None
    lo, hi = geo.extent
    assert tuple(round(h - lo_, 9) for h, lo_ in zip(hi, lo, strict=True)) == size


def test_a_pole_is_triangles_not_quads_with_a_point_twice() -> None:
    s = usd_mesh.sphere(1)
    at = 0
    for n in s.counts:
        q = s.indices[at : at + n]
        at += n
        assert len({s.points[i] for i in q}) == n
    # the studio's 48 by 24: two rows of triangles at the poles, quads between
    assert s.counts.count(3) == 2 * usd_mesh.AROUND
    assert s.counts.count(4) == (usd_mesh.ROWS - 2) * usd_mesh.AROUND


@pytest.mark.parametrize(
    ("geo", "lo", "hi"),
    [
        (usd_mesh.box(2, 4, 6), (-1, -2, -3), (1, 2, 3)),
        (usd_mesh.sphere(1), (-1, -1, -1), (1, 1, 1)),
        (usd_mesh.cylinder(1, 2), (-1, -1, -1), (1, 1, 1)),
        (usd_mesh.cylinder(1, 2, 0.0), (-1, -1, -1), (1, 1, 1)),
        (usd_mesh.plane(4, 2), (-2, 0, -1), (2, 0, 1)),
        (usd_mesh.torus(1, 0.25), (-1.25, -1.25, -0.25), (1.25, 1.25, 0.25)),
    ],
    ids=["box", "sphere", "cylinder", "cone", "plane", "torus"],
)
def test_a_shape_is_the_size_three_draws_it(geo: Geometry, lo: tuple, hi: tuple) -> None:
    for axis in range(3):
        assert min(p[axis] for p in geo.points) == pytest.approx(lo[axis], abs=1e-6)
        assert max(p[axis] for p in geo.points) == pytest.approx(hi[axis], abs=1e-6)
    assert max(geo.indices) < len(geo.points)


def test_reading_a_scene_leaves_its_models_payloads_unloaded(project, geumul, monkeypatch) -> None:
    """A scene is the prims geumul writes; another tool's model often keeps its geometry in a
    payload, which reading the scene needn't load."""
    from geumul.scene import usd

    (project / "models").mkdir()
    (project / "models/kit_geo.usda").write_text(
        '#usda 1.0\ndef Xform "Root" { def Cube "Box" { double size = 1 } }\n'
    )
    (project / "models/kit.usda").write_text(
        '#usda 1.0\n(\n    defaultPrim = "Root"\n)\n'
        'def Xform "Root" (\n    payload = @./kit_geo.usda@</Root>\n)\n{\n}\n'
    )
    code, _, err = geumul("open", "models/kit.usda")
    assert code == 0, err
    loaded: list[int] = []
    loadable: list[int] = []
    real = usd.read_stage

    def seen(stage):
        loaded.append(len(stage.GetLoadSet()))
        loadable.append(len(stage.FindLoadable()))
        return real(stage)

    monkeypatch.setattr(usd, "read_stage", seen)
    raw = usd.read(project / "scenes/kit.scene.usda")
    assert raw["objects"]["kit"]["source"] == "models/kit.usda"
    assert max(loadable) >= 1  # the model's payload is there to load
    assert loaded == [0] * len(loaded)  # and reading the scene didn't
