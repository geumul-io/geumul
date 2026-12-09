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
import os
import struct
from pathlib import Path
from typing import Any

from geumul.scene.gltf import GltfError

_JSON, _BIN = 0x4E4F534A, 0x004E4942


def _is_ours(node: dict[str, Any]) -> bool:
    return bool(((node.get("extras") or {}).get("geumul") or {}).get("fit"))


def scale_doc(doc: dict[str, Any], factor: list[float], hold: float | None = None) -> None:
    """The glTF JSON, its scenes scaled by ``factor`` (x, y, z). ``hold``: a height (its
    bottom's, or its top's for a thing that hangs) that stays where it is, so a model that
    stood on the ground still does; the node moves up or down for it."""
    nodes: list[dict[str, Any]] = doc.setdefault("nodes", [])
    scenes: list[dict[str, Any]] = doc.get("scenes") or []
    for scene in scenes:
        roots = scene.get("nodes") or []
        if len(roots) == 1 and _is_ours(nodes[roots[0]]):
            ours = nodes[roots[0]]
            ours["scale"] = [
                float(f"{s * f:.12g}")
                for s, f in zip(ours.get("scale") or [1, 1, 1], factor, strict=True)
            ]
            _hold(ours, factor[1], hold)
            continue
        nodes.append(
            {
                "name": "fit",
                "scale": list(factor),
                "children": list(roots),
                "extras": {"geumul": {"fit": True}},
            }
        )
        scene["nodes"] = [len(nodes) - 1]
        _hold(nodes[-1], factor[1], hold)


def _hold(node: dict[str, Any], f: float, y: float | None) -> None:
    """Moves ``node`` so the height ``y`` (through it) stays put once its scale is ``f``
    times what it was: y = t + s·c becomes t' + f·s·c."""
    if y is None:
        return
    t = list(node.get("translation") or [0.0, 0.0, 0.0])
    t[1] = float(f"{t[1] + (y - t[1]) * (1 - f):.12g}")
    if any(t):
        node["translation"] = t
    else:
        node.pop("translation", None)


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


def scale_model(file: Path, factor: list[float], hold: float | None = None) -> None:
    """Writes ``file`` (.glb or .gltf) again with its scenes scaled by ``factor``, ``hold``
    as ``scale_doc``'s."""
    data = file.read_bytes()
    if data[:4] == b"glTF":
        doc, bin_ = _chunks(data, file.name)
        scale_doc(doc, factor, hold)
        made = _glb(doc, bin_)
    else:
        try:
            doc = json.loads(data)
        except ValueError:
            raise GltfError(f"{file.name} is neither a GLB nor glTF JSON") from None
        scale_doc(doc, factor, hold)
        made = (json.dumps(doc, indent=2, ensure_ascii=False) + "\n").encode()
    tmp = file.with_name(f".{file.name}.{os.getpid()}.tmp")
    try:
        tmp.write_bytes(made)
        tmp.replace(file)
    except BaseException:
        tmp.unlink(missing_ok=True)
        raise
