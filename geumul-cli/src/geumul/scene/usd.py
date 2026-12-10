# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""Scenes as USD (0.1.4): a scene written as
``<name>.scene.usda`` plus its base layer ``<name>/base.usda``, read back as the
same dict a ``.scene.json`` parses to, so everything after reading (checking,
shots, the studio) is unchanged.

The layout, and why:

- ``base.usda`` holds the scene: ``/World`` with ``Objects``, ``Looks`` (materials),
  ``Lights``, ``Environment`` (a dome light) and ``Camera``. ``geumul set`` writes here.
- ``<name>.scene.usda`` references the base and holds only the variant sets
  ``shot`` and ``variant``. In USD a file's own values beat its variants, so if
  this file held plain values too, they would override every variant.
- Each part (an object, a light, a material, the camera, the environment, the
  rest of the scene on ``/World``) is a prim written with standard USD values that
  other tools read. Its ``customData`` holds ``geumul.written``: the part as the
  scene wrote it, as JSON. Reading takes it only when writing it again would give
  the values the prim has now; otherwise the part was changed elsewhere, and is
  read from its USD values.
- An object's ``meta`` is its prim's own ``customData``, every key but ``geumul``: what
  another USD tool shows and authors as the prim's data, and keeps on a save.

Needs Pixar's ``usd-core``, one of geumul's dependencies.
"""

from __future__ import annotations

import json
import math
import os
import re
from pathlib import Path
from typing import Any

from geumul.scene.paths import MISSING, get_at, set_at
from geumul.scene.paths import Path as KeyPath
from geumul.scene.units import LENGTH_UNITS, is_number, to_metres

SUFFIX = ".scene.usda"
#: Time codes per second for shots, written in the scene file.
TCPS = 24.0

#: Parts of a scene that are prims, by their section; anything else lives on /World.
SECTIONS = {"objects": "Objects", "materials": "Looks", "lights": "Lights"}
#: Sections that are variant sets in the scene file, not values in the base.
LAYERED = ("variants", "shots")
#: Sections of plain data, by their prim under /World: each entry is a Scope whose customData
#: holds its fields as written, which any USD tool shows and edits as the prim's data.
DATA = {"layouts": "Layouts", "checks": "Checks"}

PRIMITIVE_TYPES = {"box": "Cube", "sphere": "Sphere", "cylinder": "Cylinder", "cone": "Cone", "plane": "Plane", "torus": "Mesh"}  # fmt: skip


def _pxr() -> Any:
    try:
        import pxr  # noqa: F401
    except ImportError as e:  # pragma: no cover - the flag's own message
        raise RuntimeError("USD scenes need usd-core: pip install usd-core") from e
    from pxr import Gf, Sdf, Usd, UsdGeom, UsdLux, UsdShade

    return Gf, Sdf, Usd, UsdGeom, UsdLux, UsdShade


def base_path(scene_file: Path) -> Path:
    """``scenes/example.scene.usda`` → ``scenes/example/base.usda``."""
    name = scene_file.name[: -len(SUFFIX)]
    return scene_file.parent / name / "base.usda"


# ── values ───────────────────────────────────────────────────────────────────


def _dump(v: Any) -> str:
    return json.dumps(v, ensure_ascii=False, separators=(",", ":"))


def _length(v: Any, units: str) -> float:
    """A length as a number in the file's units ("44cm" in a cm scene → 44)."""
    if is_number(v):
        return float(v)
    m = to_metres(v, units)
    if isinstance(m, str):
        raise ValueError(m)
    return m / LENGTH_UNITS[units]


def _vec(v: Any, units: str | None = None, n: int = 3) -> tuple[float, ...]:
    if is_number(v):
        return (float(v),) * n
    if not isinstance(v, list):
        raise ValueError(f"expected {n} numbers")
    return tuple(_length(x, units) if units else float(x) for x in v)


def _srgb_to_linear(c: float) -> float:
    return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4


def _linear_to_srgb(c: float) -> float:
    c = min(max(c, 0.0), 1.0)
    return c * 12.92 if c <= 0.0031308 else 1.055 * c ** (1 / 2.4) - 0.055


def _hex_to_linear(h: str) -> tuple[float, float, float]:
    h = h.lstrip("#")
    if len(h) == 3:
        h = "".join(ch * 2 for ch in h)
    r, g, b = (int(h[i : i + 2], 16) / 255 for i in (0, 2, 4))
    return (_srgb_to_linear(r), _srgb_to_linear(g), _srgb_to_linear(b))


def _linear_to_hex(c: Any) -> str:
    return "#" + "".join(f"{round(_linear_to_srgb(float(x)) * 255):02x}" for x in c)


def _clean(x: float) -> float | int:
    """A float read from USD as the short number it was written as: float32 noise
    dropped (0.85000002 → 0.85), and whole numbers as ints."""
    for p in range(1, 18):
        y = float(f"{x:.{p}g}")
        if math.isclose(y, x, rel_tol=1e-6, abs_tol=1e-9):
            return int(y) if y.is_integer() and abs(y) < 2**53 else y
    return x


def _close(a: Any, b: Any) -> bool:
    """Two USD values the same, allowing for float32."""
    if isinstance(a, int | float) and isinstance(b, int | float) and not isinstance(a, bool):
        return math.isclose(float(a), float(b), rel_tol=1e-5, abs_tol=1e-6)
    if hasattr(a, "__len__") and hasattr(b, "__len__") and not isinstance(a, str):
        return len(a) == len(b) and all(_close(x, y) for x, y in zip(a, b, strict=True))
    return a == b


# ── light units ──────────────────────────────────────────────────────────────
#
# A scene's intensities are glTF's (KHR_lights_punctual): lux for a directional
# light, candela for a point or spot light. UsdLux's are luminance (nits), with
# `normalize` dividing by the light's size (usdLux/schema.usda, inputs:normalize):
#
# - DistantLight, normalize on: "intensity becomes ... the illuminance, expressed
#   in lux". So lux goes over as it is.
# - SphereLight, normalize on: luminance = intensity / 4πr². A sphere shows πr²
#   from any side, so it gives intensity / 4 candela, whatever its radius.
#
# geumul writes normalize on. A light from elsewhere may have it off, an exposure,
# or a size: gltf_intensity reads any of them.

#: UsdLux intensity per candela, for a normalized sphere light.
PER_CANDELA = 4.0


def usd_intensity(kind: Any, value: float) -> float:
    """A scene light's intensity (lux, or candela) as UsdLux's, normalize on."""
    return value * PER_CANDELA if kind in ("point", "spot") else value


def gltf_intensity(prim: Any, meters_per_unit: float) -> float:
    """A UsdLux light's intensity as glTF's: lux for a DistantLight, candela for a SphereLight."""

    def get(name: str, default: Any) -> Any:
        a = prim.GetAttribute(name)
        v = a.Get() if a and a.HasAuthoredValue() else None
        return default if v is None else v

    value = float(get("inputs:intensity", 1.0)) * 2 ** float(get("inputs:exposure", 0.0))
    normalize = bool(get("inputs:normalize", False))
    if prim.GetTypeName() == "DistantLight":
        if normalize:
            return value
        half = min(max(math.radians(float(get("inputs:angle", 0.53))) / 2, 0.0), math.pi)
        if half == 0:
            return value
        size = math.sin(half) ** 2 * math.pi
        return value * (size if half <= math.pi / 2 else 2 * math.pi - size)
    r = float(get("inputs:radius", 0.5)) * meters_per_unit
    if normalize:
        return value / PER_CANDELA
    return value * math.pi * r * r


def torus_mesh(radius: float, tube: float) -> dict[str, Any]:
    """A torus as a mesh, as the studio draws it (scene/usd_mesh.py's one builder): a ring of
    ``radius`` around +Z, its tube ``tube`` thick, in quads, with normals and texture coordinates."""
    from geumul.scene.usd_mesh import torus

    geo = torus(radius, tube)
    reach = radius + tube
    return {
        "points": geo.points,
        "normals": geo.normals,
        "st": geo.st,
        "counts": geo.counts,
        "indices": geo.indices,
        "extent": [(-reach, -reach, -tube), (reach, reach, tube)],
    }


_IDENT = re.compile(r"[A-Za-z_][A-Za-z0-9_]*")


def prim_name(name: str) -> str:
    """A scene name as a USD prim name: "Floor 2" → "Floor_2"."""
    if _IDENT.fullmatch(name):
        return name
    out = re.sub(r"[^A-Za-z0-9_]", "_", name)
    return out if _IDENT.fullmatch(out) else f"_{out}"


# ── writing ──────────────────────────────────────────────────────────────────


class Anchor:
    """A layer's place in a project: what its asset paths are relative to (its folder), and what
    a scene's own paths are (the project's top, or ./ from the scene file)."""

    def __init__(self, project: Path, scene_file: Path, layer_dir: Path) -> None:
        self.project, self.scene_file, self.layer_dir = project, scene_file, layer_dir

    def to_usd(self, ref: str) -> str:
        from geumul.scene.files import resolve_ref

        file = resolve_ref(self.project, self.scene_file, ref)
        if file is None:
            return ref
        rel = os.path.relpath(file, self.layer_dir).replace(os.sep, "/")
        return rel if rel.startswith("../") else f"./{rel}"

    def to_scene(self, file: str) -> str:
        """An absolute file as the scene names it: from the project's top."""
        rel = os.path.relpath(file, self.project).replace(os.sep, "/")
        return file if rel.startswith("../") else rel


