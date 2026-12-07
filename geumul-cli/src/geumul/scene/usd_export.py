# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""A scene as one .usdz that other tools open whole: `geumul export <scene> --usdz`.

The scene's own USD (scene/usd.py's writer) holds a GLB model as an empty transform
with a `geumul:source`, since USD can't read GLB. Here each GLB model comes in as a
payload of its .usdz (made by Blender, toolkit/export.py), scaled from its meters to
the scene's units, so usdview, Blender and Quick Look see the model. A shape (box,
sphere, cylinder, cone, plane, torus) becomes a mesh with three.js's segments, since
some tools draw only meshes. A camera placed by `view` and `fit` is given the place the
studio frames it from, and the studio's near and far. The environment's HDRI goes in as
an EXR (a package can't hold .hdr), the built-in `studio` one too (web/public/hdri/studio.exr,
drawn from three.js's RoomEnvironment by scripts/studio_hdri.py). A shot is baked: a
time sample every frame, as scene/shots.py plays it, so a tool that only interpolates
straight between samples still plays the studio's curves. Variants and the other shots
are left out: a stage has one timeline, and the package shows one version of the scene.

What it can't carry is said, not dropped quietly: a model that isn't a GLB, a robot.
"""

from __future__ import annotations

import math
import os
import shutil
import struct
import tempfile
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from geumul.scene import usd
from geumul.scene.paths import parse_path, set_at
from geumul.scene.shots import value_at

#: The folder in the package the environment's image goes in.
HDRI_DIR = "hdri"
#: The most points a framing reads; beyond it, every n-th (web/src/studio/framing.ts's MAX_POINTS).
MAX_POINTS = 60_000
#: The camera's near and far, in meters: the render page's (web/src/render/main.ts).
NEAR_M, FAR_M = 0.01, 1000.0


@dataclass
class Model:
    """A GLB model's .usdz, as the export uses it: its file, and how many meters a unit is in it."""

    usdz: Path
    meters_per_unit: float


@dataclass
class Built:
    """What went into the package, and what didn't."""

    file: Path
    objects: int = 0
    models: list[str] = field(default_factory=list)
    hdri: str | None = None
    shot: str | None = None
    frames: int = 0
    variant: str | None = None
    left_out: list[str] = field(default_factory=list)


def _pxr_module(name: str) -> Any:
    """One of usd-core's modules (pxr.<name>), untyped, as usd.py's _pxr() hands them out."""
    import importlib

    return importlib.import_module(f"pxr.{name}")


def chosen(raw: dict[str, Any], variant: str | None) -> dict[str, Any]:
    """The scene with a variant's changes in, and without the variants and shots sections."""
    variants: dict[str, Any] = raw["variants"] if isinstance(raw.get("variants"), dict) else {}
    out = {k: v for k, v in raw.items() if k not in usd.LAYERED}
    if variant is None:
        return out
    if variant not in variants:
        have = ", ".join(variants) or "none"
        raise ValueError(f'the scene has no variant "{variant}" (its variants: {have})')
    over = variants[variant]
    return usd._merge(out, over) if isinstance(over, dict) else out


def glb_sources(raw: dict[str, Any]) -> dict[str, str]:
    """Each object's GLB `source`, by object name."""
    objects: dict[str, Any] = raw["objects"] if isinstance(raw.get("objects"), dict) else {}
    return {
        name: obj["source"]
        for name, obj in objects.items()
        if isinstance(obj, dict)
        and isinstance(obj.get("source"), str)
        and obj["source"].lower().endswith(".glb")
    }


def build(
    raw: dict[str, Any],
    out: Path,
    *,
    models: dict[str, Model],
    hdri: Path | None,
    shot: str | None = None,
    variant: str | None = None,
) -> Built:
    """Writes the package. ``models`` maps a GLB `source`, as the scene writes it, to its .usdz;
    ``hdri`` is the environment's file (None for none)."""
    _, Sdf, Usd, UsdGeom, _, _ = usd._pxr()
    UsdUtils = _pxr_module("UsdUtils")

    scene = chosen(raw, variant)
    built = Built(out, variant=variant)
    objects: dict[str, Any] = scene["objects"] if isinstance(scene.get("objects"), dict) else {}
    built.objects = len(objects)
    for name, obj in objects.items():
        if not isinstance(obj, dict) or not isinstance(obj.get("source"), str):
            continue
        src = obj["source"]
        if src.lower().endswith(".glb"):
            continue
        kind = "a robot" if src.lower().endswith((".urdf", ".xml")) else f"a {Path(src).suffix}"
        built.left_out.append(f"{name} ({src}): {kind}, and only GLB models are exported")

    with tempfile.TemporaryDirectory(prefix="geumul-usdz-") as tmp:
        here = Path(tmp)
        top = here / "scene.usda"
        layer = Sdf.Layer.CreateNew(str(top))
        stage = Usd.Stage.Open(layer)
        usd.write_base(stage, scene)
        world = stage.GetPrimAtPath("/World")
        stage.SetDefaultPrim(world)
        UsdGeom.SetStageUpAxis(stage, UsdGeom.Tokens.y)
        stage_mpu = UsdGeom.GetStageMetersPerUnit(stage)

        # the camera sees what the studio's does, 1 cm to 1 km: USD's own default starts at 1 unit,
        # which hides anything nearer than a meter in a meters scene
        cam = stage.GetPrimAtPath("/World/Camera")
        if cam:
            c = UsdGeom.Camera(cam)
            c.CreateClippingRangeAttr().Set((NEAR_M / stage_mpu, FAR_M / stage_mpu))
            # the frame's shape too: USD's default film back has a ratio of its own, and a tool
            # that fits the frame across (Blender) would see a different view
            size = cam_size(scene)
            vertical = c.GetVerticalApertureAttr().Get()
            if size and vertical:
                c.CreateHorizontalApertureAttr().Set(float(vertical) * size[0] / size[1])

        # each GLB model as a payload of its .usdz, under its object, from meters to the scene's units
        w = usd.Writer(stage, scene)

        # shapes as meshes: Quick Look draws only meshes, and Blender colors only meshes
        for name, obj in objects.items():
            if isinstance(obj, dict) and isinstance(obj.get("build"), dict):
                prim = stage.GetPrimAtPath(w.object_path(name, obj))
                if prim and not as_mesh(prim, obj["build"], scene):
                    built.left_out.append(f"{name}: a {obj['build'].get('primitive')} that couldn't be made a mesh")  # fmt: skip

        copied: dict[Path, str] = {}
        for name, src in glb_sources(scene).items():
            m = models.get(src)
            if m is None:
                built.left_out.append(f"{name} ({src}): no .usdz of it was made")
                continue
            if m.usdz not in copied:
                rel = f"models/{len(copied)}-{m.usdz.name}"
                (here / rel).parent.mkdir(parents=True, exist_ok=True)
                shutil.copyfile(m.usdz, here / rel)
                copied[m.usdz] = rel
                built.models.append(src)
            holder = UsdGeom.Xform.Define(stage, f"{w.object_path(name, objects[name])}/model")
            holder.GetPrim().GetPayloads().AddPayload(f"./{copied[m.usdz]}")
            k = m.meters_per_unit / stage_mpu
            if abs(k - 1) > 1e-9:
                holder.AddScaleOp().Set((k, k, k))

        # a camera placed by a view and a fit, as the studio frames it: other tools need a place
        cam_raw: dict[str, Any] = scene["camera"] if isinstance(scene.get("camera"), dict) else {}
        if cam and "at" not in cam_raw:
            placed = frame_view(stage, cam_raw)
            if placed is not None:
                usd.write_over(stage, scene, {"camera": placed})

        # the environment's HDRI, as a file the dome light reads
        dome = stage.GetPrimAtPath("/World/Environment")
        if hdri is not None and dome:
            (here / HDRI_DIR).mkdir(parents=True, exist_ok=True)
            image = hdri_as_exr(hdri, here / HDRI_DIR)
            rel = f"{HDRI_DIR}/{image.name}"
            if image.parent != here / HDRI_DIR:
                shutil.copyfile(image, here / rel)
            dome.GetAttribute("inputs:texture:file") or dome.CreateAttribute(
                "inputs:texture:file", Sdf.ValueTypeNames.Asset
            )
            dome.GetAttribute("inputs:texture:file").Set(Sdf.AssetPath(f"./{rel}"))
            dome.CreateAttribute("inputs:texture:format", Sdf.ValueTypeNames.Token).Set("latlong")
            built.hdri = image.name

        # a shot, baked: every track's value at every frame
        shots: dict[str, Any] = raw["shots"] if isinstance(raw.get("shots"), dict) else {}
        if shot is not None:
            s = shots.get(shot)
            if not isinstance(s, dict):
                have = ", ".join(shots) or "none"
                raise ValueError(f'the scene has no shot "{shot}" (its shots: {have})')
            fps = float(s.get("fps") or 24)
            frames = max(1, round(float(s["duration"]) * fps))
            tracks: dict[str, Any] = s["tracks"] if isinstance(s.get("tracks"), dict) else {}
            for i in range(frames + 1):
                t = i / fps
                over: dict[str, Any] = {}
                for path_text, keys in tracks.items():
                    if isinstance(keys, list) and keys:
                        over = set_at(over, parse_path(path_text), value_at(keys, t))
                if over:
                    usd.write_over(stage, scene, over, time=t)
            stage.SetTimeCodesPerSecond(usd.TCPS)
            stage.SetFramesPerSecond(fps)
            stage.SetStartTimeCode(0)
            stage.SetEndTimeCode(frames / fps * usd.TCPS)
            built.shot, built.frames = shot, frames + 1
        others = [n for n in shots if n != shot]
        if others:
            # a package has one timeline: a still unless --shot names a shot
            built.left_out.append(
                f"the shot{'s' if len(others) > 1 else ''} {', '.join(others)}"
                f" (--shot {others[0]} bakes {'it' if len(others) == 1 else 'one'} in)"
            )
        layer.Save()

        out.parent.mkdir(parents=True, exist_ok=True)
        part = out.with_name(f".{out.name}.{os.getpid()}.tmp.usdz")
        try:
            if not UsdUtils.CreateNewUsdzPackage(Sdf.AssetPath(str(top)), str(part)):
                raise RuntimeError("usd-core couldn't make the package")
            part.replace(out)
        finally:
            part.unlink(missing_ok=True)
    return built


# ── shapes as meshes ──────────────────────────────────────────────────────────
# The scene's file writes a box, sphere, cylinder, cone and plane as USD's own shapes (and a
# torus not at all). Here each becomes a Mesh, with the segments three.js draws it with in the
# studio (web/src/studio/scene-view.ts), its normals smooth where the surface is curved.

Vec = tuple[float, float, float]
Face = tuple[list[int], Vec]  # its points, and which way out is


def _v3(v: list[float]) -> Vec:
    return (v[0], v[1], v[2])


def _box(x: float, y: float, z: float) -> tuple[list[Vec], list[Vec], list[Face]]:
    pts: list[Vec] = []
    nrm: list[Vec] = []
    faces: list[Face] = []
    for axis in range(3):
        for sign in (-1.0, 1.0):
            n = _v3([sign if i == axis else 0.0 for i in range(3)])
            a, b = [i for i in range(3) if i != axis]
            corners = []
            for u, v in ((-1, -1), (1, -1), (1, 1), (-1, 1)):
                p = [0.0, 0.0, 0.0]
                p[axis] = sign * (x, y, z)[axis] / 2
                p[a] = u * (x, y, z)[a] / 2
                p[b] = v * (x, y, z)[b] / 2
                corners.append(len(pts))
                pts.append((p[0], p[1], p[2]))
                nrm.append(n)
            faces.append((corners, n))
    return pts, nrm, faces


def _lathe(profile: list[tuple[float, float, float, float]], sides: int) -> tuple[list[Vec], list[Vec], list[Face]]:  # fmt: skip
    """A surface turned about Y: ``profile`` is (radius, y, normal's radius part, normal's y)
    from one end to the other; each ring has its own points, so normals stay per ring."""
    pts: list[Vec] = []
    nrm: list[Vec] = []
    faces: list[Face] = []
    for r, y, nr, ny in profile:
        for i in range(sides + 1):
            a = 2 * math.pi * i / sides
            pts.append((r * math.sin(a), y, r * math.cos(a)))
            nrm.append((nr * math.sin(a), ny, nr * math.cos(a)))
    for j in range(len(profile) - 1):
        for i in range(sides):
            q = [j * (sides + 1) + i, j * (sides + 1) + i + 1, (j + 1) * (sides + 1) + i + 1, (j + 1) * (sides + 1) + i]  # fmt: skip
            faces.append((q, _v3([sum(nrm[k][c] for k in q) for c in range(3)])))
    return pts, nrm, faces


def _cap(r: float, y: float, up: float, sides: int, at: int) -> tuple[list[Vec], list[Vec], list[Face]]:  # fmt: skip
    pts: list[Vec] = [(0.0, y, 0.0)]
    pts += [(r * math.sin(2 * math.pi * i / sides), y, r * math.cos(2 * math.pi * i / sides)) for i in range(sides)]  # fmt: skip
    nrm: list[Vec] = [(0.0, up, 0.0)] * (sides + 1)
    faces: list[Face] = [([at, at + 1 + i, at + 1 + (i + 1) % sides], (0.0, up, 0.0)) for i in range(sides)]  # fmt: skip
    return pts, nrm, faces


def shape_mesh(kind: str, size: dict[str, Any]) -> tuple[list[Vec], list[Vec], list[Face]] | None:
    """A shape's points, normals and faces, in its own space, as three.js builds it."""
    if kind == "box":
        return _box(*size["size"])
    if kind == "sphere":
        r, rows = size["radius"], 24
        profile = []
        for j in range(rows + 1):
            t = math.pi * j / rows
            profile.append((r * math.sin(t), r * math.cos(t), math.sin(t), math.cos(t)))
        return _lathe(profile, 48)
    if kind in ("cylinder", "cone"):
        r, h = size["radius"], size["height"]
        top = 0.0 if kind == "cone" else r
        slope = math.hypot(h, r - top) or 1.0
        nr, ny = h / slope, (r - top) / slope
        pts, nrm, faces = _lathe([(top, h / 2, nr, ny), (r, -h / 2, nr, ny)], 48)
        caps = [(-h / 2, -1.0)] + ([] if kind == "cone" else [(h / 2, 1.0)])
        for y, up in caps:
            p, n, f = _cap(r, y, up, 48, len(pts))
            pts, nrm, faces = pts + p, nrm + n, faces + f
        return pts, nrm, faces
    if kind == "plane":
        w, d = size["size"]
        pts: list[Vec] = [(-w / 2, 0.0, -d / 2), (w / 2, 0.0, -d / 2), (w / 2, 0.0, d / 2), (-w / 2, 0.0, d / 2)]  # fmt: skip
        return pts, [(0.0, 1.0, 0.0)] * 4, [([0, 1, 2, 3], (0.0, 1.0, 0.0))]
    if kind == "torus":
        big, tube, rings, around = size["radius"], size["tube"], 24, 64
        pts, nrm, faces = [], [], []
        for j in range(rings + 1):
            v = 2 * math.pi * j / rings
            for i in range(around + 1):
                u = 2 * math.pi * i / around
                pts.append(((big + tube * math.cos(v)) * math.cos(u), (big + tube * math.cos(v)) * math.sin(u), tube * math.sin(v)))  # fmt: skip
                nrm.append((math.cos(v) * math.cos(u), math.cos(v) * math.sin(u), math.sin(v)))
        for j in range(rings):
            for i in range(around):
                q = [j * (around + 1) + i, j * (around + 1) + i + 1, (j + 1) * (around + 1) + i + 1, (j + 1) * (around + 1) + i]  # fmt: skip
                faces.append((q, _v3([sum(nrm[k][c] for k in q) for c in range(3)])))
        return pts, nrm, faces
    return None


def as_mesh(prim: Any, build: dict[str, Any], scene: dict[str, Any]) -> bool:
    """Makes a shape's prim a Mesh of it, keeping its place, scale and material. The sizes are
    the prim's own where the file writes the shape (a box's xformOp:scale:build stays), the
    scene's `build` for a torus. False if it can't."""
    Gf, Sdf, _, UsdGeom = usd._pxr()[:4]
    kind = build.get("primitive")
    units = scene.get("units", "m") if isinstance(scene.get("units"), str) else "m"

    def own(n: str, default: float) -> float:
        v = prim.GetAttribute(n).Get() if prim.HasAttribute(n) else None
        return float(v) if v is not None else default

    try:
        if kind == "box":
            s = own("size", 2.0)
            size: dict[str, Any] = {"size": (s, s, s)}
        elif kind in ("sphere", "cylinder", "cone"):
            size = {"radius": own("radius", 1.0), "height": own("height", 2.0)}
        elif kind == "plane":
            size = {"size": (own("width", 2.0), own("length", 2.0))}
        elif kind == "torus":
            size = {"radius": usd._length(build.get("radius", 1), units), "tube": usd._length(build.get("tube", 0.25), units)}  # fmt: skip
        else:
            return False
        made = shape_mesh(kind, size)
    except (ValueError, TypeError, KeyError):
        return False
    if made is None:
        return False
    pts, nrm, faces = made
    counts, indices = [], []

    def turn(i: int, j: int, k: int) -> Vec:
        a, b, c = pts[i], pts[j], pts[k]
        e1 = (b[0] - a[0], b[1] - a[1], b[2] - a[2])
        e2 = (c[0] - a[0], c[1] - a[1], c[2] - a[2])
        return (
            e1[1] * e2[2] - e1[2] * e2[1],
            e1[2] * e2[0] - e1[0] * e2[2],
            e1[0] * e2[1] - e1[1] * e2[0],
        )

    for q, out in faces:
        # the face's widest triangle: at a sphere's pole a quad has two points in one place
        tris = [(q[0], q[1], q[2])] if len(q) == 3 else [(q[0], q[1], q[2]), (q[0], q[2], q[3]), (q[1], q[2], q[3])]  # fmt: skip
        n = max((turn(*t) for t in tris), key=lambda v: v[0] * v[0] + v[1] * v[1] + v[2] * v[2])
        if n[0] * out[0] + n[1] * out[1] + n[2] * out[2] < 0:
            q = list(reversed(q))
        counts.append(len(q))
        indices += q
    for attr in ("size", "radius", "height", "axis", "width", "length", "extent"):
        if prim.HasAttribute(attr):
            prim.RemoveProperty(attr)
    prim.SetTypeName("Mesh")
    mesh = UsdGeom.Mesh(prim)
    mesh.CreatePointsAttr([Gf.Vec3f(*p) for p in pts])
    mesh.CreateFaceVertexCountsAttr(counts)
    mesh.CreateFaceVertexIndicesAttr(indices)
    mesh.CreateNormalsAttr([Gf.Vec3f(*n) for n in nrm])
    mesh.SetNormalsInterpolation(UsdGeom.Tokens.vertex)
    mesh.CreateSubdivisionSchemeAttr(UsdGeom.Tokens.none)
    xs, ys, zs = zip(*pts, strict=True)
    mesh.CreateExtentAttr(
        [Gf.Vec3f(min(xs), min(ys), min(zs)), Gf.Vec3f(max(xs), max(ys), max(zs))]
    )
    return True


def cam_size(scene: dict[str, Any]) -> tuple[float, float] | None:
    """The camera's frame, in pixels: its width and height."""
    cam = scene.get("camera")
    size = cam.get("size") if isinstance(cam, dict) else None
    if (
        isinstance(size, list)
        and len(size) == 2
        and all(isinstance(x, int | float) and x > 0 for x in size)
    ):
        return float(size[0]), float(size[1])
    return None


def frame_view(stage: Any, camera: dict[str, Any]) -> dict[str, Any] | None:
    """Where the studio's camera stands for a scene placed by `view` and `fit`, as
    web/src/studio/framing.ts's fitPoints finds it: { at, target } in the stage's units.
    Its points are every visible mesh's (models' too), as the studio's are; a shape that
    isn't a mesh gives the corners of its bounds."""
    from geumul.render.jobs import angles

    Usd, UsdGeom = _pxr_module("Usd"), _pxr_module("UsdGeom")
    top = stage.GetPrimAtPath("/World/Objects")
    if not top:
        return None
    Gf = _pxr_module("Gf")
    xforms = UsdGeom.XformCache(Usd.TimeCode.Default())
    cache = UsdGeom.BBoxCache(
        Usd.TimeCode.Default(), [UsdGeom.Tokens.default_, UsdGeom.Tokens.render]
    )
    meshes: list[tuple[Any, Any]] = []
    points: list[tuple[float, float, float]] = []
    for prim in Usd.PrimRange(top):
        if not prim.IsA(UsdGeom.Gprim):
            continue
        if UsdGeom.Imageable(prim).ComputeVisibility() == UsdGeom.Tokens.invisible:
            continue
        own = (
            UsdGeom.PointBased(prim).GetPointsAttr().Get() if prim.IsA(UsdGeom.PointBased) else None
        )
        if own:
            meshes.append((xforms.GetLocalToWorldTransform(prim), own))
            continue
        box = cache.ComputeWorldBound(prim).ComputeAlignedRange()
        if box.IsEmpty():
            continue
        lo, hi = box.GetMin(), box.GetMax()
        points += [
            (x, y, z) for x in (lo[0], hi[0]) for y in (lo[1], hi[1]) for z in (lo[2], hi[2])
        ]
    every = max(1, math.ceil(sum(len(own) for _, own in meshes) / MAX_POINTS))
    for to_world, own in meshes:
        for p in own[::every]:
            q = to_world.Transform(Gf.Vec3d(*p))
            points.append((q[0], q[1], q[2]))
    if not points:
        return None
    view = camera.get("view", "iso")
    try:
        az, el = (math.radians(a) for a in angles(view))
    except (KeyError, TypeError, ValueError):
        return None
    back = (math.sin(az) * math.cos(el), math.sin(el), math.cos(az) * math.cos(el))
    world_up = (0.0, 0.0, -1.0) if abs(back[1]) > 0.999 else (0.0, 1.0, 0.0)

    def cross(a: tuple[float, ...], b: tuple[float, ...]) -> tuple[float, float, float]:
        return (a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0])

    def norm(v: tuple[float, ...]) -> tuple[float, float, float]:
        n = math.sqrt(sum(x * x for x in v)) or 1.0
        return (v[0] / n, v[1] / n, v[2] / n)

    def dot(a: tuple[float, ...], b: tuple[float, ...]) -> float:
        return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]

    right = norm(cross(world_up, back))
    up = norm(cross(back, right))
    fov = float(camera.get("fov", 35))
    size: list[Any] = camera["size"] if isinstance(camera.get("size"), list) else [1600, 1200]
    aspect = float(size[0]) / float(size[1])
    tan_v = math.tan(math.radians(fov) / 2) * float(camera.get("fit", 0.8))
    tan_h = tan_v * aspect

    def distance_for(t: tuple[float, ...]) -> float:
        d = 0.0
        for p in points:
            rel = (p[0] - t[0], p[1] - t[1], p[2] - t[2])
            x, y, z = abs(dot(rel, right)), abs(dot(rel, up)), dot(rel, back)
            d = max(d, z + x / tan_h, z + y / tan_v)
        return d

    xs, ys, zs = zip(*points, strict=True)
    target = ((min(xs) + max(xs)) / 2, (min(ys) + max(ys)) / 2, (min(zs) + max(zs)) / 2)
    distance = distance_for(target)
    sx, sy = [], []
    for p in points:
        rel = (p[0] - target[0], p[1] - target[1], p[2] - target[2])
        depth = max(distance - dot(rel, back), 1e-6)
        sx.append(dot(rel, right) / depth)
        sy.append(dot(rel, up) / depth)
    mx, my = (min(sx) + max(sx)) / 2 * distance, (min(sy) + max(sy)) / 2 * distance
    target = tuple(target[i] + right[i] * mx + up[i] * my for i in range(3))
    mpu = UsdGeom.GetStageMetersPerUnit(stage)
    distance = max(distance_for(target), 0.05 / mpu)
    at = [target[i] + back[i] * distance for i in range(3)]
    return {"at": [round(v, 6) for v in at], "target": [round(v, 6) for v in target]}


