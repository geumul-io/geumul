# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""A glTF model scaled in its own file, for ``geumul fit <model>``.

Every scene's root nodes go under one new root node that holds the scale, named
"fit" and marked ``extras.geumul.fit``. A node of its own, not a change to the
model's nodes, because a root node can be animated (an animation sets its
translation and scale again each frame), hold a matrix, or be turned, and a
stretch on one side doesn't pass through a turn. Fitting again changes that
node's scale rather than adding another. Meshes, skins, animations and the
binary data are as they were; only the JSON changes. The node also moves so the model's
bottom stays at the height it was (its top, for a thing that hangs), as in a scene.
"""

from __future__ import annotations

import json
import math
import os
import struct
from pathlib import Path
from typing import Any

from geumul.scene.gltf import GltfError

_JSON, _BIN = 0x4E4F534A, 0x004E4942


def _is_ours(node: dict[str, Any]) -> bool:
    return bool(((node.get("extras") or {}).get("geumul") or {}).get("fit"))


def root_nodes(doc: dict[str, Any]) -> list[dict[str, Any]]:
    """Each scene's one root node of ours, made the first time: the scene's roots go under
    it."""
    nodes: list[dict[str, Any]] = doc.setdefault("nodes", [])
    found = []
    for scene in doc.get("scenes") or []:
        roots = scene.get("nodes") or []
        if len(roots) == 1 and _is_ours(nodes[roots[0]]):
            found.append(nodes[roots[0]])
            continue
        nodes.append({"name": "fit", "children": list(roots), "extras": {"geumul": {"fit": True}}})
        scene["nodes"] = [len(nodes) - 1]
        found.append(nodes[-1])
    return found


def _turn_y(v: list[float], deg: float) -> list[float]:
    t = math.radians(deg)
    c, s = round(math.cos(t), 12), round(math.sin(t), 12)
    return [v[0] * c + v[2] * s, v[1], -v[0] * s + v[2] * c]


def _q_mul(a: list[float], b: list[float]) -> list[float]:
    """glTF quaternions (x, y, z, w): ``a`` after ``b``."""
    ax, ay, az, aw = a
    bx, by, bz, bw = b
    return [
        aw * bx + ax * bw + ay * bz - az * by,
        aw * by - ax * bz + ay * bw + az * bx,
        aw * bz + ax * by - ay * bx + az * bw,
        aw * bw - ax * bx - ay * by - az * bz,
    ]


def _short(v: float) -> float:
    v = float(f"{v:.12g}")
    return 0.0 if v == 0 else v


def place(
    node: dict[str, Any],
    factor: list[float],
    turn: float = 0.0,
    move: list[float] | None = None,
) -> None:
    """``node`` (ours: turned only about Y, by quarter turns) scaled by ``factor`` along the
    model's own x, y, z, then turned ``turn`` degrees about Y, then moved by ``move``: its
    T·R·S becomes move + turn·factor·T·R·S. Through a quarter-turned node, the factor's
    width and depth scale the node's depth and width."""
    t = [f * v for f, v in zip(factor, node.get("translation") or [0.0, 0.0, 0.0], strict=True)]
    t = [a + m for a, m in zip(_turn_y(t, turn), move or [0.0, 0.0, 0.0], strict=True)]
    r_was = node.get("rotation") or [0.0, 0.0, 0.0, 1.0]
    quarter = abs(abs(r_was[1]) - abs(r_was[3])) < 1e-6  # ±90° about Y
    fx, fy, fz = factor
    along = [fz, fy, fx] if quarter else [fx, fy, fz]
    s = [a * f for a, f in zip(node.get("scale") or [1.0, 1.0, 1.0], along, strict=True)]
    half = math.radians(turn) / 2
    r = _q_mul([0.0, math.sin(half), 0.0, math.cos(half)], r_was)
    r = [_short(v) for v in r]
    if r[3] < 0:
        r = [-v for v in r]
    for key, value, none in (
        ("translation", t, [0.0, 0.0, 0.0]),
        ("rotation", r, [0.0, 0.0, 0.0, 1.0]),
        ("scale", s, [1.0, 1.0, 1.0]),
    ):
        value = [_short(v) for v in value]
        if value == none:
            node.pop(key, None)
        else:
            node[key] = value


def scale_doc(doc: dict[str, Any], factor: list[float], hold: float | None = None) -> None:
    """The glTF JSON, its scenes scaled by ``factor`` (x, y, z) about the model's origin.
    ``hold``: a height (its bottom's, or its top's for a thing that hangs) that stays where
    it is, so a model that stood on the ground still does; the node moves up or down for it."""
    move = [0.0, 0.0 if hold is None else hold * (1 - factor[1]), 0.0]
    for node in root_nodes(doc):
        place(node, factor, move=move)