def anchor_of(layer: Any, project: Path | None = None) -> Anchor | None:
    """The anchor of a scene's layer on disk: its scene file (``<name>.scene.usda``, or the one
    whose ``<name>/base.usda`` it is) and project (given, or found from it). None for a layer
    that isn't a file, or one outside any project."""
    real = getattr(layer, "realPath", "") if layer is not None else ""
    if not real:
        return None
    path = Path(real)
    scene = path.parent.parent / f"{path.parent.name}{SUFFIX}" if path.name == "base.usda" else path
    if project is None:
        from geumul.home import project_root

        project = project_root(scene.parent)
    return Anchor(project, scene, path.parent) if project is not None else None


def _asset_file(a: Any, anchor_dir: Path | None) -> str | None:
    """An asset attribute's file as an absolute path, from the layer it's written in (or
    ``anchor_dir``, for a layer in memory); None if it has no value."""
    v = a.Get()
    p = getattr(v, "path", None)
    if not p:
        return None
    if p.startswith(("./", "../")):
        stack = a.GetPropertyStack()
        real = stack[0].layer.realPath if stack else ""
        base = Path(real).parent if real else anchor_dir
        if base is not None:
            return os.path.normpath(os.path.join(base, p))
    return p


class Writer:
    """Writes a scene's parts into a stage, at its edit target (the base layer, a
    variant, or a time in a shot). ``context`` is the whole scene as written, for
    what a part depends on elsewhere (its units, a spot light's target)."""

    def __init__(
        self,
        stage: Any,
        context: dict[str, Any],
        time: float | None = None,
        project: Path | None = None,
        anchor: Anchor | None = None,
    ) -> None:
        self.Gf, self.Sdf, self.Usd, self.UsdGeom, self.UsdLux, self.UsdShade = _pxr()
        self.stage = stage
        self.ctx = context
        self.units = context.get("units", "m") if isinstance(context.get("units"), str) else "m"
        if self.units not in LENGTH_UNITS:
            self.units = "m"
        self.time = (
            self.Usd.TimeCode(time * TCPS) if time is not None else self.Usd.TimeCode.Default()
        )
        #: The scene's top-level keys in order, written on /World so reading gives them back in order.
        self.keys: list[str] | None = list(context) if isinstance(context, dict) else None
        #: The project's folder: a USD source is referenced from it (usd_foreign.write_model).
        self.project = project
        #: Where asset paths are written from: the layer being written (asset_path).
        self.anchor = anchor or anchor_of(stage.GetEditTarget().GetLayer(), project)

    def asset_path(self, ref: str) -> str:
        """A file the scene names, in its own form (from the project's top, or ./ from the scene
        file), as USD reads it: relative to the layer it's written in, so other tools find it."""
        return self.anchor.to_usd(ref) if self.anchor else ref

    # paths

    def object_path(self, name: str, obj: dict[str, Any] | None = None) -> str:
        from geumul.scene.validate import group_path

        group = (obj or {}).get("group")
        parts = group_path(group) if isinstance(group, str) else []
        return "/".join(["/World/Objects", *(prim_name(p) for p in parts if p), prim_name(name)])

    def part_path(self, section: str, name: str) -> str:
        if section == "objects":
            obj = get_at(self.ctx, ["objects", name])
            return self.object_path(name, obj if isinstance(obj, dict) else None)
        return f"/World/{({**SECTIONS, **DATA})[section]}/{prim_name(name)}"

    # the small things

    def _set(self, prim: Any, name: str, type_: Any, value: Any) -> None:
        attr = prim.GetAttribute(name) or prim.CreateAttribute(name, type_)
        attr.Set(value, self.time)

    def _written(self, prim: Any, key: str, value: Any) -> None:
        if self.time != self.Usd.TimeCode.Default():
            return
        data = dict(prim.GetCustomDataByKey("geumul") or {})
        data[key] = value
        prim.SetCustomDataByKey("geumul", data)

    XFORM_ORDER = ("xformOp:translate", "xformOp:orient", "xformOp:rotateXYZ", "xformOp:scale", "xformOp:scale:build")  # fmt: skip

    def _xform(self, prim: Any, at: Any, rotate: Any, scale: Any, orient: Any = None) -> None:
        ft = self.Sdf.ValueTypeNames
        for name, type_, value in (
            ("xformOp:translate", ft.Double3, self.Gf.Vec3d(*at) if at is not None else None),
            ("xformOp:orient", ft.Quatd, orient),
            (
                "xformOp:rotateXYZ",
                ft.Double3,
                self.Gf.Vec3d(*rotate) if rotate is not None else None,
            ),
            ("xformOp:scale", ft.Double3, self.Gf.Vec3d(*scale) if scale is not None else None),
        ):
            if value is not None:
                self._set(prim, name, type_, value)
        self._order(prim)

    def _order(self, prim: Any) -> None:
        names = [n for n in self.XFORM_ORDER if prim.HasAttribute(n)]
        attr = self.UsdGeom.Xformable(prim).GetXformOpOrderAttr()
        if list(attr.Get() or []) != names:
            self.UsdGeom.Xformable(prim).CreateXformOpOrderAttr().Set(names)

    def _aim(self, at: tuple[float, ...], target: tuple[float, ...]) -> Any:
        d = self.Gf.Vec3d(*target) - self.Gf.Vec3d(*at)
        return self._towards(d)

    def _towards(self, d: Any) -> Any:
        """The rotation that turns -Z (where USD lights and cameras look) towards d."""
        d = self.Gf.Vec3d(*d)
        if d.GetLength() == 0:
            return self.Gf.Quatd(1, 0, 0, 0)
        rot = self.Gf.Rotation(self.Gf.Vec3d(0, 0, -1), d.GetNormalized())
        q = rot.GetQuat()
        return self.Gf.Quatd(q.GetReal(), q.GetImaginary())

    def _prim(self, path: str, type_name: str | None, define: bool) -> Any:
        if define:
            # a part's section a Scope, as Objects is: a typeless parent leaves another tool
            # (Blender) not carrying its units and up axis down to the lights and materials
            for section in ("/World/Lights", "/World/Looks"):
                if path.startswith(f"{section}/"):
                    there = self.stage.GetPrimAtPath(section)
                    if not there or not there.GetTypeName():
                        self.stage.DefinePrim(section, "Scope")
            prim = self.stage.DefinePrim(path, type_name or "")
        else:
            prim = self.stage.OverridePrim(path)
            if type_name:
                prim.SetTypeName(type_name)
        return prim

    # parts. ``full``: the whole part, as in the base; otherwise only the fields given (a variant, a key).

    def world(self, written: dict[str, Any]) -> None:
        world = self.stage.DefinePrim("/World", "Xform")
        if self.time == self.Usd.TimeCode.Default():
            self.stage.SetDefaultPrim(world)
            units = written.get("units")
            if isinstance(units, str) and units in LENGTH_UNITS:
                self.UsdGeom.SetStageMetersPerUnit(self.stage, LENGTH_UNITS[units])
            self.UsdGeom.SetStageUpAxis(self.stage, self.UsdGeom.Tokens.y)
            self._written(world, "written", _dump(written))
            if self.keys is not None:
                self._written(world, "keys", _dump(self.keys))

    def object(self, name: str, obj: dict[str, Any], full: bool, written: Any = None) -> None:
        build = obj.get("build") if isinstance(obj.get("build"), dict) else None
        prim_type = None
        if build is not None:
            prim_type = PRIMITIVE_TYPES.get(build.get("primitive"), "Xform")
        elif full:
            prim_type = "Xform"
        path = (
            self.part_path("objects", name)
            if full
            else self.object_path(name, self.ctx_object(name))
        )
        if full:
            self._groups(obj.get("group"))
        prim = self._prim(path, prim_type, full)
        if full or build is not None:
            self._build(prim, build)
        scale = obj.get("scale")
        self._xform(
            prim,
            _vec(obj["at"], self.units) if "at" in obj else None,
            _vec(obj["rotate"]) if "rotate" in obj else None,
            _vec(scale) if "scale" in obj else None,
        )
        if isinstance(obj.get("source"), str):
            self._set(prim, "geumul:source", self.Sdf.ValueTypeNames.String, obj["source"])
            from geumul.scene import usd_foreign

            if (
                full
                and usd_foreign.is_usd_source(obj["source"])
                and self.time == self.Usd.TimeCode.Default()
            ):
                usd_foreign.write_model(self, prim, obj["source"], self.project)
        if "visible" in obj:
            self.UsdGeom.Imageable(prim).CreateVisibilityAttr().Set(
                "invisible" if obj["visible"] is False else "inherited", self.time
            )
        if isinstance(obj.get("material"), str) and self.time == self.Usd.TimeCode.Default():
            mat = self.UsdShade.Material(
                self.stage.OverridePrim(self.part_path("materials", obj["material"]))
            )
            self.UsdShade.MaterialBindingAPI.Apply(prim).Bind(mat)
        if isinstance(obj.get("meta"), dict) and self.time == self.Usd.TimeCode.Default():
            for k, v in obj["meta"].items():
                if k != "geumul":
                    prim.SetCustomDataByKey(k, _vt(v))
        self._written(prim, "written", _dump(obj if written is None else written))
        self._written(prim, "name", name)

    def data(self, section: str, name: str, part: Any) -> None:
        """An entry of a plain-data section (DATA): its fields as the prim's customData. One
        that isn't an object (a check written wrong, which geumul test reports) has no fields;
        it reads back as written."""
        top = f"/World/{DATA[section]}"
        there = self.stage.GetPrimAtPath(top)
        if not there or not there.GetTypeName():
            self.stage.DefinePrim(top, "Scope")
        prim = self.stage.DefinePrim(self.part_path(section, name), "Scope")
        for k, v in part.items() if isinstance(part, dict) else ():
            if k != "geumul":
                prim.SetCustomDataByKey(k, _data_vt(v))
        self._written(prim, "written", _dump(part))
        self._written(prim, "name", name)

    def ctx_object(self, name: str) -> dict[str, Any] | None:
        o = get_at(self.ctx, ["objects", name])
        return o if isinstance(o, dict) else None

    def _groups(self, group: Any) -> None:
        from geumul.scene.validate import group_path

        parts = group_path(group) if isinstance(group, str) else []
        at = "/World/Objects"
        self.stage.DefinePrim(at, "Scope")
        for p in parts:
            at = f"{at}/{prim_name(p)}"
            g = self.stage.DefinePrim(at, "Xform")
            self._written(g, "name", p)

    def _build(self, prim: Any, build: dict[str, Any] | None) -> None:
        if build is None:
            return
        kind = build.get("primitive")
        u = self.units
        ft = self.Sdf.ValueTypeNames
        try:
            if kind == "box":
                size = _vec(build.get("size", 1), u)
                if len(set(size)) == 1:
                    self._set(prim, "size", ft.Double, size[0])
                else:
                    self._set(prim, "size", ft.Double, 1.0)
                    self._set(prim, "xformOp:scale:build", ft.Double3, self.Gf.Vec3d(*size))
                    self._order(prim)
            elif kind in ("sphere", "cylinder", "cone"):
                self._set(prim, "radius", ft.Double, _length(build.get("radius", 1), u))
                if kind != "sphere":
                    self._set(prim, "height", ft.Double, _length(build.get("height", 1), u))
                    self._set(prim, "axis", ft.Token, "Y")
            elif kind == "plane":
                w, length = _vec(build.get("size", [1, 1]), u, 2)
                self._set(prim, "width", ft.Double, w)
                self._set(prim, "length", ft.Double, length)
                self._set(prim, "axis", ft.Token, "Y")
            elif kind == "torus":
                radius = _length(build.get("radius", 0.5), u)
                tube = _length(build.get("tube", 0.15), u)
                mesh = torus_mesh(radius, tube)
                self._set(prim, "points", ft.Point3fArray, mesh["points"])
                self._set(prim, "extent", ft.Float3Array, mesh["extent"])
                if self.time == self.Usd.TimeCode.Default():
                    self._set(prim, "faceVertexCounts", ft.IntArray, mesh["counts"])
                    self._set(prim, "faceVertexIndices", ft.IntArray, mesh["indices"])
                    self._set(prim, "subdivisionScheme", ft.Token, "none")
                mesh_ = self.UsdGeom.Mesh(prim)
                mesh_.CreateNormalsAttr().Set(mesh["normals"], self.time)
                mesh_.SetNormalsInterpolation(self.UsdGeom.Tokens.vertex)
                st = self.UsdGeom.PrimvarsAPI(prim).CreatePrimvar(
                    "st", ft.TexCoord2fArray, self.UsdGeom.Tokens.vertex
                )
                st.Set(mesh["st"], self.time)
                # which torus it is, for a reader that finds the mesh changed elsewhere
                self._set(prim, "geumul:torus:radius", ft.Double, radius)
                self._set(prim, "geumul:torus:tube", ft.Double, tube)
        except (ValueError, TypeError):
            pass  # a value geumul refuses when it checks the scene; the written part says what it was

    def material(self, name: str, m: dict[str, Any], full: bool, written: Any = None) -> None:
        path = self.part_path("materials", name)
        prim = self._prim(path, "Material" if full else None, full)
        surface = self._prim(f"{path}/Surface", "Shader" if full else None, full)
        ft = self.Sdf.ValueTypeNames
        shader = self.UsdShade.Shader(surface)
        if full:
            shader.CreateIdAttr("UsdPreviewSurface")
            self.UsdShade.Material(prim).CreateSurfaceOutput().ConnectToSource(
                shader.ConnectableAPI(), "surface"
            )

        def inp(key: str, usd: str, type_: Any, conv: Any) -> None:
            if key in m:
                try:
                    shader.CreateInput(usd, type_).Set(conv(m[key]), self.time)
                except (ValueError, TypeError, AttributeError):
                    pass

        color = lambda v: self.Gf.Vec3f(*_hex_to_linear(v))  # noqa: E731
        inp("baseColor", "diffuseColor", ft.Color3f, color)
        inp("roughness", "roughness", ft.Float, float)
        inp("metallic", "metallic", ft.Float, float)
        inp("opacity", "opacity", ft.Float, float)
        inp("emissive", "emissiveColor", ft.Color3f, color)
        if isinstance(m.get("baseColorTexture"), str) and self.time == self.Usd.TimeCode.Default():
            tex = self.UsdShade.Shader(self._prim(f"{path}/Texture", "Shader", True))
            tex.CreateIdAttr("UsdUVTexture")
            tex.CreateInput("file", ft.Asset).Set(self.asset_path(m["baseColorTexture"]))
            st = self.UsdShade.Shader(self._prim(f"{path}/UV", "Shader", True))
            st.CreateIdAttr("UsdPrimvarReader_float2")
            st.CreateInput("varname", ft.Token).Set("st")
            tex.CreateInput("st", ft.Float2).ConnectToSource(st.ConnectableAPI(), "result")
            shader.CreateInput("diffuseColor", ft.Color3f).ConnectToSource(
                tex.ConnectableAPI(), "rgb"
            )
        self._written(prim, "written", _dump(m if written is None else written))
        self._written(prim, "name", name)

    def light(self, name: str, light: dict[str, Any], full: bool, written: Any = None) -> None:
        kind = light.get("type")
        base = get_at(self.ctx, ["lights", name])
        kind = kind if kind is not None else (base.get("type") if isinstance(base, dict) else None)
        type_name = {
            "directional": "DistantLight",
            "point": "SphereLight",
            "spot": "SphereLight",
        }.get(kind)  # type: ignore[arg-type]
        path = self.part_path("lights", name)
        prim = self._prim(path, type_name if (full or "type" in light) else None, full)
        ft = self.Sdf.ValueTypeNames
        if kind in ("point", "spot") and (full or "type" in light):
            self._set(prim, "treatAsPoint", ft.Bool, True)
        if full or "type" in light:
            self._set(prim, "inputs:normalize", ft.Bool, True)
        if "color" in light and isinstance(light["color"], str):
            self._set(
                prim, "inputs:color", ft.Color3f, self.Gf.Vec3f(*_hex_to_linear(light["color"]))
            )
        if is_number(light.get("intensity")):
            self._set(
                prim, "inputs:intensity", ft.Float, usd_intensity(kind, float(light["intensity"]))
            )
        whole = {**(base if isinstance(base, dict) else {}), **light}
        at = _vec(whole["at"], self.units) if isinstance(whole.get("at"), list) else None
        orient = None
        if kind == "directional" and isinstance(whole.get("direction"), list):
            orient = self._towards(_vec(whole["direction"]))
        elif kind == "spot" and whole.get("target") is not None:
            target = whole["target"]
            if isinstance(target, str):
                o = self.ctx_object(target)
                target = o.get("at", [0, 0, 0]) if o else [0, 0, 0]
            try:
                orient = self._aim(at or (0.0, 0.0, 0.0), _vec(target, self.units))
            except (ValueError, TypeError):
                orient = None
        if "at" in light or "direction" in light or "target" in light:
            self._xform(prim, at if "at" in light or full else None, None, None, orient)
        if kind == "spot" and is_number(light.get("angle")):
            self.UsdLux.ShapingAPI.Apply(prim)
            self._set(prim, "inputs:shaping:cone:angle", ft.Float, float(light["angle"]))
        if isinstance(light.get("shadow"), bool):
            self.UsdLux.ShadowAPI.Apply(prim)
            self._set(prim, "inputs:shadow:enable", ft.Bool, light["shadow"])
        self._written(prim, "written", _dump(light if written is None else written))
        self._written(prim, "name", name)

    def environment(self, env: dict[str, Any], full: bool, written: Any = None) -> None:
        prim = self._prim("/World/Environment", "DomeLight" if full else None, full)
        ft = self.Sdf.ValueTypeNames
        from geumul.scene.validate import BUILT_IN_HDRIS

        hdri = env.get("hdri")
        if isinstance(hdri, str) and hdri not in BUILT_IN_HDRIS:
            self._set(prim, "inputs:texture:file", ft.Asset, self.asset_path(hdri))
        if is_number(env.get("intensity")):
            self._set(prim, "inputs:intensity", ft.Float, float(env["intensity"]))
        if is_number(env.get("rotate")):
            self._xform(prim, None, (0.0, float(env["rotate"]), 0.0), None)
        self._written(prim, "written", _dump(env if written is None else written))

    def camera(self, cam: dict[str, Any], full: bool, written: Any = None) -> None:
        prim = self._prim("/World/Camera", "Camera" if full else None, full)
        camera = self.UsdGeom.Camera(prim)
        if is_number(cam.get("fov")):
            va = 24.0  # mm; a 35mm film back's height
            camera.CreateVerticalApertureAttr(va)
            camera.CreateFocalLengthAttr().Set(
                va / 2 / math.tan(math.radians(cam["fov"]) / 2), self.time
            )
            if isinstance(cam.get("size"), list) and len(cam["size"]) == 2 and cam["size"][1]:
                w, h = cam["size"]
                if is_number(w) and is_number(h):
                    camera.CreateHorizontalApertureAttr(va * w / h)
        base = self.ctx.get("camera")
        whole = {**(base if isinstance(base, dict) else {}), **cam}
        if "at" in cam or "target" in cam:
            try:
                at = _vec(whole["at"], self.units) if isinstance(whole.get("at"), list) else None
                target = (
                    _vec(whole["target"], self.units)
                    if isinstance(whole.get("target"), list)
                    else (0.0, 0.0, 0.0)
                )
                orient = self._aim(at, target) if at is not None else None
                self._xform(prim, at, None, None, orient)
            except (ValueError, TypeError):
                pass
        self._written(prim, "written", _dump(cam if written is None else written))


