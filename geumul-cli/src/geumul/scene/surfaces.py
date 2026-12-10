# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""A thing's working height: its seat's, its tabletop's. That's the highest flat,
upward-facing part of it that covers a good share of its footprint, so a sofa's arms or
a chair's back aren't taken for its seat, and the floor-level feet of a table aren't its
top. Measured from its bottom, in meters, in the model's own space.

glTF only: its triangles are read here (positions and indices, through every node's
transform), without the render page. A mesh compressed with Draco or meshopt can't be
read this way; ``geumul toolkit clean`` writes it uncompressed."""

from __future__ import annotations

import math
import struct
from collections.abc import Iterator
from pathlib import Path
from typing import Any

from geumul.scene.gltf import GltfError, Mat4, _local, multiply, transform_point
from geumul.scene.gltf_scale import read_doc

#: A face this near level counts as facing up (cos 30°): a cushion is curved.
UP = math.cos(math.radians(30))
#: Heights within this are one surface (a cushion's slight dip, a tabletop's bevel).
BAND_M = 0.02
#: The share of its footprint a surface has to cover to be the one (a seat, a tabletop).
SHARE = 0.25

_FORMATS = {5126: "f", 5121: "B", 5123: "H", 5125: "I", 5120: "b", 5122: "h"}
_COUNT = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4}
_COMPRESSED = {"KHR_draco_mesh_compression", "EXT_meshopt_compression"}


def _buffers(doc: dict[str, Any], bin_: bytes | None, home: Path) -> list[bytes]:
    out = []
    for i, b in enumerate(doc.get("buffers") or []):
        uri = b.get("uri")
        if uri is None:
            if i != 0 or bin_ is None:
                raise GltfError("a buffer has no data")
            out.append(bin_)
        elif uri.startswith("data:"):
            import base64

            out.append(base64.b64decode(uri.split(",", 1)[1]))
        else:
            import urllib.parse

            f = (home / urllib.parse.unquote(uri)).resolve()
            if not f.is_relative_to(home.resolve()):
                raise GltfError(f"a buffer is outside its folder ({uri})")
            out.append(f.read_bytes())
    return out


def _accessor(doc: dict[str, Any], buffers: list[bytes], i: int) -> list[tuple[float, ...]]:
    a = doc["accessors"][i]
    if a.get("sparse"):
        raise GltfError("a sparse accessor, which this doesn't read")
    fmt = _FORMATS.get(a["componentType"])
    n = _COUNT.get(a["type"])
    if fmt is None or n is None:
        raise GltfError(f"an accessor of type {a['type']} / {a['componentType']}")
    if "bufferView" not in a:
        return [(0.0,) * n] * a["count"]
    view = doc["bufferViews"][a["bufferView"]]
    data = buffers[view.get("buffer", 0)]
    start = view.get("byteOffset", 0) + a.get("byteOffset", 0)
    size = struct.calcsize("<" + fmt * n)
    stride = view.get("byteStride") or size
    item = struct.Struct("<" + fmt * n)
    return [item.unpack_from(data, start + k * stride) for k in range(a["count"])]


def triangles(file: Path) -> Iterator[tuple[list[float], list[float], list[float]]]:
    """Every triangle of the model's default scene, its corners in the model's space."""
    doc, bin_ = read_doc(file)
    used = set(doc.get("extensionsUsed") or []) & _COMPRESSED
    if used:
        raise GltfError(
            f"its meshes are compressed ({', '.join(sorted(used))}); "
            f"`geumul toolkit clean {file.name}` writes them plain"
        )
    buffers = _buffers(doc, bin_, file.parent)
    nodes = doc.get("nodes") or []
    scenes = doc.get("scenes") or [{"nodes": list(range(len(nodes)))}]
    scene = scenes[doc.get("scene", 0) if doc.get("scene", 0) < len(scenes) else 0]
    eye: Mat4 = [1.0, 0, 0, 0, 0, 1.0, 0, 0, 0, 0, 1.0, 0, 0, 0, 0, 1.0]
    todo = [(i, eye) for i in scene.get("nodes") or []]
    while todo:
        i, parent = todo.pop()
        node = nodes[i]
        m = multiply(parent, _local(node))
        todo += [(c, m) for c in node.get("children") or []]
        if node.get("mesh") is None:
            continue
        for prim in doc["meshes"][node["mesh"]].get("primitives") or []:
            if prim.get("mode", 4) != 4 or "POSITION" not in prim.get("attributes", {}):
                continue
            pos = [
                transform_point(m, list(p))
                for p in _accessor(doc, buffers, prim["attributes"]["POSITION"])
            ]
            if "indices" in prim:
                idx = [int(t[0]) for t in _accessor(doc, buffers, prim["indices"])]
            else:
                idx = list(range(len(pos)))
            for k in range(0, len(idx) - 2, 3):
                yield pos[idx[k]], pos[idx[k + 1]], pos[idx[k + 2]]


def top_surface(file: Path) -> tuple[float, float] | str:
    """The height of a model's working surface above its bottom (meters, its own space),
    and how much of its footprint it covers (0 to 1); or why it has none."""
    bins: dict[int, list[float]] = {}  # half-band → [area, area × height]
    lo = [math.inf] * 3
    hi = [-math.inf] * 3
    for a, b, c in triangles(file):
        for p in (a, b, c):
            for k in range(3):
                lo[k] = min(lo[k], p[k])
                hi[k] = max(hi[k], p[k])
        u = [b[k] - a[k] for k in range(3)]
        v = [c[k] - a[k] for k in range(3)]
        n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]]
        length = math.sqrt(n[0] ** 2 + n[1] ** 2 + n[2] ** 2)
        if length == 0 or n[1] / length < UP:
            continue
        y = (a[1] + b[1] + c[1]) / 3
        key = round(y / BAND_M * 2)  # half-band bins, joined below
        got = bins.setdefault(key, [0.0, 0.0])
        got[0] += length / 2
        got[1] += length / 2 * y
    if not math.isfinite(lo[0]):
        return "it has no triangles"
    footprint = (hi[0] - lo[0]) * (hi[2] - lo[2])
    if footprint <= 0:
        return "it's flat, so it has no surface to stand at a height"
    for key in sorted(bins, reverse=True):
        band = [bins[k] for k in (key - 1, key, key + 1) if k in bins]
        area = sum(b[0] for b in band)
        if area / footprint >= SHARE:
            height = sum(b[1] for b in band) / area - lo[1]
            if height > BAND_M:  # the bottom itself isn't a working surface
                return height, min(area / footprint, 1.0)
    return "nothing flat and facing up covers a quarter of its footprint"
