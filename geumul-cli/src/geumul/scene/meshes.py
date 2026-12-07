# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""STL and OBJ read without Blender, for `geumul inspect` and a version's stats.

Each is read into the few glTF fields ``gltf.describe`` reads (nodes, meshes, accessors with
their counts, min and max, materials), so a report on an STL reads as one on a GLB. The numbers
are the ones the viewer shows, since it reads them the way three.js's STLLoader and OBJLoader do:

- STL is taken as Z-up, as 3D printing and CAD write it, and stood Y-up as the viewer stands
  it. Its units are whatever it was saved in: read as metres (``describe`` warns when a model is
  over 100 m across, which is how an STL in millimetres shows).
- OBJ is Y-up, as it's written. Each ``o`` or ``g`` is an object, as OBJLoader makes them, and
  ``usemtl`` names its materials. A polygon is split into a fan of triangles. Points aren't
  shared: three per triangle, as the loaders lay them out.
- An OBJ's ``mtllib`` files give its materials their color, see-through and shine, and name
  their textures, as MTLLoader reads them in the page. They're read only from inside the
  project (``root``), and only for a file in the project: a version's bytes have no folder.
"""

from __future__ import annotations

import math
import os
import struct
from pathlib import Path
from typing import Any

from geumul.scene.gltf import GltfError, describe

#: The formats read here, by extension.
MESH_FORMATS = (".stl", ".obj")


def _box() -> list[list[float]]:
    return [[math.inf] * 3, [-math.inf] * 3]


def _grow(box: list[list[float]], x: float, y: float, z: float) -> None:
    lo, hi = box
    if x < lo[0]:
        lo[0] = x
    if x > hi[0]:
        hi[0] = x
    if y < lo[1]:
        lo[1] = y
    if y > hi[1]:
        hi[1] = y
    if z < lo[2]:
        lo[2] = z
    if z > hi[2]:
        hi[2] = z


def _linear(c: float) -> float:
    """An sRGB channel (as an MTL writes Kd) as glTF's linear one."""
    return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4


def _material(
    name: str, look: dict[str, Any] | None, images: list[dict[str, Any]]
) -> dict[str, Any]:
    """A glTF material for an OBJ's ``usemtl`` name, from its MTL entry when there is one."""
    pbr: dict[str, Any] = {"metallicFactor": 0, "roughnessFactor": 1}
    out: dict[str, Any] = {"name": name, "pbrMetallicRoughness": pbr}
    if not look:
        return out
    alpha = look.get("d", 1.0)
    pbr["baseColorFactor"] = [*(_linear(c) for c in look.get("kd", [1.0, 1.0, 1.0])), alpha]
    if "ns" in look:
        # Blinn-Phong's exponent as a roughness, the usual way round
        pbr["roughnessFactor"] = round(min(1.0, max(0.05, math.sqrt(2 / (look["ns"] + 2)))), 3)
    if look.get("map"):
        images.append({"name": look["map"]})
        pbr["baseColorTexture"] = {"index": len(images) - 1}
    if alpha < 1:
        out["alphaMode"] = "BLEND"
    return out


def _doc(
    objects: list[dict[str, Any]],
    materials: list[str],
    generator: str,
    looks: dict[str, dict[str, Any]] | None = None,
) -> dict[str, Any]:
    """A glTF document of ``objects``: each {name, parts: [{triangles, box, material}]}, with
    ``looks`` (an MTL's entries by name) for the materials."""
    accessors: list[dict[str, Any]] = []
    meshes = []
    nodes = []
    for o in objects:
        prims = []
        for p in o["parts"]:
            lo, hi = p["box"]
            pos: dict[str, Any] = {"count": p["triangles"] * 3, "type": "VEC3"}
            if p["triangles"]:
                pos |= {"min": lo, "max": hi}
            accessors.append(pos)
            prim: dict[str, Any] = {"attributes": {"POSITION": len(accessors) - 1}}
            if p.get("material") is not None:
                prim["material"] = materials.index(p["material"])
            prims.append(prim)
        meshes.append({"name": o["name"], "primitives": prims})
        nodes.append({"name": o["name"], "mesh": len(meshes) - 1})
    images: list[dict[str, Any]] = []
    mats = [_material(m, (looks or {}).get(m), images) for m in materials]
    doc: dict[str, Any] = {
        "asset": {"version": "2.0", "generator": generator},
        "scenes": [{"nodes": list(range(len(nodes)))}],
        "nodes": nodes,
        "meshes": meshes,
        "accessors": accessors,
        "materials": mats,
    }
    if images:
        doc["images"] = images
        doc["textures"] = [{"source": i} for i in range(len(images))]
    return doc


def _inside(root: Path, file: Path) -> bool:
    try:
        file.resolve().relative_to(root.resolve())
    except ValueError:
        return False
    return True


#: How many values each map option takes, as MTLLoader reads them.
_MAP_OPTION_VALUES = {"-s": 3, "-o": 3, "-t": 3, "-mm": 2}