def write_base(stage: Any, raw: dict[str, Any], project: Path | None = None) -> None:
    """Writes the scene, without variants and shots, into the stage's edit target."""
    w = Writer(stage, raw, project=project)
    world = {
        k: v
        for k, v in raw.items()
        if k not in (*SECTIONS, *LAYERED, *DATA, "environment", "camera")
    }
    w.world(world)
    for section in DATA:
        parts = raw.get(section)
        for name, part in parts.items() if isinstance(parts, dict) else ():
            w.data(section, name, part)
    for section in SECTIONS:
        parts = raw.get(section)
        if not isinstance(parts, dict):
            continue
        for name, part in parts.items():
            if isinstance(part, dict):
                getattr(
                    w, {"objects": "object", "materials": "material", "lights": "light"}[section]
                )(name, part, True)
    if isinstance(raw.get("environment"), dict):
        w.environment(raw["environment"], True)
    if isinstance(raw.get("camera"), dict):
        w.camera(raw["camera"], True)


def write_over(
    stage: Any, context: dict[str, Any], over: dict[str, Any], time: float | None = None
) -> None:
    """Writes the fields ``over`` gives, as a variant or a shot's key does: over the
    parts the base has, nothing else. A part's written JSON is the part merged."""
    w = Writer(stage, context, time)
    for section, method in (("objects", w.object), ("materials", w.material), ("lights", w.light)):
        parts = over.get(section)
        if isinstance(parts, dict):
            for name, part in parts.items():
                base = get_at(context, [section, name])
                if isinstance(part, dict):
                    method(name, part, False, _merge(base, part))
    for key, method in (("environment", w.environment), ("camera", w.camera)):
        if isinstance(over.get(key), dict):
            method(over[key], False, _merge(context.get(key), over[key]))