def check(file: Path) -> list[str]:
    """What usd-core's validators (usdchecker's) find wrong with a package, a line each:
    the USDZ rules (file types, packaging, encapsulation), composition, and the schemas'
    own. usd-core has no ARKit rules, so this doesn't speak for Quick Look."""
    Usd, V = _pxr_module("Usd"), _pxr_module("UsdValidation")
    # each schema module brings its validators with it
    for m in ("UsdGeom", "UsdShade", "UsdLux", "UsdSkel", "UsdUtils", "UsdMedia", "UsdPhysics"):
        _pxr_module(m)
    validators = V.ValidationRegistry().GetOrLoadAllValidators()
    stage = Usd.Stage.Open(str(file))
    found = V.ValidationContext(validators).Validate(stage)
    return [
        f"{e.GetValidator().GetMetadata().name if e.GetValidator() else 'usd'}: {e.GetMessage()}"
        for e in found
        if e.GetType() in (V.ValidationErrorType.Error, V.ValidationErrorType.Warn)
    ]


# ── environment images ────────────────────────────────────────────────────────
# A package may hold an .exr but not an .hdr (usd-core's FileExtensionValidator), so an .hdr is
# turned into one. Both are small formats, written here so no image library is needed.


def read_hdr(file: Path) -> tuple[int, int, list[float]]:
    """A Radiance .hdr (RGBE, run-length encoded or flat): width, height, and linear RGB
    floats, top row first."""
    data = file.read_bytes()
    end = data.find(b"\n\n")
    if not data.startswith((b"#?RADIANCE", b"#?RGBE")) or end < 0:
        raise ValueError(f"{file.name} isn't a Radiance .hdr")
    head = data[:end].decode("ascii", "replace")
    if "FORMAT=32-bit_rle_rgbe" not in head:
        raise ValueError(f"{file.name} isn't RGBE (only 32-bit_rle_rgbe is read)")
    i = data.index(b"\n", end + 2)
    size = data[end + 2 : i].decode().split()
    if len(size) != 4 or size[0] != "-Y" or size[2] != "+X":
        raise ValueError(f"{file.name}: only -Y H +X W .hdr files are read")
    height, width = int(size[1]), int(size[3])
    pos = i + 1
    rgbe = bytearray(width * height * 4)
    for y in range(height):
        row = y * width * 4
        new_rle = 8 <= width <= 0x7FFF and data[pos] == 2 and data[pos + 1] == 2 and not data[pos + 2] & 0x80  # fmt: skip
        if not new_rle:
            rgbe[row : row + width * 4] = data[pos : pos + width * 4]
            pos += width * 4
            continue
        pos += 4
        for c in range(4):
            x = 0
            while x < width:
                n = data[pos]
                pos += 1
                if n > 128:
                    n -= 128
                    v = data[pos]
                    pos += 1
                    for k in range(n):
                        rgbe[row + (x + k) * 4 + c] = v
                else:
                    for k in range(n):
                        rgbe[row + (x + k) * 4 + c] = data[pos + k]
                    pos += n
                x += n
    out = [0.0] * (width * height * 3)
    for p in range(width * height):
        e = rgbe[p * 4 + 3]
        if e:
            f = math.ldexp(1.0, e - 136)
            out[p * 3] = rgbe[p * 4] * f
            out[p * 3 + 1] = rgbe[p * 4 + 1] * f
            out[p * 3 + 2] = rgbe[p * 4 + 2] * f
    return width, height, out


