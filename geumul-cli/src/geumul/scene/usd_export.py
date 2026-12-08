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
import re
import shutil
import struct
import tempfile
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from geumul.scene import usd
from geumul.scene.paths import parse_path, set_at
from geumul.scene.shots import value_at
from geumul.scene.units import is_number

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
    also_frame: list[tuple[list[float], list[float]]] | None = None,
) -> Built:
    """Writes the package. ``models`` maps a GLB `source`, as the scene writes it, to its .usdz;
    ``hdri`` is the environment's file (None for none). ``also_frame`` is the world boxes, in
    meters, of what the package leaves out but the studio shows (left_out_boxes): the camera
    a view places is fit to them too."""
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
        if cam and not is_number(cam_raw.get("fov")):
            # the studio's lens when the scene names none (scene/validate.py's camera defaults):
            # without it the package has USD's own, a 50mm lens on a 15mm film back, about 17°
            size = cam_raw.get("size") if isinstance(cam_raw.get("size"), list) else [1600, 1200]
            usd.write_over(stage, scene, {"camera": {"fov": 35, "size": size}})
        if cam and "at" not in cam_raw:
            placed = frame_view(stage, cam_raw, also_frame)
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
# torus not at all). Here each becomes a Mesh, from scene/usd_mesh.py's one builder: the
# segments three.js draws it with in the studio, its normals smooth where the surface is curved.


def as_mesh(prim: Any, build: dict[str, Any], scene: dict[str, Any]) -> bool:
    """Makes a shape's prim a Mesh of it, keeping its place, scale and material. The sizes are
    the prim's own where the file writes the shape (a box's xformOp:scale:build stays), the
    scene's `build` for a torus. False if it can't."""
    from geumul.scene import usd_mesh

    Gf, _, _, UsdGeom = usd._pxr()[:4]
    kind = build.get("primitive")
    units = scene.get("units", "m") if isinstance(scene.get("units"), str) else "m"

    def own(n: str, default: float) -> float:
        v = prim.GetAttribute(n).Get() if prim.HasAttribute(n) else None
        return float(v) if v is not None else default

    try:
        if kind == "box":
            s = own("size", 2.0)
            geo = usd_mesh.box(s, s, s)
        elif kind == "sphere":
            geo = usd_mesh.sphere(own("radius", 1.0))
        elif kind in ("cylinder", "cone"):
            geo = usd_mesh.cylinder(own("radius", 1.0), own("height", 2.0), 0.0 if kind == "cone" else None)  # fmt: skip
        elif kind == "plane":
            geo = usd_mesh.plane(own("width", 2.0), own("length", 2.0))
        elif kind == "torus":
            geo = usd_mesh.torus(usd._length(build.get("radius", 1), units), usd._length(build.get("tube", 0.25), units))  # fmt: skip
        else:
            return False
    except (ValueError, TypeError, KeyError):
        return False
    for attr in ("size", "radius", "height", "axis", "width", "length", "extent"):
        if prim.HasAttribute(attr):
            prim.RemoveProperty(attr)
    prim.SetTypeName("Mesh")
    mesh = UsdGeom.Mesh(prim)
    mesh.CreatePointsAttr([Gf.Vec3f(*p) for p in geo.points])
    mesh.CreateFaceVertexCountsAttr(geo.counts)
    mesh.CreateFaceVertexIndicesAttr(geo.indices)
    mesh.CreateNormalsAttr([Gf.Vec3f(*n) for n in geo.normals])
    mesh.SetNormalsInterpolation(UsdGeom.Tokens.vertex)
    mesh.CreateSubdivisionSchemeAttr(UsdGeom.Tokens.none)
    mesh.CreateExtentAttr([Gf.Vec3f(*v) for v in geo.extent])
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