def _merge(base: Any, over: dict[str, Any]) -> dict[str, Any]:
    out = dict(base) if isinstance(base, dict) else {}
    for k, v in over.items():
        out[k] = (
            _merge(out.get(k), v) if isinstance(v, dict) and isinstance(out.get(k), dict) else v
        )
    return out


# ── the two files ────────────────────────────────────────────────────────────


def convert(raw: dict[str, Any], scene_file: Path, project: Path | None = None) -> list[Path]:
    """Writes a scene, as a .scene.json parses to, as USD: the scene file and its
    base layer. Returns both paths."""
    _, Sdf, Usd, UsdGeom, _, _ = _pxr()
    scene_file = Path(scene_file)
    base_file = base_path(scene_file)
    base_file.parent.mkdir(parents=True, exist_ok=True)

    base = Sdf.Layer.CreateNew(str(base_file))
    stage = Usd.Stage.Open(base, Usd.Stage.LoadNone)
    write_base(stage, raw, project)
    base.Save()

    top = Sdf.Layer.CreateNew(str(scene_file))
    write_layered(top, raw, base_file)
    top.Save()
    return [scene_file, base_file]


def write_layered(top: Any, raw: dict[str, Any], base_file: Path) -> None:
    """(Re)writes the scene file: the reference to the base, and the variant sets."""
    _, Sdf, Usd, UsdGeom, _, _ = _pxr()
    top.Clear()
    stage = Usd.Stage.Open(top, Usd.Stage.LoadNone)
    rel = os.path.relpath(base_file, Path(top.realPath).parent).replace(os.sep, "/")
    world = stage.OverridePrim("/World")
    stage.SetDefaultPrim(world)
    UsdGeom.SetStageUpAxis(stage, UsdGeom.Tokens.y)
    units = raw.get("units")
    if isinstance(units, str) and units in LENGTH_UNITS:
        UsdGeom.SetStageMetersPerUnit(stage, LENGTH_UNITS[units])
    world.GetReferences().AddReference(f"./{rel}")
    shots: dict[str, Any] = raw["shots"] if isinstance(raw.get("shots"), dict) else {}
    variants: dict[str, Any] = raw["variants"] if isinstance(raw.get("variants"), dict) else {}
    # "shot" first: when both change a value, the set listed first wins, and a shot plays over a variant.
    sets = world.GetVariantSets()
    # USD lists variants by name; the file's order is written beside them.
    world.SetCustomDataByKey(
        "geumul", {"order": _dump({"shot": list(shots), "variant": list(variants)})}
    )
    if shots:
        vs = sets.AddVariantSet("shot")
        for name, shot in shots.items():
            vs.AddVariant(name)
            vs.SetVariantSelection(name)
            with vs.GetVariantEditContext():
                _write_shot(stage, raw, shot)
        world.GetVariantSets().GetVariantSet("shot").ClearVariantSelection()
    if variants:
        vs = sets.AddVariantSet("variant")
        for name, over in variants.items():
            vs.AddVariant(name)
            vs.SetVariantSelection(name)
            with vs.GetVariantEditContext():
                if isinstance(over, dict):
                    write_over(stage, raw, over)
                world.SetCustomDataByKey("geumul", {"variant": _dump(over)})
        world.GetVariantSets().GetVariantSet("variant").ClearVariantSelection()


def _write_shot(stage: Any, raw: dict[str, Any], shot: Any) -> None:
    world = stage.GetPrimAtPath("/World")
    world.SetCustomDataByKey("geumul", {"shot": _dump(shot)})
    if not isinstance(shot, dict) or not isinstance(shot.get("tracks"), dict):
        return
    from geumul.scene.paths import parse_path

    for path_text, keys in shot["tracks"].items():
        try:
            path = parse_path(path_text)
        except ValueError:
            continue
        if not isinstance(keys, list):
            continue
        for k in keys:
            if not isinstance(k, dict) or not is_number(k.get("t")):
                continue
            over = set_at({}, path, k.get("value"))
            try:
                write_over(stage, raw, over, time=float(k["t"]))
            except (ValueError, TypeError, KeyError):
                pass


# ── shots read back ──────────────────────────────────────────────────────────


def _samples(stage: Any) -> dict[tuple[str, str], list[tuple[float, Any]]]:
    """Every keyed value on the stage's own prims (not inside a USD source's Model)."""
    out: dict[tuple[str, str], list[tuple[float, Any]]] = {}
    for prim in stage.Traverse():
        path = prim.GetPath().pathString
        if "/Model/" in path or path.endswith("/Model"):
            continue
        for a in prim.GetAttributes():
            times = a.GetTimeSamples()
            if times:
                out[(path, a.GetName())] = [(t, a.Get(t)) for t in times]
    return out


def _same_samples(a: dict[Any, Any], b: dict[Any, Any]) -> bool:
    if set(a) != set(b):
        return False
    for k, keys in a.items():
        other = b[k]
        if len(keys) != len(other) or any(
            not _close(t1, t2) or not _close(v1, v2)
            for (t1, v1), (t2, v2) in zip(keys, other, strict=True)
        ):
            return False
    return True


def _shot_as_keyed(stage: Any, raw: dict[str, Any], written: Any) -> Any:
    """A shot as written, with each track whose keys another tool changed read from
    the stage's keyed values instead. A track whose keys are still as written stays
    as written (with its easing): one light nudged in Blender leaves the camera's
    move as it was."""
    _, _, Usd, UsdGeom, _, _ = _pxr()
    actual = _samples(stage)
    scratch = Usd.Stage.CreateInMemory()
    UsdGeom.SetStageMetersPerUnit(scratch, UsdGeom.GetStageMetersPerUnit(stage))
    write_base(scratch, raw)
    _write_shot(scratch, raw, written)
    expected = _samples(scratch)
    if _same_samples(expected, actual):
        return written
    changed = {
        k: v for k, v in actual.items() if k not in expected or not _same_samples({k: v}, {k: expected[k]})
    }  # fmt: skip
    gone = {k: v for k, v in expected.items() if k not in actual}
    shot = dict(written) if isinstance(written, dict) else {}
    given = shot.get("tracks")
    tracks: dict[str, Any] = dict(given) if isinstance(given, dict) else {}
    for path in _tracks(scratch, raw, gone):
        tracks.pop(path, None)  # its keys were taken out in another tool
    tracks.update(_tracks(stage, raw, changed))
    shot["tracks"] = tracks
    return shot


