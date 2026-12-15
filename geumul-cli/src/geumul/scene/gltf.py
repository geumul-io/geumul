# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""Reading a glTF (.glb or .gltf) without a renderer, as src/scene/gltf.ts
does: the JSON part says nearly everything, since every POSITION accessor
carries its min and max. Sizes come from those boxes, carried through each
node's transform; triangle counts from the accessors' counts; texture sizes
from the first bytes of each image.

The arithmetic is done in the TypeScript's order, so the numbers come out the
same (the parity suite compares them within 1e-9). The result is the same JSON
shape, with the same keys in the same order.
"""

from __future__ import annotations

import base64
import json
import math
import os
import re
import struct
from functools import lru_cache
from pathlib import Path
from typing import Any

from geumul.js import fixed, js_round, js_str, to_precision

Mat4 = list[float]  # column-major, as glTF writes it

#: Extensions three.js's GLTFLoader reads; a required one outside this list won't load in the studio.
SUPPORTED = frozenset(
    {
        "KHR_draco_mesh_compression", "KHR_materials_clearcoat", "KHR_materials_dispersion",
        "KHR_materials_emissive_strength", "KHR_materials_ior", "KHR_materials_iridescence",
        "KHR_materials_sheen", "KHR_materials_specular", "KHR_materials_transmission",
        "KHR_materials_unlit", "KHR_materials_volume", "KHR_materials_anisotropy",
        "KHR_mesh_quantization", "KHR_texture_basisu", "KHR_texture_transform",
        "KHR_lights_punctual", "EXT_meshopt_compression", "EXT_mesh_gpu_instancing",
        "EXT_texture_webp", "EXT_texture_avif",
    }
)  # fmt: skip

IDENTITY: Mat4 = [1.0, 0, 0, 0, 0, 1.0, 0, 0, 0, 0, 1.0, 0, 0, 0, 0, 1.0]
INF = math.inf


class GltfError(Exception):
    pass


def _num(v: Any) -> bool:
    return isinstance(v, int | float) and not isinstance(v, bool)


def _get(seq: Any, i: Any) -> Any:
    """``seq?.[i]``: undefined (None) for anything out of range or not a list."""
    if (
        isinstance(seq, list)
        and isinstance(i, int)
        and not isinstance(i, bool)
        and 0 <= i < len(seq)
    ):
        return seq[i]
    return None


def read_gltf(file: Path | str) -> dict[str, Any]:
    file = Path(file)
    doc, bin_ = _doc_and_bin(file)
    return describe(str(file), file.stat().st_size, doc, bin_)


def _doc_and_bin(file: Path) -> tuple[dict[str, Any], bytes | None]:
    """A GLB's JSON and its binary chunk, or a .gltf's JSON (its buffers aren't read here)."""
    data = file.read_bytes()
    bin_: bytes | None = None
    if data[:4] == b"glTF":
        if len(data) < 12:
            raise GltfError(f"{file.name} is cut short ({len(data)} of 12 bytes)")
        length = struct.unpack_from("<I", data, 8)[0]
        if length > len(data):
            raise GltfError(f"{file.name} is cut short ({len(data)} of {length} bytes)")
        offset = 12
        text = ""
        while offset + 8 <= length:
            chunk_length, kind = struct.unpack_from("<II", data, offset)
            chunk = data[offset + 8 : offset + 8 + chunk_length]
            if kind == 0x4E4F534A:
                text = chunk.decode("utf-8", "replace")
            elif kind == 0x004E4942:
                bin_ = chunk
            offset += 8 + chunk_length
        if not text:
            raise GltfError(f"{file.name} has no JSON chunk")
        doc = json.loads(text)
    else:
        try:
            doc = json.loads(data.decode("utf-8", "replace"))
        except ValueError:
            raise GltfError(f"{file.name} is neither a GLB nor glTF JSON") from None
    return doc, bin_


def describe(file: str, size_bytes: int, doc: dict[str, Any], bin_: bytes | None) -> dict[str, Any]:
    warnings: list[str] = []
    accessors = doc.get("accessors") or []
    images = doc.get("images")
    textures_json = doc.get("textures")

    materials: list[dict[str, Any]] = []
    for i, m in enumerate(doc.get("materials") or []):
        pbr: dict[str, Any] = m.get("pbrMetallicRoughness") or {}
        f: list[Any] = (
            pbr["baseColorFactor"] if pbr.get("baseColorFactor") is not None else [1, 1, 1, 1]
        )
        tex_index = (pbr.get("baseColorTexture") or {}).get("index")
        image: Any = None
        if tex_index is not None:
            src = (_get(textures_json, tex_index) or {}).get("source")
            image = _get(images, src if src is not None else -1)
        mat: dict[str, Any] = {
            "name": m.get("name") or f"material {i}",
            "baseColor": _hex(f),
            "alpha": f[3] if len(f) > 3 and f[3] is not None else 1,
            "roughness": pbr["roughnessFactor"] if pbr.get("roughnessFactor") is not None else 1,
            "metallic": pbr["metallicFactor"] if pbr.get("metallicFactor") is not None else 1,
        }
        if image:
            mat["texture"] = (
                image.get("name")
                or image.get("uri")
                or f"image {(_get(textures_json, tex_index) or {}).get('source')}"
            )
        mat["alphaMode"] = m["alphaMode"] if m.get("alphaMode") is not None else "OPAQUE"
        materials.append(mat)
    for i, m in enumerate(doc.get("materials") or []):
        name = m.get("name")
        if not name or re.fullmatch(r"Material(\.\d+)?", name):
            label = f'"{name}"' if name else i
            warnings.append(
                f"material {label} is an unnamed default; name it, so a scene can refer to it"
            )

    textures = []
    for i, img in enumerate(images or []):
        textures.append(
            {
                "name": img.get("name") or img.get("uri") or f"image {i}",
                **_image_size(img, doc, bin_),
            }
        )

    # Walk the node tree from the scene's roots, carrying each transform down.
    out: list[dict[str, Any]] = []
    nodes = doc.get("nodes") or []
    scene = _get(doc.get("scenes"), doc.get("scene") if doc.get("scene") is not None else 0)
    if scene is not None and scene.get("nodes") is not None:
        roots = scene["nodes"]
    else:
        roots = [
            i for i in range(len(nodes)) if not any(i in (n.get("children") or []) for n in nodes)
        ]

    def walk(index: int, parent: Mat4, depth: int, last: bool) -> None:
        node = _get(nodes, index)
        if not node:
            return
        world = multiply(parent, _local(node))
        mesh = _get(doc.get("meshes"), node.get("mesh")) if node.get("mesh") is not None else None
        triangles: float | None = None
        vertices = 0
        box = empty_box()
        mats: list[str] = []
        if mesh:
            triangles = 0
            for p in mesh.get("primitives") or []:
                pos = _get(accessors, (p.get("attributes") or {}).get("POSITION"))
                if not pos:
                    continue
                vertices += pos["count"]
                if p.get("indices") is not None:
                    idx = _get(accessors, p["indices"])
                    n = idx["count"] if idx and idx.get("count") is not None else 0
                else:
                    n = pos["count"]
                mode = p["mode"] if p.get("mode") is not None else 4
                triangles += n / 3 if mode == 4 else max(0, n - 2) if mode in (5, 6) else 0
                if p.get("material") is not None:
                    mat = _get(materials, p["material"])
                    name = mat["name"] if mat else f"material {p['material']}"
                    if name not in mats:
                        mats.append(name)
                if pos.get("min") and pos.get("max"):
                    # turned other than by quarter turns, its box's corners stick out past the
                    # mesh: its points, read and carried through, give its true extent
                    if _axis_aligned(world) or not expand_by_points(box, doc, bin_, pos, world):
                        expand_by_corners(box, pos["min"], pos["max"], world)
                else:
                    label = mesh["name"] if mesh.get("name") is not None else index
                    warnings.append(f'mesh "{label}" has a POSITION accessor without min and max')
            triangles = js_round(triangles)
        entry: dict[str, Any] = {
            "name": node.get("name") or (mesh.get("name") if mesh else None) or f"node {index}",
            "depth": depth,
            "triangles": triangles,
            "vertices": vertices,
            "min": box["min"],
            "max": box["max"],
            "at": transform_point(world, [0, 0, 0]),
            "materials": mats,
            "mirrored": _determinant3(world) < 0,
            "last": last,
        }
        start = len(out)
        out.append(entry)
        kids = node.get("children") or []
        for i, c in enumerate(kids):
            walk(c, world, depth + 1, i == len(kids) - 1)
        # A group's box is its children's.
        if not mesh:
            for m in out[start + 1 :]:
                if m["depth"] > depth and m["triangles"] is not None:
                    expand_by_box(entry, m)

    for i, r in enumerate(roots):
        walk(r, IDENTITY, 0, i == len(roots) - 1)

    for m in out:
        if m["mirrored"] and m["triangles"]:
            warnings.append(
                f'object "{m["name"]}" is mirrored (negative scale), so its faces point inward in many tools'
            )
    total = empty_box()
    for m in out:
        if m["triangles"] is not None:
            expand_by_box(total, m)
    size = [v - total["min"][i] for i, v in enumerate(total["max"])]
    biggest = max(size)
    if biggest > 100:
        warnings.append(f"it is {_fmt(biggest)} m across: was it saved in millimetres as metres?")
    elif 0 < biggest < 0.005:
        warnings.append(
            f"it is {_fmt(biggest * 1000)} mm across: was it saved in metres as millimetres?"
        )
    required = doc.get("extensionsRequired") or []
    for e in required:
        if e not in SUPPORTED:
            warnings.append(f"it requires {e}, which the studio can't read")
    if not any(m["triangles"] for m in out):
        warnings.append("it has no meshes")

    # glTF requires min and max on a sampler's input (its keyframe times), so the length is there to read.
    clips = []
    for i, a in enumerate(doc.get("animations") or []):
        duration: float = 0
        for s in a.get("samplers") or []:
            acc = _get(accessors, s.get("input"))
            end = _get(acc.get("max") if acc else None, 0)
            if _num(end):
                duration = max(duration, end)
            else:
                label = a["name"] if a.get("name") is not None else i
                warnings.append(
                    f'animation "{label}" has keyframe times without a max, so its length isn\'t known'
                )
        clips.append(
            {
                "name": a.get("name") or f"animation {i}",
                "duration": fixed(duration, 3),
                "channels": len(a.get("channels") or []),
            }
        )

    return {
        "file": file,
        "bytes": size_bytes,
        "version": (doc.get("asset") or {}).get("version") or "?",
        "nodes": out,
        "materials": materials,
        "textures": textures,
        "triangles": sum((m["triangles"] or 0) for m in out),
        "vertices": sum(m["vertices"] for m in out),
        "min": total["min"],
        "max": total["max"],
        "extensionsUsed": doc.get("extensionsUsed") or [],
        "extensionsRequired": required,
        "clips": clips,
        "warnings": warnings,
    }


def _image_size(img: dict[str, Any], doc: dict[str, Any], bin_: bytes | None) -> dict[str, int]:
    data: bytes | None = None
    if img.get("bufferView") is not None and bin_ is not None:
        view = _get(doc.get("bufferViews"), img["bufferView"])
        if view:
            start = view.get("byteOffset") or 0
            data = bin_[start : start + view["byteLength"]]
    elif isinstance(img.get("uri"), str) and img["uri"].startswith("data:"):
        try:
            data = base64.b64decode(img["uri"][img["uri"].index(",") + 1 :] + "==", validate=False)
        except ValueError:
            data = None
    if not data:
        return {}
    # PNG: the IHDR chunk follows the 8-byte signature.
    if len(data) > 24 and data[:4] == b"\x89PNG":
        return {
            "width": struct.unpack_from(">I", data, 16)[0],
            "height": struct.unpack_from(">I", data, 20)[0],
        }
    # JPEG: the first start-of-frame marker.
    if len(data) > 4 and data[0] == 0xFF and data[1] == 0xD8:
        i = 2
        while i + 9 < len(data):
            if data[i] != 0xFF:
                return {}
            marker = data[i + 1]
            length = struct.unpack_from(">H", data, i + 2)[0]
            if 0xC0 <= marker <= 0xCF and marker not in (0xC4, 0xC8, 0xCC):
                return {
                    "height": struct.unpack_from(">H", data, i + 5)[0],
                    "width": struct.unpack_from(">H", data, i + 7)[0],
                }
            i += 2 + length
    return {}


def _hex(f: list[Any]) -> str:
    """Linear colour factors to an sRGB hex."""

    def c(v: float) -> str:
        s = 12.92 * v if v <= 0.0031308 else 1.055 * math.pow(v, 1 / 2.4) - 0.055
        return format(int(js_round(min(1, max(0, s)) * 255)), "02x")

    def at(i: int) -> float:
        return f[i] if len(f) > i and f[i] is not None else 1

    return f"#{c(at(0))}{c(at(1))}{c(at(2))}"


def _local(n: dict[str, Any]) -> Mat4:
    m = n.get("matrix")
    if isinstance(m, list) and len(m) == 16:
        return m
    t: list[float] = n["translation"] if n.get("translation") is not None else [0, 0, 0]
    q: list[float] = n["rotation"] if n.get("rotation") is not None else [0, 0, 0, 1]
    s: list[float] = n["scale"] if n.get("scale") is not None else [1, 1, 1]
    return compose(t, q, s)


def compose(t: list[float], q: list[float], s: list[float]) -> Mat4:
    """T · R · S from a translation, a quaternion (x, y, z, w) and a scale."""
    x, y, z, w = q[0], q[1], q[2], q[3]
    sx, sy, sz = s[0], s[1], s[2]
    xx, yy, zz, xy, xz, yz, wx, wy, wz = (
        x * x,
        y * y,
        z * z,
        x * y,
        x * z,
        y * z,
        w * x,
        w * y,
        w * z,
    )
    return [
        (1 - 2 * (yy + zz)) * sx, 2 * (xy + wz) * sx, 2 * (xz - wy) * sx, 0,
        2 * (xy - wz) * sy, (1 - 2 * (xx + zz)) * sy, 2 * (yz + wx) * sy, 0,
        2 * (xz + wy) * sz, 2 * (yz - wx) * sz, (1 - 2 * (xx + yy)) * sz, 0,
        t[0], t[1], t[2], 1,
    ]  # fmt: skip


def euler_xyz(angles: list[float]) -> list[float]:
    """A quaternion from Euler angles in degrees, applied X then Y then Z as three.js does ("XYZ")."""
    x, y, z = ((d * math.pi) / 360 for d in angles[:3])
    c1, c2, c3 = math.cos(x), math.cos(y), math.cos(z)
    s1, s2, s3 = math.sin(x), math.sin(y), math.sin(z)
    return [
        s1 * c2 * c3 + c1 * s2 * s3,
        c1 * s2 * c3 - s1 * c2 * s3,
        c1 * c2 * s3 + s1 * s2 * c3,
        c1 * c2 * c3 - s1 * s2 * s3,
    ]


def multiply(a: Mat4, b: Mat4) -> Mat4:
    out = [0.0] * 16
    for c in range(4):
        for r in range(4):
            for k in range(4):
                out[c * 4 + r] += a[k * 4 + r] * b[c * 4 + k]
    return out


def transform_point(m: Mat4, p: list[float]) -> list[float]:
    return [m[r] * p[0] + m[4 + r] * p[1] + m[8 + r] * p[2] + m[12 + r] for r in range(3)]


def _determinant3(m: Mat4) -> float:
    return (
        m[0] * (m[5] * m[10] - m[9] * m[6])
        - m[4] * (m[1] * m[10] - m[9] * m[2])
        + m[8] * (m[1] * m[6] - m[5] * m[2])
    )


def empty_box() -> dict[str, list[float]]:
    return {"min": [INF, INF, INF], "max": [-INF, -INF, -INF]}


def expand_by_corners(box: dict[str, Any], lo: list[float], hi: list[float], m: Mat4) -> None:
    """Grows ``box`` by the eight corners of [lo, hi] carried through ``m``."""
    for i in range(8):
        p = transform_point(
            m, [hi[0] if i & 1 else lo[0], hi[1] if i & 2 else lo[1], hi[2] if i & 4 else lo[2]]
        )
        for k in range(3):
            box["min"][k] = min(box["min"][k], p[k])
            box["max"][k] = max(box["max"][k], p[k])


def _axis_aligned(m: Mat4) -> bool:
    """Whether ``m`` turns only by quarter turns (or not at all): then a box's corners
    carried through it make the box of what's inside. A turn of a millionth or less (a
    float's rounding) counts as none: its corners stick out by that much of its size."""

    def row(r: int) -> list[float]:
        return [abs(m[c * 4 + r]) for c in range(3)]

    return all(sum(v > 1e-6 * max(row(r)) for v in row(r)) <= 1 for r in range(3))


def _points(
    doc: dict[str, Any], bin_: bytes | None, acc: dict[str, Any]
) -> list[tuple[float, ...]] | None:
    """A POSITION accessor's points, from a GLB's own binary chunk; None where they can't be
    read here (another buffer, sparse, or not plain floats), and the box's corners do instead."""
    if (
        bin_ is None
        or acc.get("sparse")
        or acc.get("componentType") != 5126
        or acc.get("type") != "VEC3"
    ):
        return None
    view = _get(doc.get("bufferViews"), acc.get("bufferView"))
    buffer = _get(doc.get("buffers"), (view or {}).get("buffer"))
    if not view or view.get("buffer") != 0 or not buffer or buffer.get("uri") is not None:
        return None
    start = (view.get("byteOffset") or 0) + (acc.get("byteOffset") or 0)
    stride = view.get("byteStride") or 12
    count = acc.get("count") or 0
    if count <= 0 or start + stride * (count - 1) + 12 > len(bin_):
        return None
    if stride == 12:
        return list(struct.iter_unpack("<3f", bin_[start : start + 12 * count]))
    return [struct.unpack_from("<3f", bin_, start + i * stride) for i in range(count)]


def expand_by_points(
    box: dict[str, Any], doc: dict[str, Any], bin_: bytes | None, acc: dict[str, Any], m: Mat4
) -> bool:
    """Grows ``box`` by each of the accessor's points carried through ``m``: the mesh's true
    extent however it's turned. False when they can't be read (``_points``)."""
    pts = _points(doc, bin_, acc)
    if pts is None:
        return False
    for r in range(3):
        a, b, c, t = m[r], m[4 + r], m[8 + r], m[12 + r]
        vals = [a * x + b * y + c * z for x, y, z in pts]
        box["min"][r] = min(box["min"][r], min(vals) + t)
        box["max"][r] = max(box["max"][r], max(vals) + t)
    return True


Point = tuple[float, float, float]


@lru_cache(maxsize=32)
def _shape(file: str, _stamp: tuple[int, int]) -> tuple[list[Point], list[tuple[float, float]]]:
    """A model's points in its own space, each once, and the outline they make seen from
    above (their convex hull on the floor, as (x, z)): what a scene measures it by when
    it's turned. Kept by the file's change time and size, so a changed model is read again.
    A mesh whose points can't be read (``_points``) gives its box's corners instead."""
    doc, bin_ = _doc_and_bin(Path(file))
    accessors = doc.get("accessors") or []
    nodes = doc.get("nodes") or []
    found: set[Point] = set()

    def walk(index: int, parent: Mat4, seen: frozenset[int]) -> None:
        node = _get(nodes, index)
        if not node or index in seen:
            return
        world = multiply(parent, _local(node))
        mesh = _get(doc.get("meshes"), node.get("mesh")) if node.get("mesh") is not None else None
        for prim in (mesh or {}).get("primitives") or []:
            pos = _get(accessors, (prim.get("attributes") or {}).get("POSITION"))
            if not pos:
                continue
            pts = _points(doc, bin_, pos)
            if pts is None and pos.get("min") and pos.get("max"):
                lo, hi = pos["min"], pos["max"]
                pts = [(hi[0] if i & 1 else lo[0], hi[1] if i & 2 else lo[1], hi[2] if i & 4 else lo[2]) for i in range(8)]  # fmt: skip
            for x, y, z in pts or []:
                found.add(
                    (
                        world[0] * x + world[4] * y + world[8] * z + world[12],
                        world[1] * x + world[5] * y + world[9] * z + world[13],
                        world[2] * x + world[6] * y + world[10] * z + world[14],
                    )
                )
        for c in node.get("children") or []:
            walk(c, world, seen | {index})

    scene = _get(doc.get("scenes"), doc.get("scene") if doc.get("scene") is not None else 0)
    roots = (
        scene["nodes"]
        if scene is not None and scene.get("nodes") is not None
        else [
            i for i in range(len(nodes)) if not any(i in (n.get("children") or []) for n in nodes)
        ]
    )
    for r in roots:
        walk(r, IDENTITY, frozenset())
    points = list(found)
    return points, _hull_2d([(x, z) for x, _y, z in points])


def _hull_2d(pts: list[tuple[float, float]]) -> list[tuple[float, float]]:
    """The convex hull of points on a plane (Andrew's monotone chain): the corners of their outline."""
    ps = sorted(set(pts))
    if len(ps) <= 2:
        return ps

    def cross(o: tuple[float, float], a: tuple[float, float], b: tuple[float, float]) -> float:
        return (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0])

    lower: list[tuple[float, float]] = []
    for p in ps:
        while len(lower) >= 2 and cross(lower[-2], lower[-1], p) <= 0:
            lower.pop()
        lower.append(p)
    upper: list[tuple[float, float]] = []
    for p in reversed(ps):
        while len(upper) >= 2 and cross(upper[-2], upper[-1], p) <= 0:
            upper.pop()
        upper.append(p)
    return lower[:-1] + upper[:-1]