def frame_view(
    stage: Any, camera: dict[str, Any], also: list[tuple[list[float], list[float]]] | None = None
) -> dict[str, Any] | None:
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
    # what the package leaves out, as the studio still shows it: its box's corners, meters to units
    k = 1 / UsdGeom.GetStageMetersPerUnit(stage)
    for lo, hi in also or []:
        points += [
            (x * k, y * k, z * k)
            for x in (lo[0], hi[0])
            for y in (lo[1], hi[1])
            for z in (lo[2], hi[2])
        ]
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
                if n == 0 or x + (n - 128 if n > 128 else n) > width:
                    raise ValueError(f"{file.name}: a scanline's runs don't add up to its width")
                # a run, or n bytes as they are: written a channel at a time, every 4th byte
                at = slice(row + x * 4 + c, row + (x + (n - 128 if n > 128 else n)) * 4 + c, 4)
                if n > 128:
                    n -= 128
                    rgbe[at] = bytes((data[pos + 1],)) * n
                    pos += 2
                else:
                    rgbe[at] = data[pos + 1 : pos + 1 + n]
                    pos += 1 + n
                x += n
    # each exponent's scale once; an exponent of 0 is black
    scale = [0.0] + [math.ldexp(1.0, e - 136) for e in range(1, 256)]
    out = [0.0] * (width * height * 3)
    es = [scale[e] for e in rgbe[3::4]]
    for c in range(3):
        out[c::3] = [v * f for v, f in zip(rgbe[c::4], es, strict=True)]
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
    # zlib's default: 9 makes files about 1% smaller and takes 2.5 times as long
    return zlib.compress(bytes(t), 6)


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
    big = 65504.0  # a half float's largest
    rgb = [v if 0.0 <= v <= big else (big if v > big else 0.0) for v in rgb]  # NaN is 0 too
    pack = struct.Struct(f"<{width}e").pack
    blocks: list[bytes] = []
    for y0 in range(0, height, EXR_ZIP_LINES):
        raw = bytearray()
        for y in range(y0, min(y0 + EXR_ZIP_LINES, height)):
            row = rgb[y * width * 3 : (y + 1) * width * 3]
            for c in (2, 1, 0):  # B, G, R: channels in name order
                raw += pack(*row[c::3])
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


def left_out_boxes(
    root: Path, scene_file: Path, scene: dict[str, Any]
) -> list[tuple[list[float], list[float]]]:
    """The world boxes, in meters, of the visible objects a package leaves out (robots, .gltf
    and USD sources), placed as the studio places them, so the export's camera frames the
    scene the studio shows. ``scene`` is the one exported (``chosen``); one that can't be read
    is skipped: the camera frames the rest."""
    from geumul.scene.files import exists_file, resolve_ref
    from geumul.scene.gltf import (
        compose,
        empty_box,
        euler_xyz,
        expand_by_corners,
        multiply,
        read_gltf,
    )
    from geumul.scene.robot import Z_UP, is_robot, posed, robot_file, robot_values, robots_in
    from geumul.scene.validate import USD_KINDS, check_scene

    checked = check_scene(
        scene, lambda f: exists_file(resolve_ref(root, scene_file, f)), robots_in(root, scene_file)
    ).scene
    if not checked:
        return []
    boxes: list[tuple[list[float], list[float]]] = []
    for o in checked["objects"].values():
        src = o.get("source")
        if not o["visible"] or not isinstance(src, str) or src.lower().endswith(".glb"):
            continue
        file = resolve_ref(root, scene_file, src)
        if file is None or not file.is_file():
            continue
        m = compose(o["at"], euler_xyz(o["rotate"]), o["scale"])
        box = empty_box()
        try:
            if is_robot(src):
                rf = robot_file(root, file)
                p = posed(
                    rf, robot_values(rf, o.get("joints") or {}, checked["units"]), multiply(m, Z_UP)
                )
                box = p.box
            elif src.lower().endswith(USD_KINDS):
                lo, hi = _usd_box(file)
                expand_by_corners(box, lo, hi, m)
            else:
                info = read_gltf(file)
                expand_by_corners(box, info["min"], info["max"], m)
        except Exception:  # noqa: BLE001 - unreadable: framed without it
            continue
        if all(math.isfinite(v) for v in [*box["min"], *box["max"]]):
            boxes.append((list(box["min"]), list(box["max"])))
    return boxes