def _tracks(
    stage: Any, raw: dict[str, Any], actual: dict[Any, Any]
) -> dict[str, list[dict[str, Any]]]:
    """Tracks by path, from the keyed values on each part's prim."""
    from geumul.scene.paths import format_path

    w = Writer(stage, raw)
    owners: dict[str, tuple[list[str | int], str]] = {}
    for section in SECTIONS:
        parts = raw.get(section)
        for name, part in parts.items() if isinstance(parts, dict) else []:
            path = w.part_path(section, name)
            kind = part.get("type") if isinstance(part, dict) else None
            owners[path + ("/Surface" if section == "materials" else "")] = (
                [section, name],
                str(kind),
            )
    owners["/World/Camera"] = (["camera"], "camera")
    owners["/World/Environment"] = (["environment"], "environment")
    tracks: dict[str, list[dict[str, Any]]] = {}
    for (prim_path, attr), keys in actual.items():
        if prim_path not in owners:
            continue
        owner, kind = owners[prim_path]
        found = _field(stage, prim_path, attr, kind)
        if found is None:
            continue
        field, read = found
        tracks[format_path([*owner, field])] = [
            {"t": _clean(t / TCPS), "value": read(v)} for t, v in keys
        ]
    return tracks


def _field(stage: Any, prim_path: str, attr: str, kind: str) -> tuple[str, Any] | None:
    """The scene field a keyed attribute is, and how its value reads."""
    vec = lambda v: [_clean(x) for x in v]  # noqa: E731
    if attr == "xformOp:translate":
        return "at", vec
    if attr == "xformOp:rotateXYZ":
        return ("rotate", vec) if kind != "environment" else ("rotate", lambda v: _clean(v[1]))
    if attr == "xformOp:scale":
        return "scale", vec
    if attr == "visibility":
        return "visible", lambda v: v != "invisible"
    if attr == "inputs:intensity":
        per = PER_CANDELA if kind in ("point", "spot") else 1.0
        return "intensity", lambda v: _clean(float(v) / per)
    if attr == "inputs:color":
        return "color", _linear_to_hex
    if attr == "inputs:shaping:cone:angle":
        return "angle", _clean
    surface = {"inputs:diffuseColor": ("baseColor", _linear_to_hex), "inputs:emissiveColor": ("emissive", _linear_to_hex)}  # fmt: skip
    if attr in surface:
        return surface[attr]
    if attr in ("inputs:roughness", "inputs:metallic", "inputs:opacity"):
        return attr.split(":")[1], _clean
    if attr == "focalLength":
        aperture = stage.GetPrimAtPath(prim_path).GetAttribute("verticalAperture").Get() or 24.0
        return "fov", lambda f: _clean(
            round(math.degrees(2 * math.atan(aperture / 2 / float(f))), 4)
        )
    return None


# ── reading ──────────────────────────────────────────────────────────────────


def read(scene_file: Path) -> dict[str, Any]:
    """The scene as a .scene.json would parse to. Payloads aren't loaded: the scene is the
    prims geumul writes, and a model's geometry (another tool's file, often a payload) isn't
    part of it. assets/display and scene/meshes, which draw and count it, load everything."""
    _, Sdf, Usd, _, _, _ = _pxr()
    stage = Usd.Stage.Open(str(scene_file), Usd.Stage.LoadNone)
    world = stage.GetPrimAtPath("/World")
    sets = world.GetVariantSets() if world else None
    names = {s: (sets.GetVariantSet(s).GetVariantNames() if sets and sets.HasVariantSet(s) else []) for s in ("shot", "variant")}  # fmt: skip
    order = _data(world).get("order") if world else None
    order = json.loads(order) if isinstance(order, str) else {}
    for s in names:
        known = [n for n in order.get(s, []) if n in names[s]]
        names[s] = known + [n for n in names[s] if n not in known]
    # The base is read from its own layer: an empty selection doesn't override one the file makes.
    base_file = base_path(Path(scene_file))
    if base_file.exists():
        raw = read_stage(Usd.Stage.Open(str(base_file), Usd.Stage.LoadNone))
    else:
        with _selection(stage, {"shot": "", "variant": ""}):
            raw = read_stage(stage)
    keys = _data(world).get("keys") if world else None
    keys = json.loads(keys) if isinstance(keys, str) else []
    shots: dict[str, Any] = {}
    for name in names["shot"]:
        with _selection(stage, {"shot": name, "variant": ""}):
            text = _data(stage.GetPrimAtPath("/World")).get("shot")
            written = json.loads(text) if isinstance(text, str) else {}
            shots[name] = _shot_as_keyed(stage, raw, written)
    variants: dict[str, Any] = {}
    for name in names["variant"]:
        with _selection(stage, {"shot": "", "variant": name}):
            text = _data(stage.GetPrimAtPath("/World")).get("variant")
            seen = read_stage(stage)
        written = json.loads(text) if isinstance(text, str) else None
        if isinstance(written, dict) and _diff_tree(raw, _merge(raw, written)) == _diff_tree(
            raw, seen
        ):
            variants[name] = written
        else:
            variants[name] = _diff_tree(raw, seen)
    if shots or "shots" in keys:
        raw["shots"] = shots
    if variants or "variants" in keys:
        raw["variants"] = variants
    return _in_order(raw, keys)


def _in_order(raw: dict[str, Any], keys: list[str]) -> dict[str, Any]:
    """The scene's keys in the order the file wrote them; any others after."""
    return {
        **{k: raw[k] for k in keys if k in raw},
        **{k: v for k, v in raw.items() if k not in keys},
    }


class _selection:
    """Variant selections for a while, in the stage's session layer."""

    def __init__(self, stage: Any, chosen: dict[str, str]) -> None:
        self.stage, self.chosen = stage, chosen

    def __enter__(self) -> None:
        _, Sdf, Usd, _, _, _ = _pxr()
        world = self.stage.GetPrimAtPath("/World")
        if not world:
            return
        with Usd.EditContext(self.stage, self.stage.GetSessionLayer()):
            for s, v in self.chosen.items():
                if world.GetVariantSets().HasVariantSet(s):
                    world.GetVariantSets().GetVariantSet(s).SetVariantSelection(v)

    def __exit__(self, *_: Any) -> None:
        self.stage.GetSessionLayer().Clear()


def _data(prim: Any) -> dict[str, Any]:
    d = prim.GetCustomDataByKey("geumul") if prim else None
    return dict(d) if d else {}


def _diff_tree(before: Any, after: Any) -> dict[str, Any]:
    """What ``after`` changes or adds over ``before``, as a nested dict of leaves."""
    from geumul.scene.changes import diff_scenes
    from geumul.scene.paths import parse_path

    out: dict[str, Any] = {}
    for c in diff_scenes(before, after):
        if "to" in c:
            out = set_at(out, parse_path(c["path"]), c["to"])
    return out


def read_stage(stage: Any) -> dict[str, Any]:
    """The scene the stage shows now (its variant selections as they are), as written."""
    Gf, Sdf, Usd, UsdGeom, UsdLux, UsdShade = _pxr()
    world = stage.GetPrimAtPath("/World") or stage.GetDefaultPrim()
    raw: dict[str, Any] = {}
    written = _data(world).get("written") if world else None
    w = json.loads(written) if isinstance(written, str) else {}
    if not isinstance(w, dict):
        w = {}
    # units come from the stage, and the written units only when they agree
    mpu = UsdGeom.GetStageMetersPerUnit(stage)
    units = w.get("units")
    said = stage.HasAuthoredMetadata("metersPerUnit")
    if said and not (
        isinstance(units, str) and units in LENGTH_UNITS and _close(LENGTH_UNITS[units], mpu)
    ):
        w = {**w, "units": next((u for u, m in LENGTH_UNITS.items() if _close(m, mpu)), "m")}
    if not written:
        w = {"geumul": 1, **w}
    raw.update(w)
    probe = _Probe(stage, raw)

    objects: dict[str, Any] = {}
    top = stage.GetPrimAtPath("/World/Objects")
    if top:
        it = iter(Usd.PrimRange(top))
        for prim in it:
            if prim == top or not _is_object(prim):
                continue
            name, obj = probe.object(prim)
            objects[name] = obj
            it.PruneChildren()  # what's under an object is its own (a USD source's Model)
    materials: dict[str, Any] = {}
    looks = stage.GetPrimAtPath("/World/Looks")
    if looks:
        for prim in looks.GetChildren():
            if prim.GetTypeName() == "Material":
                name, m = probe.material(prim)
                materials[name] = m
    lights: dict[str, Any] = {}
    lp = stage.GetPrimAtPath("/World/Lights")
    if lp:
        for prim in lp.GetChildren():
            if prim.GetTypeName() in ("DistantLight", "SphereLight"):
                name, light = probe.light(prim)
                lights[name] = light
    data: dict[str, dict[str, Any]] = {}  # an entry is an object, or as written
    for section, prim_of in DATA.items():
        data[section] = {}
        top = stage.GetPrimAtPath(f"/World/{prim_of}")
        for prim in top.GetChildren() if top else ():
            name, part = _data_part(prim)
            data[section][name] = part
    keys = _data(world).get("keys") if world else None
    keys = json.loads(keys) if isinstance(keys, str) else []
    out = dict(raw)
    for key, found in (
        ("objects", objects),
        ("materials", materials),
        ("lights", lights),
        *data.items(),
    ):
        if found or key in keys:
            out[key] = found
    env = stage.GetPrimAtPath("/World/Environment")
    if env:
        out["environment"] = probe.environment(env)
    cam = stage.GetPrimAtPath("/World/Camera")
    if cam:
        out["camera"] = probe.camera(cam)
    return _in_order(out, keys)