def read_mtl(file: Path) -> dict[str, dict[str, Any]]:
    """An MTL's materials by name: kd (its color), d (1 is solid), ns (shine) and map (map_Kd's
    file, as written)."""
    looks: dict[str, dict[str, Any]] = {}
    look: dict[str, Any] | None = None
    for line in file.read_text(encoding="utf-8", errors="replace").splitlines():
        head, _, rest = line.strip().partition(" ")
        rest = rest.strip()
        key = head.lower()
        try:
            if key == "newmtl":
                look = looks.setdefault(rest, {})
            elif look is None:
                continue
            elif key == "kd":
                look["kd"] = [float(v) for v in rest.split()[:3]]
            elif key == "d":
                look["d"] = float(rest.split()[0])
            elif key == "tr":
                look["d"] = 1 - float(rest.split()[0])
            elif key == "ns":
                look["ns"] = float(rest.split()[0])
            elif key == "map_kd" and rest:
                # options (-s 1 1 1, -bm 0.5…) come first; the file is the rest
                words = rest.split()
                while len(words) > 1 and words[0].startswith("-"):
                    del words[: 1 + _MAP_OPTION_VALUES.get(words[0], 1)]
                look["map"] = " ".join(words).replace("\\", "/")
        except (ValueError, IndexError):
            continue  # a value MTLLoader would make nothing of either
    return looks


def read_stl(file: Path) -> dict[str, Any]:
    """An STL, binary or text, as one object named for the file."""
    data = file.read_bytes()
    box = _box()
    tris = 0
    binary = len(data) >= 84 and 84 + 50 * struct.unpack_from("<I", data, 80)[0] == len(data)
    if binary:
        tris = struct.unpack_from("<I", data, 80)[0]
        # each record: a normal, three points, then two bytes of attributes
        for rec in struct.iter_unpack("<12fH", data[84:]):
            for i in (3, 6, 9):
                # Z-up to Y-up: (x, y, z) → (x, z, -y)
                _grow(box, rec[i], rec[i + 2], -rec[i + 1])
    else:
        if not data.lstrip()[:5].lower() == b"solid":
            raise GltfError(f"{file.name} isn't an STL file")
        points = 0
        for line in data.decode("utf-8", "replace").splitlines():
            parts = line.split()
            if len(parts) == 4 and parts[0].lower() == "vertex":
                try:
                    x, y, z = (float(v) for v in parts[1:])
                except ValueError:
                    raise GltfError(f"{file.name} has a point that isn't three numbers") from None
                _grow(box, x, z, -y)
                points += 1
        tris = points // 3
    name = file.stem
    return _doc([{"name": name, "parts": [{"triangles": tris, "box": box}]}], [], "STL")


def read_obj(file: Path, root: Path | None = None) -> dict[str, Any]:
    """An OBJ's objects (``o`` and ``g``), each split by the material its faces use. With
    ``root`` (the project), its ``mtllib`` files inside it give the materials their looks."""
    libraries: list[str] = []
    points: list[tuple[float, float, float]] = []
    objects: list[dict[str, Any]] = []
    materials: list[str] = []
    current: dict[str, Any] | None = None
    part: dict[str, Any] | None = None
    material: str | None = None

    def start(name: str) -> None:
        nonlocal current, part
        # OBJLoader starts a new object only once the one before has faces
        if current is not None and not any(p["triangles"] for p in current["parts"]):
            current["name"] = name
            return
        current = {"name": name, "parts": []}
        part = None
        objects.append(current)

    def face_part() -> dict[str, Any]:
        nonlocal part
        if current is None:
            start("")
        assert current is not None
        if part is None or part.get("material") != material:
            part = next((p for p in current["parts"] if p.get("material") == material), None)
            if part is None:
                part = {"triangles": 0, "box": _box(), "material": material}
                current["parts"].append(part)
        return part

    with file.open("r", encoding="utf-8", errors="replace") as f:
        for line in f:
            if not line or line[0] in "#\n":
                continue
            head, _, rest = line.strip().partition(" ")
            if head == "v":
                xyz = rest.split()[:3]
                try:
                    x, y, z = (float(v) for v in xyz)
                except ValueError:
                    raise GltfError(f"{file.name} has a point that isn't three numbers") from None
                points.append((x, y, z))
            elif head == "f":
                corners = []
                for c in rest.split():
                    try:
                        i = int(c.split("/", 1)[0])
                    except ValueError:
                        raise GltfError(f"{file.name} has a face that names no point") from None
                    i = i - 1 if i > 0 else len(points) + i
                    if not 0 <= i < len(points):
                        raise GltfError(f"{file.name} has a face whose point isn't there") from None
                    corners.append(points[i])
                if len(corners) < 3:
                    continue
                p = face_part()
                p["triangles"] += len(corners) - 2
                for x, y, z in corners:
                    _grow(p["box"], x, y, z)
            elif head in ("o", "g"):
                start(rest.strip())
            elif head == "mtllib":
                libraries.append(rest.strip().replace("\\", "/"))
            elif head == "usemtl":
                material = rest.strip() or None
                if material is not None and material not in materials:
                    materials.append(material)
    objects = [o for o in objects if any(p["triangles"] for p in o["parts"])]
    for o in objects:
        o["name"] = o["name"] or file.stem
        o["parts"] = [p for p in o["parts"] if p["triangles"]]
    used = [
        m for m in materials if any(p.get("material") == m for o in objects for p in o["parts"])
    ]
    looks: dict[str, dict[str, Any]] = {}
    for name in libraries:
        lib = Path(os.path.normpath(file.parent / name))
        if root is None or os.path.isabs(name) or not _inside(root, lib) or not lib.is_file():
            continue  # outside the project, or not there: the materials stay plain
        for k, v in read_mtl(lib).items():
            looks.setdefault(k, v)
    return _doc(objects, used, "OBJ", looks)