def _turns_about_y(m: Mat4) -> bool:
    """Whether ``m`` keeps up as up: turned (and scaled) about the vertical only."""
    return all(abs(m[i]) <= 1e-9 for i in (1, 4, 6, 9))


def expand_by_model(box: dict[str, Any], file: Path | str, info: dict[str, Any], m: Mat4) -> None:
    """Grows ``box`` by a GLB model (read_gltf's ``info`` of ``file``) carried through ``m``,
    as a scene places it: by what it reaches, not its box turned with it, which sticks out.
    Quarter turns need only its box; a turn about the vertical, its outline seen from above
    and its height; any other turn, every point. A model that can't be read again is its box."""
    if _axis_aligned(m):
        expand_by_corners(box, info["min"], info["max"], m)
        return
    try:
        st = os.stat(file)
        points, outline = _shape(str(file), (st.st_mtime_ns, st.st_size))
    except (OSError, ValueError, GltfError, struct.error):
        expand_by_corners(box, info["min"], info["max"], m)
        return
    if not points:
        expand_by_corners(box, info["min"], info["max"], m)
        return
    if _turns_about_y(m):
        for y in (info["min"][1], info["max"][1]):
            v = m[5] * y + m[13]
            box["min"][1], box["max"][1] = min(box["min"][1], v), max(box["max"][1], v)
        for r in (0, 2):
            vals = [m[r] * x + m[8 + r] * z for x, z in outline]
            box["min"][r] = min(box["min"][r], min(vals) + m[12 + r])
            box["max"][r] = max(box["max"][r], max(vals) + m[12 + r])
        return
    for r in range(3):
        a, b, c, t = m[r], m[4 + r], m[8 + r], m[12 + r]
        vals = [a * x + b * y + c * z for x, y, z in points]
        box["min"][r] = min(box["min"][r], min(vals) + t)
        box["max"][r] = max(box["max"][r], max(vals) + t)


def expand_by_box(box: dict[str, Any], other: dict[str, Any]) -> None:
    if not math.isfinite(other["min"][0]):
        return
    for k in range(3):
        box["min"][k] = min(box["min"][k], other["min"][k])
        box["max"][k] = max(box["max"][k], other["max"][k])


def _fmt(n: float) -> str:
    return js_str(float(to_precision(n, 3)))