def _data_part(prim: Any) -> tuple[str, Any]:
    """An entry of a plain-data section: as written, unless its customData was changed
    elsewhere, when it's read from that."""
    d = _data(prim)
    seen = _meta_of(prim)
    written = json.loads(d["written"]) if isinstance(d.get("written"), str) else None
    name = d["name"] if isinstance(d.get("name"), str) else prim.GetName()
    if isinstance(written, dict) and _same_meta(_plain(_data_vt(written)), seen):
        return name, written
    if "written" in d and not isinstance(written, dict) and not seen:
        return name, written
    return name, seen


def _data_vt(v: Any) -> Any:
    """A plain-data field as customData holds it, as _vt; a list of strings and numbers
    (a position, one length with units) as strings, since an array has one type."""
    if isinstance(v, dict):
        return {k: _data_vt(x) for k, x in v.items()}
    if isinstance(v, list) and any(isinstance(x, str) for x in v) and not all(isinstance(x, str) for x in v):  # fmt: skip
        return _vt([x if isinstance(x, str) else json.dumps(x) for x in v])
    if isinstance(v, list) and not all(is_number(x) or isinstance(x, str) for x in v):
        return _dump(v)  # anything else a list holds, as JSON text
    if isinstance(v, list) and v and all(isinstance(x, int) and not isinstance(x, bool) for x in v):
        import pxr.Vt

        return pxr.Vt.IntArray(v)  # ty: ignore[missing-attribute]  # seat numbers, as whole numbers
    return _vt(v)


def _is_object(prim: Any) -> bool:
    d = _data(prim)
    if "written" in d and "name" in d:
        return True
    if prim.GetTypeName() in PRIMITIVE_TYPES.values() or prim.GetTypeName() == "Mesh":
        return True
    return prim.HasAttribute("geumul:source")


def _same_value(key: str, written: Any, seen: Any, units: str) -> bool:
    """A field as written and as read from USD mean the same: "44cm" and 44 in a
    cm scene, a scale of 2 and [2, 2, 2], "#ABC" and "#aabbcc", a direction and
    its unit vector."""
    try:
        if isinstance(written, str) and isinstance(seen, str) and written.startswith("#"):
            return _close(_hex_to_linear(written), _hex_to_linear(seen))
        if key == "direction":
            a, b = _vec(written), _vec(seen)
            la, lb = math.hypot(*a), math.hypot(*b)
            return la > 0 and lb > 0 and _close([x / la for x in a], [x / lb for x in b])
        if key in ("at", "target", "size", "radius", "height", "tube"):
            if isinstance(seen, list):
                return _close(_vec(written, units, len(seen)), seen)
            return _close(_length(written, units), seen)
        if isinstance(seen, list) and is_number(written):
            return _close([float(written)] * len(seen), seen)
        if isinstance(written, dict) and isinstance(seen, dict):
            return set(written) == set(seen) and all(
                _same_value(k, written[k], seen[k], units) for k in seen
            )
        return _close(written, seen) if not isinstance(written, list) else _close(written, seen)
    except (ValueError, TypeError):
        return False


def _vt(v: Any) -> Any:
    """A meta value as customData holds it: lists as typed arrays (validate.py allows only
    lists of strings or of numbers), objects as dictionaries."""
    import pxr.Vt

    Vt: Any = pxr.Vt  # its array types aren't in usd-core's stubs
    if isinstance(v, dict):
        return {k: _vt(x) for k, x in v.items()}
    if isinstance(v, list):
        if all(isinstance(x, str) for x in v):
            return Vt.StringArray(v)
        return Vt.DoubleArray([float(x) for x in v])
    return v


def _plain(v: Any) -> Any:
    """A customData value as JSON."""
    if isinstance(v, dict):
        return {k: _plain(x) for k, x in v.items()}
    if isinstance(v, (str, bool, int)):
        return v
    if isinstance(v, float):
        return _clean(v)
    try:
        return [_plain(x) for x in v]
    except TypeError:
        return str(v)


def _meta_of(prim: Any) -> dict[str, Any]:
    """An object prim's meta: the customData authored on it but geumul's own (GetCustomData
    also gives the schema's own, such as userDocBrief, which nobody wrote)."""
    return {
        k: _plain(v)
        for k, v in dict(prim.GetCustomData()).items()
        if k != "geumul" and prim.HasAuthoredCustomDataKey(k)
    }


def _same_meta(a: Any, b: Any) -> bool:
    """Meta as written and as read back: the same but for a number's form (3 and 3.0)."""
    if isinstance(a, dict) and isinstance(b, dict):
        return set(a) == set(b) and all(_same_meta(a[k], b[k]) for k in a)
    if isinstance(a, list) and isinstance(b, list):
        return len(a) == len(b) and all(_same_meta(x, y) for x, y in zip(a, b, strict=True))
    if isinstance(a, bool) or isinstance(b, bool):
        return a is b
    if is_number(a) and is_number(b):
        return math.isclose(a, b, rel_tol=1e-9, abs_tol=1e-12)
    return a == b


def _as_written(seen: dict[str, Any], written: Any, units: str) -> dict[str, Any]:
    """The part read from USD, with each field as the scene wrote it where it still means the same."""
    if not isinstance(written, dict):
        return seen
    return {
        k: written[k] if k in written and _same_value(k, written[k], v, units) else v
        for k, v in seen.items()
    }