#: Scanlines in one ZIP-compressed block of an EXR: OpenEXR's own number for ZIP.
EXR_ZIP_LINES = 16


def exr_zip(raw: bytes) -> bytes:
    """OpenEXR's ZIP compression of one block: the bytes split into even and odd halves,
    each byte stored as its difference from the one before, then zlib."""
    import zlib

    t = bytearray(raw[0::2] + raw[1::2])
    prev = t[0] if t else 0
    for k in range(1, len(t)):
        here = t[k]
        t[k] = (here - prev + 128 + 256) & 0xFF
        prev = here
    return zlib.compress(bytes(t), 9)


def write_exr(file: Path, width: int, height: int, rgb: list[float]) -> None:
    """An OpenEXR file of linear RGB, half floats, ZIP-compressed 16 scanlines at a time:
    what every EXR reader reads. ``rgb`` is top row first."""

    def attr(name: str, kind: str, value: bytes) -> bytes:
        return name.encode() + b"\0" + kind.encode() + b"\0" + struct.pack("<i", len(value)) + value

    half = 1  # pixel type HALF
    channels = b"".join(
        c.encode() + b"\0" + struct.pack("<iB3xii", half, 0, 1, 1) for c in ("B", "G", "R")
    )
    box = struct.pack("<iiii", 0, 0, width - 1, height - 1)
    header = (
        struct.pack("<ii", 20000630, 2)
        + attr("channels", "chlist", channels + b"\0")
        + attr("compression", "compression", b"\3")  # ZIP
        + attr("dataWindow", "box2i", box)
        + attr("displayWindow", "box2i", box)
        + attr("lineOrder", "lineOrder", b"\0")
        + attr("pixelAspectRatio", "float", struct.pack("<f", 1.0))
        + attr("screenWindowCenter", "v2f", struct.pack("<ff", 0.0, 0.0))
        + attr("screenWindowWidth", "float", struct.pack("<f", 1.0))
        + b"\0"
    )
    biggest = 65504.0
    pack = struct.Struct(f"<{width}e").pack
    blocks: list[bytes] = []
    for y0 in range(0, height, EXR_ZIP_LINES):
        raw = bytearray()
        for y in range(y0, min(y0 + EXR_ZIP_LINES, height)):
            row = rgb[y * width * 3 : (y + 1) * width * 3]
            for c in (2, 1, 0):  # B, G, R: channels in name order
                raw += pack(*(min(max(v, 0.0), biggest) for v in row[c::3]))
        packed = exr_zip(bytes(raw))
        data = (
            packed if len(packed) < len(raw) else bytes(raw)
        )  # a block that doesn't shrink is stored as it is
        blocks.append(struct.pack("<ii", y0, len(data)) + data)
    at = len(header) + 8 * len(blocks)
    offsets = []
    for b in blocks:
        offsets.append(at)
        at += len(b)
    file.write_bytes(header + struct.pack(f"<{len(blocks)}Q", *offsets) + b"".join(blocks))


def hdri_as_exr(file: Path, into: Path) -> Path:
    """The environment's image as a file a package may hold: an .exr as it is, an .hdr turned
    into one. Returns the file to package."""
    if file.suffix.lower() == ".exr":
        return file
    width, height, rgb = read_hdr(file)
    into.mkdir(parents=True, exist_ok=True)
    out = into / f"{file.stem}.exr"
    write_exr(out, width, height, rgb)
    return out