def _usd_box(file: Path) -> tuple[list[float], list[float]]:
    """A USD file's bounds in meters, Y up, as the studio shows it (made a GLB in Blender)."""
    Usd, UsdGeom = _pxr_module("Usd"), _pxr_module("UsdGeom")
    stage = Usd.Stage.Open(str(file))
    cache = UsdGeom.BBoxCache(
        Usd.TimeCode.Default(), [UsdGeom.Tokens.default_, UsdGeom.Tokens.render]
    )
    r = cache.ComputeWorldBound(stage.GetPseudoRoot()).ComputeAlignedRange()
    if r.IsEmpty():
        raise ValueError("no bounds")
    k = UsdGeom.GetStageMetersPerUnit(stage)
    lo, hi = [v * k for v in r.GetMin()], [v * k for v in r.GetMax()]
    if UsdGeom.GetStageUpAxis(stage) == UsdGeom.Tokens.z:
        # Z up to Y up: (x, y, z) → (x, z, -y)
        lo, hi = [lo[0], lo[2], -hi[1]], [hi[0], hi[2], -lo[1]]
    return lo, hi


def flatten_to_usd(package: Path, dest: Path) -> list[Path]:
    """A built package as one plain .usd layer (issue #179): its models inlined, every payload
    loaded and flattened in. Images can't live inside a .usd as they do in a .usdz, so each
    one the stage names (a model's textures, the environment's HDRI) is copied into
    ``<name>_assets/`` beside it, named from there. The files copied, in order."""
    Ar, Sdf, Usd = _pxr_module("Ar"), _pxr_module("Sdf"), _pxr_module("Usd")
    stage = Usd.Stage.Open(str(package), Usd.Stage.LoadAll)
    flat = stage.Flatten()
    folder = dest.parent / f"{dest.stem}_assets"
    copied: dict[str, str] = {}
    written: list[Path] = []
    resolver = Ar.GetResolver()

    def moved(value: Any) -> Any:
        if not isinstance(value, Sdf.AssetPath) or not value.path:
            return value
        at = value.resolvedPath or value.path
        if at not in copied:
            asset = resolver.OpenAsset(Ar.ResolvedPath(at))
            if asset is None:
                return value
            # the file's own name, made unique: two models may each have a base.png
            name = re.split(r"[/\[\]]", at.rstrip("]"))[-1] or "file"
            stem, dot, ext = name.rpartition(".")
            used = set(copied.values())
            n, candidate = 1, name
            while candidate in used:
                n += 1
                candidate = f"{stem}-{n}.{ext}" if dot else f"{name}-{n}"
            folder.mkdir(parents=True, exist_ok=True)
            (folder / candidate).write_bytes(asset.GetBuffer())
            written.append(folder / candidate)
            copied[at] = candidate
        return Sdf.AssetPath(f"./{folder.name}/{copied[at]}")

    def visit(path: Any) -> None:
        spec = flat.GetObjectAtPath(path)
        if not isinstance(spec, Sdf.AttributeSpec):
            return
        if spec.typeName not in (Sdf.ValueTypeNames.Asset, Sdf.ValueTypeNames.AssetArray):
            return
        if spec.HasDefaultValue():
            v = spec.default
            spec.default = (
                Sdf.AssetPathArray([moved(x) for x in v])
                if isinstance(v, Sdf.AssetPathArray)
                else moved(v)
            )
        for t in flat.ListTimeSamplesForPath(path):
            v = flat.QueryTimeSample(path, t)
            flat.SetTimeSample(
                path,
                t,
                Sdf.AssetPathArray([moved(x) for x in v])
                if isinstance(v, Sdf.AssetPathArray)
                else moved(v),
            )

    # flattened, a path inside the package is absolute: "…/s.usdz[hdri/studio.exr]", which Ar opens
    flat.Traverse(Sdf.Path.absoluteRootPath, visit)
    dest.parent.mkdir(parents=True, exist_ok=True)
    part = dest.with_name(f".{dest.stem}.{os.getpid()}.tmp.usdc")
    try:
        flat.Export(str(part))
        part.replace(dest)
    except BaseException:
        part.unlink(missing_ok=True)
        raise
    return written