class _Probe:
    """Reads parts back: as written when that still matches the prim, else from USD."""

    def __init__(self, stage: Any, raw: dict[str, Any]) -> None:
        self.stage = stage
        self.raw = raw
        self.units = raw.get("units", "m")
        self.Gf, self.Sdf, self.Usd, self.UsdGeom, self.UsdLux, self.UsdShade = _pxr()
        #: The scene's place in its project, for its asset paths.
        self.anchor = anchor_of(stage.GetRootLayer())

    def _scene_asset(self, attr: Any, written: Any) -> str | None:
        """An asset attribute's file as the scene names it: as written, when that's still the
        file; else from the project's top."""
        file = _asset_file(attr, self.anchor.layer_dir if self.anchor else None)
        if file is None:
            return None
        if self.anchor is None or not os.path.isabs(file):
            return file
        if isinstance(written, str):
            from geumul.scene.files import resolve_ref

            if resolve_ref(self.anchor.project, self.anchor.scene_file, written) == Path(file):
                return written
        return self.anchor.to_scene(file)

    # Does writing ``written`` again give this prim's values? Written into a scratch stage, compared.
    def _agrees(
        self, prim: Any, kind: str, name: str, written: Any, context: dict[str, Any]
    ) -> bool:
        if not isinstance(written, dict):
            return False
        scratch = self.Usd.Stage.CreateInMemory()
        self.UsdGeom.SetStageMetersPerUnit(scratch, self.UsdGeom.GetStageMetersPerUnit(self.stage))
        w = Writer(scratch, context, anchor=self.anchor)
        if kind == "objects":
            w.object(name, written, True)
        elif kind == "materials":
            w.material(name, written, True)
        elif kind == "lights":
            w.light(name, written, True)
        elif kind == "environment":
            w.environment(written, True)
        elif kind == "camera":
            w.camera(written, True)
        mine = scratch.GetPrimAtPath(
            prim.GetPath().pathString if kind != "objects" else w.object_path(name, written)
        )
        if not mine or mine.GetPath() != prim.GetPath():
            return False
        here = self.anchor.layer_dir if self.anchor else None
        return _same(_values(mine, here), _values(prim, here))

    def _written(self, prim: Any) -> tuple[str, Any]:
        d = _data(prim)
        given = d.get("name")
        name: str = given if isinstance(given, str) else prim.GetName()
        text = d.get("written")
        return name, (json.loads(text) if isinstance(text, str) else None)

    def _ctx(self, section: str, name: str, part: Any) -> dict[str, Any]:
        ctx = dict(self.raw)
        ctx[section] = {**(self.raw.get(section) or {}), name: part}
        return ctx

    def _ops(self, prim: Any) -> dict[str, Any]:
        xf = self.UsdGeom.Xformable(prim)
        return {o.GetOpName(): o.Get() for o in xf.GetOrderedXformOps()} if xf else {}

    def object(self, prim: Any) -> tuple[str, dict[str, Any]]:
        name, obj = self._object(prim)
        # meta is the prim's own customData, whoever wrote it; as written, where it still says that
        meta = _meta_of(prim)
        said = obj.get("meta") if isinstance(obj.get("meta"), dict) else None
        obj = {k: v for k, v in obj.items() if k != "meta"}
        if meta:
            obj["meta"] = said if said is not None and _same_meta(said, meta) else meta
        return name, obj

    def _object(self, prim: Any) -> tuple[str, dict[str, Any]]:
        name, written = self._written(prim)
        if self._agrees(prim, "objects", name, written, self._ctx("objects", name, written)):
            return name, written
        obj: dict[str, Any] = {}
        if prim.HasAttribute("geumul:source"):
            obj["source"] = prim.GetAttribute("geumul:source").Get()
        build = self._build(prim)
        if build:
            obj["build"] = build
        ops = self._ops(prim)
        if "xformOp:translate" in ops:
            obj["at"] = [_clean(x) for x in ops["xformOp:translate"]]
        if "xformOp:rotateXYZ" in ops:
            obj["rotate"] = [_clean(x) for x in ops["xformOp:rotateXYZ"]]
        if "xformOp:scale" in ops:
            s = [_clean(x) for x in ops["xformOp:scale"]]
            obj["scale"] = (
                s[0]
                if len(set(s)) == 1
                and isinstance(written, dict)
                and is_number(written.get("scale"))
                else s
            )
        rel = self.UsdShade.MaterialBindingAPI(prim).GetDirectBinding().GetMaterial()
        if rel:
            obj["material"] = _data(rel.GetPrim()).get("name") or rel.GetPrim().GetName()
        vis = prim.GetAttribute("visibility")
        if vis and vis.HasAuthoredValue():
            obj["visible"] = vis.Get() != "invisible"
        groups = []
        p = prim.GetParent()
        while p and p.GetPath().pathString not in ("/World/Objects", "/"):
            groups.insert(0, _data(p).get("name") or p.GetName())
            p = p.GetParent()
        if groups:
            obj["group"] = "/".join(groups)
            if isinstance(written, dict) and isinstance(written.get("group"), str):
                from geumul.scene.validate import group_path

                if group_path(written["group"]) == groups:
                    obj["group"] = written["group"]
        if isinstance(written, dict):
            for k in ("joints", "meta"):
                if k in written:
                    obj[k] = written[k]
        return name, _as_written(obj, written, self.units)

    def _build(self, prim: Any) -> dict[str, Any] | None:
        t = prim.GetTypeName()

        def a(n: str) -> Any:
            v = prim.GetAttribute(n).Get() if prim.HasAttribute(n) else None
            return _clean(v) if isinstance(v, float) else v

        if t == "Cube":
            ops = self._ops(prim)
            s = ops.get("xformOp:scale:build")
            size = [_clean(x) for x in s] if s is not None else [a("size") or 2] * 3
            return {"primitive": "box", "size": size}
        if t == "Sphere":
            return {"primitive": "sphere", "radius": a("radius") or 1}
        if t in ("Cylinder", "Cone"):
            return {"primitive": t.lower(), "radius": a("radius") or 1, "height": a("height") or 2}
        if t == "Plane":
            return {"primitive": "plane", "size": [a("width") or 2, a("length") or 2]}
        if t == "Mesh" and prim.HasAttribute("geumul:torus:radius"):
            return {
                "primitive": "torus",
                "radius": a("geumul:torus:radius"),
                "tube": a("geumul:torus:tube"),
            }
        if t == "Mesh":
            # a tool that drops attributes it doesn't know leaves the studio's torus mesh
            from geumul.scene.usd_mesh import torus_of

            mesh = self.UsdGeom.Mesh(prim)
            pts, counts = mesh.GetPointsAttr().Get(), mesh.GetFaceVertexCountsAttr().Get()
            found = torus_of([tuple(p) for p in pts or []], list(counts or []))
            if found:
                return {"primitive": "torus", "radius": _clean(found[0]), "tube": _clean(found[1])}
        return None

    def material(self, prim: Any) -> tuple[str, dict[str, Any]]:
        name, written = self._written(prim)
        if self._agrees(prim, "materials", name, written, self._ctx("materials", name, written)):
            return name, written
        m: dict[str, Any] = {}
        surface = self.UsdShade.Shader(prim.GetChild("Surface"))
        if surface:
            for key, usd, conv in (
                ("baseColor", "diffuseColor", _linear_to_hex),
                ("roughness", "roughness", _clean),
                ("metallic", "metallic", _clean),
                ("opacity", "opacity", _clean),
                ("emissive", "emissiveColor", _linear_to_hex),
            ):
                inp = surface.GetInput(usd)
                if inp and inp.GetAttr().HasAuthoredValue():
                    m[key] = conv(inp.Get())
            tex = prim.GetChild("Texture")
            if tex:
                f = self.UsdShade.Shader(tex).GetInput("file")
                if f:
                    file = self._scene_asset(
                        f.GetAttr(),
                        (written or {}).get("baseColorTexture")
                        if isinstance(written, dict)
                        else None,
                    )
                    if file:
                        m["baseColorTexture"] = file
        return name, _as_written(m, written, self.units)

    def light(self, prim: Any) -> tuple[str, dict[str, Any]]:
        name, written = self._written(prim)
        if self._agrees(prim, "lights", name, written, self._ctx("lights", name, written)):
            return name, written
        light: dict[str, Any] = {}
        t = prim.GetTypeName()
        spot = prim.HasAPI(self.UsdLux.ShapingAPI) and prim.HasAttribute(
            "inputs:shaping:cone:angle"
        )
        light["type"] = "directional" if t == "DistantLight" else "spot" if spot else "point"
        c = prim.GetAttribute("inputs:color")
        if c and c.HasAuthoredValue():
            light["color"] = _linear_to_hex(c.Get())
        i = prim.GetAttribute("inputs:intensity")
        if i and i.HasAuthoredValue():
            light["intensity"] = _clean(
                gltf_intensity(prim, self.UsdGeom.GetStageMetersPerUnit(self.stage))
            )
        ops = self._ops(prim)
        if "xformOp:translate" in ops:
            light["at"] = [_clean(x) for x in ops["xformOp:translate"]]
        q = ops.get("xformOp:orient")
        if q is not None:
            d = self.Gf.Rotation(self.Gf.Quatd(q)).TransformDir(self.Gf.Vec3d(0, 0, -1))
            if t == "DistantLight":
                light["direction"] = [_clean(round(x, 6)) for x in d]
            elif isinstance(written, dict) and "target" in written:
                light["target"] = written["target"]
        if spot:
            light["angle"] = _clean(prim.GetAttribute("inputs:shaping:cone:angle").Get())
        s = prim.GetAttribute("inputs:shadow:enable")
        if s and s.HasAuthoredValue():
            light["shadow"] = bool(s.Get())
        return name, _as_written(light, written, self.units)

    def environment(self, prim: Any) -> dict[str, Any]:
        _, written = self._written(prim)
        if self._agrees(prim, "environment", "", written, self.raw):
            return written
        env: dict[str, Any] = {}
        f = prim.GetAttribute("inputs:texture:file")
        if f and f.HasAuthoredValue():
            given = written.get("hdri") if isinstance(written, dict) else None
            env["hdri"] = self._scene_asset(f, given) or f.Get().path
        elif isinstance(written, dict) and isinstance(written.get("hdri"), str):
            env["hdri"] = written["hdri"]
        i = prim.GetAttribute("inputs:intensity")
        if i and i.HasAuthoredValue():
            env["intensity"] = _clean(i.Get())
        r = self._ops(prim).get("xformOp:rotateXYZ")
        if r is not None:
            env["rotate"] = _clean(r[1])
        return _as_written(env, written, self.units)

    def camera(self, prim: Any) -> dict[str, Any]:
        _, written = self._written(prim)
        if self._agrees(prim, "camera", "", written, {**self.raw, "camera": written}):
            return written
        cam: dict[str, Any] = {
            k: v for k, v in (written or {}).items() if k in ("view", "fit", "size", "background")
        }
        c = self.UsdGeom.Camera(prim)
        f = c.GetFocalLengthAttr()
        if f.HasAuthoredValue():
            va = c.GetVerticalApertureAttr().Get()
            cam["fov"] = _clean(round(math.degrees(2 * math.atan(va / 2 / f.Get())), 4))
        ops = self._ops(prim)
        if "xformOp:translate" in ops:
            cam["at"] = [_clean(x) for x in ops["xformOp:translate"]]
            if isinstance(written, dict) and "target" in written:
                cam["target"] = written["target"]
        return _as_written(cam, written, self.units)


#: What Geumul writes on a part's prim beyond what its type and schemas define.
OURS = ("material:binding", "primvars:st", "primvars:st:indices")
#: The child prims Geumul writes under a part: a material's shaders, a USD source's
#: model (usd_foreign.MODEL). Any other child was added by another tool.
OUR_CHILDREN = {"materials": ("Surface", "Texture", "UV"), "objects": ("Model",)}


def ours(prim: Any) -> Any:
    """Whether Geumul writes a property of this name on ``prim``: one its type or
    applied schemas define, a transform op, ``geumul:``, a shading node's inputs and
    outputs, or OURS. Any other was added
    by another tool, and a save leaves it where it is."""
    import pxr.Usd

    reg: Any = pxr.Usd.SchemaRegistry()  # ty: ignore[missing-attribute]  # not in usd-core's stubs
    names: set[str] = set(OURS)
    if d := reg.FindConcretePrimDefinition(prim.GetTypeName()):
        names |= set(d.GetPropertyNames())
    for schema in prim.GetAppliedSchemas():
        base, _, instance = schema.partition(":")
        if d := reg.FindAppliedAPIPrimDefinition(base):
            names |= {n.replace("__INSTANCE_NAME__", instance) for n in d.GetPropertyNames()}
    # a shading node's inputs and outputs are its own, not its schema's
    shading = prim.GetTypeName() in ("Shader", "Material", "NodeGraph")
    prefixes = ("xformOp", "geumul:", *(("inputs:", "outputs:") if shading else ()))
    return lambda name: name in names or name.startswith(prefixes)