def _chunks(data: bytes, name: str) -> tuple[dict[str, Any], bytes | None]:
    if len(data) < 20 or struct.unpack_from("<I", data, 12 + 4)[0] != _JSON:
        raise GltfError(f"{name} has no JSON chunk where a GLB has one")
    n = struct.unpack_from("<I", data, 12)[0]
    doc = json.loads(data[20 : 20 + n])
    at = 20 + n
    bin_ = None
    if at + 8 <= len(data) and struct.unpack_from("<I", data, at + 4)[0] == _BIN:
        m = struct.unpack_from("<I", data, at)[0]
        bin_ = data[at + 8 : at + 8 + m]
    return doc, bin_


def _glb(doc: dict[str, Any], bin_: bytes | None) -> bytes:
    text = json.dumps(doc, separators=(",", ":"), ensure_ascii=False).encode()
    text += b" " * (-len(text) % 4)
    out = struct.pack("<II", len(text), _JSON) + text
    if bin_ is not None:
        padded = bin_ + b"\0" * (-len(bin_) % 4)
        out += struct.pack("<II", len(padded), _BIN) + padded
    return struct.pack("<III", 0x46546C67, 2, 12 + len(out)) + out


def read_doc(file: Path) -> tuple[dict[str, Any], bytes | None]:
    """A .glb's or .gltf's JSON, and a GLB's binary chunk."""
    data = file.read_bytes()
    if data[:4] == b"glTF":
        return (*_chunks(data, file.name),)
    try:
        return json.loads(data), None
    except ValueError:
        raise GltfError(f"{file.name} is neither a GLB nor glTF JSON") from None


def write_doc(file: Path, doc: dict[str, Any], bin_: bytes | None) -> None:
    """Writes ``file`` again, as it was (GLB or glTF JSON), aside and renamed."""
    if file.read_bytes()[:4] == b"glTF":
        made = _glb(doc, bin_)
    else:
        made = (json.dumps(doc, indent=2, ensure_ascii=False) + "\n").encode()
    tmp = file.with_name(f".{file.name}.{os.getpid()}.tmp")
    try:
        tmp.write_bytes(made)
        tmp.replace(file)
    except BaseException:
        tmp.unlink(missing_ok=True)
        raise


def scale_model(file: Path, factor: list[float], hold: float | None = None) -> None:
    """Writes ``file`` (.glb or .gltf) again with its scenes scaled by ``factor``, ``hold``
    as ``scale_doc``'s."""
    doc, bin_ = read_doc(file)
    scale_doc(doc, factor, hold)
    write_doc(file, doc, bin_)


#: An image's type by its file's ending, for an image packed into a GLB.
_MIME = {".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp"}


def pack(gltf: Path) -> tuple[dict[str, Any], bytes]:
    """A .gltf and the files it names (buffers, images) as one GLB's JSON and binary
    chunk: every buffer's bytes in one, each image as a buffer view of its own. Only files
    beside it or below it are read."""
    import base64
    import urllib.parse

    doc = json.loads(gltf.read_text())
    home = gltf.parent.resolve()

    def read(uri: str) -> bytes:
        if uri.startswith("data:"):
            return base64.b64decode(uri.split(",", 1)[1])
        f = (home / urllib.parse.unquote(uri)).resolve()
        if not f.is_relative_to(home):
            raise GltfError(f"{gltf.name} names {uri}, outside its folder")
        return f.read_bytes()

    out = bytearray()
    starts: list[int] = []
    for b in doc.get("buffers") or []:
        out += b"\0" * (-len(out) % 4)
        starts.append(len(out))
        out += read(b["uri"]) if "uri" in b else b""
    for v in doc.get("bufferViews") or []:
        v["byteOffset"] = starts[v.get("buffer", 0)] + v.get("byteOffset", 0)
        v["buffer"] = 0
    views = doc.setdefault("bufferViews", [])
    for img in doc.get("images") or []:
        uri = img.pop("uri", None)
        if uri is None:
            continue
        data = read(uri)
        out += b"\0" * (-len(out) % 4)
        views.append({"buffer": 0, "byteOffset": len(out), "byteLength": len(data)})
        out += data
        img["bufferView"] = len(views) - 1
        img.setdefault("mimeType", _MIME.get(Path(uri).suffix.lower(), "image/png"))
    doc["buffers"] = [{"byteLength": len(out)}] if out else []
    return doc, bytes(out)


def write_glb(file: Path, doc: dict[str, Any], bin_: bytes | None) -> None:
    """``doc`` and ``bin_`` as a new GLB at ``file``, written aside and renamed."""
    tmp = file.with_name(f".{file.name}.{os.getpid()}.tmp")
    try:
        tmp.write_bytes(_glb(doc, bin_))
        tmp.replace(file)
    except BaseException:
        tmp.unlink(missing_ok=True)
        raise