def read_usd(file: Path) -> dict[str, Any]:
    """A USD file's meshes, as usd-core composes them (references, sublayers and all), stood
    y-up and in metres: each Mesh prim with its triangles, box and bound UsdPreviewSurface."""
    from geumul.scene.usd import _pxr

    _, _, Usd, UsdGeom, _, UsdShade = _pxr()
    stage = Usd.Stage.Open(str(file))
    if stage is None:
        raise GltfError(f"USD can't read {file.name}")
    mpu = UsdGeom.GetStageMetersPerUnit(stage)
    z_up = UsdGeom.GetStageUpAxis(stage) == UsdGeom.Tokens.z
    cache = UsdGeom.XformCache()
    objects: list[dict[str, Any]] = []
    materials: list[str] = []
    looks: dict[str, dict[str, Any]] = {}
    from geumul.scene.usd_mesh import SHAPES, shape_mesh, triangles

    for prim in stage.Traverse():
        if prim.IsA(UsdGeom.Mesh):
            mesh = UsdGeom.Mesh(prim)
            counts = mesh.GetFaceVertexCountsAttr().Get() or []
            points = mesh.GetPointsAttr().Get() or []
        elif prim.GetTypeName() in SHAPES and (made := shape_mesh(prim)):
            # as the browser gets it (assets/display.usd_display)
            points, counts, _ = made
        else:
            continue
        m = cache.GetLocalToWorldTransform(prim)
        box = _box()
        for p in points:
            x, y, z = (float(v) * mpu for v in m.Transform(p))
            _grow(box, *((x, z, -y) if z_up else (x, y, z)))
        part: dict[str, Any] = {"triangles": triangles(list(counts)), "box": box}
        bound = UsdShade.MaterialBindingAPI(prim).ComputeBoundMaterial()[0]
        if bound:
            name = bound.GetPrim().GetName()
            if name not in materials:
                materials.append(name)
                looks[name] = _usd_look(bound)
            part["material"] = name
        objects.append({"name": prim.GetName(), "parts": [part]})
    doc = _doc(objects, materials, "USD")
    doc["materials"] = [looks[m] for m in materials]
    return doc


def _usd_look(material: Any) -> dict[str, Any]:
    """A UsdPreviewSurface as a glTF material: its colors are linear already."""
    pbr: dict[str, Any] = {"metallicFactor": 0, "roughnessFactor": 0.5}
    out: dict[str, Any] = {"name": material.GetPrim().GetName(), "pbrMetallicRoughness": pbr}
    shader = material.ComputeSurfaceSource()[0]
    if not shader:
        return out

    def value(name: str) -> Any:
        i = shader.GetInput(name)
        return i.Get() if i and not i.HasConnectedSource() else None

    color = value("diffuseColor")
    opacity = value("opacity")
    alpha = float(opacity) if opacity is not None else 1.0
    pbr["baseColorFactor"] = [
        *(float(c) for c in (color if color is not None else (0.18, 0.18, 0.18))),
        alpha,
    ]
    for key, name in (("roughnessFactor", "roughness"), ("metallicFactor", "metallic")):
        v = value(name)
        if v is not None:
            pbr[key] = round(float(v), 3)
    if alpha < 1:
        out["alphaMode"] = "BLEND"
    return out


def read_mesh(file: Path | str, ext: str | None = None, root: Path | None = None) -> dict[str, Any]:
    """An STL or OBJ, described as ``read_gltf`` describes a GLB. ``ext`` says which, for a file
    whose name doesn't (a version's bytes, kept by hash). ``root`` is the project, for an OBJ's
    MTL files."""
    file = Path(file)
    ext = (ext or file.suffix).lower()
    if ext == ".stl":
        doc = read_stl(file)
    elif ext == ".obj":
        doc = read_obj(file, root)
    else:
        raise GltfError(f"{file.name} isn't an STL or OBJ file")
    return describe(str(file), file.stat().st_size, doc, None)
