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
"""

from __future__ import annotations

import math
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


def _doc(objects: list[dict[str, Any]], materials: list[str], generator: str) -> dict[str, Any]:
    """A glTF document of ``objects``: each {name, parts: [{triangles, box, material}]}."""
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
    return {
        "asset": {"version": "2.0", "generator": generator},
        "scenes": [{"nodes": list(range(len(nodes)))}],
        "nodes": nodes,
        "meshes": meshes,
        "accessors": accessors,
        "materials": [
            {"name": m, "pbrMetallicRoughness": {"metallicFactor": 0, "roughnessFactor": 1}}
            for m in materials
        ],
    }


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


def read_obj(file: Path) -> dict[str, Any]:
    """An OBJ's objects (``o`` and ``g``), each split by the material its faces use."""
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
    return _doc(objects, used, "OBJ")


def read_mesh(file: Path | str, ext: str | None = None) -> dict[str, Any]:
    """An STL or OBJ, described as ``read_gltf`` describes a GLB. ``ext`` says which, for a file
    whose name doesn't (a version's bytes, kept by hash)."""
    file = Path(file)
    ext = (ext or file.suffix).lower()
    if ext == ".stl":
        doc = read_stl(file)
    elif ext == ".obj":
        doc = read_obj(file)
    else:
        raise GltfError(f"{file.name} isn't an STL or OBJ file")
    return describe(str(file), file.stat().st_size, doc, None)