def _values(prim: Any, anchor_dir: Path | None = None) -> dict[str, Any]:
    """A prim's values that writing sets: its type, attributes (at the default
    time), schemas, material and its shaders', for comparing two prims. A file is
    compared as the file it names (``anchor_dir`` for a layer in memory). Another
    tool's own attributes aren't Geumul's values, so they're left out."""
    out: dict[str, Any] = {"type": prim.GetTypeName(), "schemas": sorted(prim.GetAppliedSchemas())}
    mine = ours(prim)
    for a in prim.GetAttributes():
        if a.HasAuthoredValue() and mine(a.GetName()):
            v = a.Get()
            out[a.GetName()] = _asset_file(a, anchor_dir) if hasattr(v, "path") else v
    for r in prim.GetRelationships():
        if r.HasAuthoredTargets() and mine(r.GetName()):
            out[r.GetName()] = [t.pathString for t in r.GetTargets()]
    for child in prim.GetChildren():
        if child.GetTypeName() == "Shader" and child.GetName() in OUR_CHILDREN["materials"]:
            out[f"child:{child.GetName()}"] = _values(child, anchor_dir)
    return out


def _same(a: dict[str, Any], b: dict[str, Any]) -> bool:
    """Two prims' values the same, allowing for float32."""
    if set(a) != set(b):
        return False
    for k, v in a.items():
        o = b[k]
        if isinstance(v, dict) and isinstance(o, dict):
            if not _same(v, o):
                return False
        elif not _close(v, o):
            return False
    return True


# ── editing ──────────────────────────────────────────────────────────────────


def part_of(path: KeyPath) -> KeyPath:
    """The part an edit at ``path`` rewrites: an object, a material, a light, a
    variant or a shot, or the environment, the camera, or the rest of the scene."""
    if not path:
        return []
    if path[0] in (*SECTIONS, *LAYERED, *DATA) and len(path) >= 2:
        return path[:2]
    if path[0] in ("environment", "camera"):
        return path[:1]
    return []


def parts_of(path: KeyPath, before: dict[str, Any], after: dict[str, Any]) -> list[KeyPath]:
    """The parts an edit at ``path`` rewrites. A whole section (``layouts``, as an edit to
    a scene with none yet becomes) is each of its entries, before and after."""
    if len(path) == 1 and path[0] in (*SECTIONS, *LAYERED, *DATA):
        entries = {
            str(k): None
            for side in (before, after)
            if isinstance(side.get(path[0]), dict)
            for k in side[path[0]]
        }
        return [[path[0], k] for k in entries]
    return [part_of(path)]


def write_scene_raw(
    scene_file: Path,
    before: dict[str, Any],
    after: dict[str, Any],
    parts: list[KeyPath],
    project: Path | None = None,
) -> None:
    """Writes the parts that changed between ``before`` and ``after`` into the
    scene's layers, as USD edits: each part's prim in the base layer is written
    again (its values, not the file around it), and the scene file's variant sets
    when a variant or a shot changed."""
    _, Sdf, Usd, _, _, _ = _pxr()
    base_file = base_path(scene_file)
    base = Sdf.Layer.FindOrOpen(str(base_file))
    stage = Usd.Stage.Open(base, Usd.Stage.LoadNone)
    if before.get("units") != after.get("units"):
        # every length in the layers is in the file's units: each part is written again in the new ones
        whole: list[KeyPath] = [[]]
        whole += [p for s in (*SECTIONS, *DATA, *LAYERED) for p in parts_of([s], before, after)]
        whole += [[k] for k in ("environment", "camera") if k in before or k in after]
        parts = whole
    layered = False
    for part in parts:
        if part and part[0] in LAYERED:
            layered = True
            continue
        _clear(stage, before, after, part)
        value = get_at(after, part) if part else None
        w = Writer(stage, after, project=project)
        if not part:
            write_base_world(w, after)
        elif part[0] == "environment" and isinstance(value, dict):
            w.environment(value, True)
        elif part[0] == "camera" and isinstance(value, dict):
            w.camera(value, True)
        elif part[0] in SECTIONS and isinstance(value, dict):
            write = {"objects": w.object, "materials": w.material, "lights": w.light}[str(part[0])]
            write(str(part[1]), value, True)
        elif part[0] in DATA and len(part) == 2 and value is not MISSING:
            w.data(str(part[0]), str(part[1]), value)
    for section in {str(p[0]) for p in parts if p and p[0] in (*SECTIONS, *DATA)}:
        _keep_order(stage, after, section)
    base.Save()
    # a variant written over the base depends on the base, so it's written again with it
    if layered or any(k in after for k in LAYERED):
        top = Sdf.Layer.FindOrOpen(str(scene_file))
        write_layered(top, after, base_file)
        top.Save()


def _keep_order(stage: Any, raw: dict[str, Any], section: str) -> None:
    """Puts a section's prims in the base layer in the scene's order, as a JSON file keeps its keys:
    a part written afresh (a rename) is made last among its siblings, and goes back to its place.
    An object's groups take the place of their first object. Prims geumul didn't write keep theirs, after."""
    _, Sdf, _, _, _, _ = _pxr()
    names = raw.get(section)
    if not isinstance(names, dict):
        return
    w = Writer(stage, raw)
    top = f"/World/{({**SECTIONS, **DATA})[section]}"
    order: dict[str, list[str]] = {}
    for name in names:
        path = w.part_path(section, str(name))  # type: ignore[arg-type]
        parent, *rest = [top, *path[len(top) + 1 :].split("/")]
        for child in rest:
            seen = order.setdefault(parent, [])
            if child not in seen:
                seen.append(child)
            parent = f"{parent}/{child}"
    layer = stage.GetRootLayer()
    for parent, wanted in order.items():
        spec = layer.GetPrimAtPath(parent)
        if spec is None:
            continue
        now = [c.name for c in spec.nameChildren]
        goal = [n for n in wanted if n in now] + [n for n in now if n not in wanted]
        for i, child in enumerate(goal):
            if now[i] == child:
                continue
            # two moves: Sdf won't move a prim onto its own path, even to reorder it
            moving = Sdf.Path(f"{parent}/geumul_moving")
            edit = Sdf.BatchNamespaceEdit()
            edit.Add(Sdf.NamespaceEdit(Sdf.Path(f"{parent}/{child}"), moving))
            edit.Add(Sdf.NamespaceEdit(moving, Sdf.Path(f"{parent}/{child}"), i))
            layer.Apply(edit)
            now.remove(child)
            now.insert(i, child)


def write_base_world(w: Writer, raw: dict[str, Any]) -> None:
    w.world(
        {
            k: v
            for k, v in raw.items()
            if k not in (*SECTIONS, *LAYERED, *DATA, "environment", "camera")
        }
    )


def _clear(stage: Any, before: dict[str, Any], after: dict[str, Any], part: KeyPath) -> None:
    """Empties a part's prim in the base layer, so it's written fresh where it is
    (its place among its siblings stays). A part that's gone, or that moved to
    another group, is taken out."""
    if not part:
        prim = stage.GetPrimAtPath("/World")
        if prim:
            prim.ClearCustomDataByKey("geumul")
        return
    if part[0] == "environment":
        old = new = "/World/Environment"
    elif part[0] == "camera":
        old = new = "/World/Camera"
    elif part[0] in DATA:
        if get_at(before, part) is MISSING:
            return
        old = Writer(stage, before).part_path(str(part[0]), str(part[1]))
        if get_at(after, part) is MISSING:
            stage.RemovePrim(old)
        elif spec := stage.GetRootLayer().GetPrimAtPath(old):
            spec.ClearInfo("customData")  # every key is a field, written again
        return
    elif part[0] in SECTIONS:
        if get_at(before, part) is MISSING:
            return
        old = Writer(stage, before).part_path(part[0], str(part[1]))  # type: ignore[arg-type]
        new = (
            Writer(stage, after).part_path(part[0], str(part[1]))
            if get_at(after, part) is not MISSING
            else None
        )  # type: ignore[arg-type]
    else:
        return
    if get_at(after, part) is MISSING or new != old:
        stage.RemovePrim(old)
        return
    spec = stage.GetRootLayer().GetPrimAtPath(old)
    if spec is None:
        return
    mine = ours(stage.GetPrimAtPath(old))  # by its type and schemas before they're cleared
    for prop in list(spec.properties):
        if mine(prop.name):
            spec.RemoveProperty(prop)
    for key in ("apiSchemas", "typeName"):
        spec.ClearInfo(key)
    if part[0] == "objects":
        spec.ClearInfo("customData")  # an object's other keys are its meta, which writes them again
    else:  # another tool's keys stay; only Geumul's own is written fresh
        data = dict(spec.customData)
        data.pop("geumul", None)
        spec.ClearInfo("customData")
        if data:
            spec.customData = data
    for child in list(spec.nameChildren):
        if child.name in OUR_CHILDREN.get(str(part[0]), ()):
            del spec.nameChildren[child.name]
