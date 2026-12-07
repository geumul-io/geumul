# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""Other people's USD (0.1.4, behind GEUMUL_USD=1): a stage from Blender,
Omniverse or anywhere opened as a geumul scene, without writing their file.

``geumul open <file.usd>`` writes a scene whose one object is their file:

- In geumul, the object's ``source`` is their file. The studio shows it as the
  server flattens it with usd-core into one USDZ (the files route's ``?as=usdz``,
  assets/display.usd_display), read by three.js's USDLoader, y-up and in metres;
  Blender's GLB of it only when three.js can't read that.
- In USD, the object holds a child prim, ``Model``, that references their file,
  turned y-up and scaled to the scene's metres. So any USD tool sees the whole
  scene: their geometry, with geumul's lights and camera.
- Their lights and camera become geumul's own (``lights``, ``camera``,
  ``environment``), so ``geumul set`` edits them like any scene's. Under
  ``Model`` they are switched off (``active = false``), in our layer, so nothing
  is lit twice.

A light's intensity is read with usd.gltf_intensity. Blender (up to 5.2 at least)
writes a sun's strength as a quarter of what UsdLux's spec says a normalized
DistantLight is (lux), so a stage Blender wrote has its suns read 4 times brighter.
"""

from __future__ import annotations

import math
import os
import re
from pathlib import Path
from typing import Any

from geumul.scene import usd

#: A Blender stage says so in its documentation string: "Blender v5.2.5 LTS".
_BLENDER = re.compile(r"^Blender v\d")
#: The prim under a USD object that references its file.
MODEL = "Model"
_LIGHTS = ("DistantLight", "SphereLight", "DiskLight", "RectLight", "CylinderLight")


def is_usd_source(source: Any) -> bool:
    from geumul.scene.validate import USD_KINDS

    return isinstance(source, str) and source.lower().endswith(USD_KINDS)


def _stage(file: Path) -> Any:
    _, _, Usd, _, _, _ = usd._pxr()
    stage = Usd.Stage.Open(str(file))
    if stage is None:
        raise ValueError(f"USD can't open {file}")
    return stage


def from_blender(stage: Any) -> bool:
    doc = stage.GetRootLayer().documentation or ""
    return bool(_BLENDER.match(doc))


class _Space:
    """Their stage's space turned into the scene's: y-up, in metres."""

    def __init__(self, stage: Any) -> None:
        _, _, _, UsdGeom, _, _ = usd._pxr()
        self.mpu = UsdGeom.GetStageMetersPerUnit(stage)
        self.z_up = UsdGeom.GetStageUpAxis(stage) == UsdGeom.Tokens.z

    def point(self, p: Any) -> list[float]:
        x, y, z = (float(v) * self.mpu for v in p)
        return [x, z, -y] if self.z_up else [x, y, z]

    def direction(self, d: Any) -> list[float]:
        x, y, z = (float(v) for v in d)
        v = [x, z, -y] if self.z_up else [x, y, z]
        n = math.hypot(*v) or 1.0
        return [v[0] / n, v[1] / n, v[2] / n]


def _round(v: list[float]) -> list[float | int]:
    return [usd._clean(round(x, 6)) for x in v]


def read_foreign(file: Path, project: Path) -> tuple[dict[str, Any], list[str]]:
    """Their stage as a scene, as a .scene.json would parse to, and what couldn't
    come over (as notes)."""
    Gf, _, Usd, UsdGeom, UsdLux, _ = usd._pxr()
    stage = _stage(file)
    space = _Space(stage)
    blender = from_blender(stage)
    notes: list[str] = []
    rel = os.path.relpath(file, project).replace(os.sep, "/")
    name = usd.prim_name(Path(file).stem.split(".")[0]) or "model"
    raw: dict[str, Any] = {"geumul": 1, "units": "m", "objects": {name: {"source": rel}}}
    cache = UsdGeom.XformCache()
    lights: dict[str, Any] = {}
    camera: dict[str, Any] | None = None
    environment: dict[str, Any] | None = None
    for prim in stage.Traverse():
        t = prim.GetTypeName()
        if t in _LIGHTS:
            m = cache.GetLocalToWorldTransform(prim)
            at = space.point(m.ExtractTranslation())
            aim = space.direction(m.TransformDir(Gf.Vec3d(0, 0, -1)))
            lux = usd.gltf_intensity(prim, space.mpu)
            light: dict[str, Any]
            if t == "DistantLight":
                light = {"type": "directional", "intensity": 0.0, "direction": _round(aim)}
                if blender:
                    lux *= 4
            else:
                spot = prim.HasAPI(UsdLux.ShapingAPI) and prim.GetAttribute("inputs:shaping:cone:angle").HasAuthoredValue()  # fmt: skip
                light = {"type": "spot" if spot else "point", "intensity": 0.0, "at": _round(at)}
                if spot:
                    angle = float(prim.GetAttribute("inputs:shaping:cone:angle").Get())
                    light["angle"] = usd._clean(min(max(angle, 1.0), 89.0))
                    light["target"] = _round([a + d for a, d in zip(at, aim, strict=True)])
                if t != "SphereLight":
                    notes.append(f"{prim.GetPath()}: a {t} comes over as a point light")
            light["intensity"] = usd._clean(round(lux, 6))
            color = prim.GetAttribute("inputs:color")
            if color and color.HasAuthoredValue():
                light["color"] = usd._linear_to_hex(color.Get())
            lights[_unique(prim.GetName(), lights)] = light
        elif t == "DomeLight" and environment is None:
            tex = prim.GetAttribute("inputs:texture:file")
            path = tex.Get() if tex and tex.HasAuthoredValue() else None
            resolved = getattr(path, "resolvedPath", "") if path else ""
            environment = {"hdri": "studio", "intensity": usd._clean(round(usd.gltf_intensity(prim, 1.0), 6))}  # fmt: skip
            if resolved and Path(resolved).is_relative_to(project):
                environment["hdri"] = os.path.relpath(resolved, project).replace(os.sep, "/")
            elif path:
                notes.append(
                    f"{prim.GetPath()}: its HDRI {path.path} isn't in the project; the studio HDRI stands in"
                )
        elif t == "Camera" and camera is None:
            m = cache.GetLocalToWorldTransform(prim)
            at = space.point(m.ExtractTranslation())
            aim = space.direction(m.TransformDir(Gf.Vec3d(0, 0, -1)))
            cam = UsdGeom.Camera(prim)
            focal = cam.GetFocalLengthAttr().Get() or 50.0
            aperture = cam.GetVerticalApertureAttr().Get() or 15.2908
            camera = {
                "at": _round(at),
                "target": _round([a + d for a, d in zip(at, aim, strict=True)]),
                "fov": usd._clean(round(math.degrees(2 * math.atan(aperture / 2 / focal)), 4)),
            }
    if lights:
        raw["lights"] = lights
    raw["environment"] = environment or {"hdri": "studio", "intensity": 1}
    if camera:
        raw["camera"] = camera
    return raw, notes


def _unique(name: str, taken: dict[str, Any]) -> str:
    out, n = name, 2
    while out in taken:
        out, n = f"{name}{n}", n + 1
    return out


def write_model(w: Any, prim: Any, source: str, project: Path | None) -> None:
    """Under a USD object's prim: ``Model``, referencing the file, y-up and in
    metres, with its lights and cameras switched off. Written again whole each time."""
    if project is None:
        return
    file = (project / source).resolve()
    if not file.is_file():
        return
    model = w.stage.DefinePrim(f"{prim.GetPath()}/{MODEL}", "Xform")
    layer_dir = Path(w.stage.GetRootLayer().realPath or project).parent
    model.GetReferences().AddReference("./" + os.path.relpath(file, layer_dir).replace(os.sep, "/"))
    theirs = _stage(file)
    space = _Space(theirs)
    unit = space.mpu / w.UsdGeom.GetStageMetersPerUnit(w.stage)
    ft = w.Sdf.ValueTypeNames
    names = []
    if space.z_up:
        model.CreateAttribute("xformOp:rotateX:upAxis", ft.Double).Set(-90.0)
        names.append("xformOp:rotateX:upAxis")
    if not usd._close(unit, 1.0):
        model.CreateAttribute("xformOp:scale:units", ft.Double3).Set(w.Gf.Vec3d(unit, unit, unit))
        names.append("xformOp:scale:units")
    if names:
        w.UsdGeom.Xformable(model).CreateXformOpOrderAttr().Set(names)
    root = theirs.GetDefaultPrim()
    if not root:
        return
    for p in theirs.Traverse():
        if p.GetTypeName() in (*_LIGHTS, "DomeLight", "Camera"):
            inside = p.GetPath().MakeRelativePath(root.GetPath())
            w.stage.OverridePrim(model.GetPath().AppendPath(inside)).SetActive(False)


def open_usd(file: Path, project: Path, scene_file: Path) -> list[str]:
    """Writes a scene for their stage (see the module's notes). Returns the notes."""
    raw, notes = read_foreign(file, project)
    usd.convert(raw, scene_file, project=project)
    return notes
