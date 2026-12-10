# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""A model brought in the way Geumul expects one, in its own file, for ``geumul add
--normalize``: in meters, facing +Z, standing on its origin at its bottom center, so
``at: [x, 0, z]`` puts it on the floor. glTF is Y-up already (``toolkit convert`` turns
Z-up formats on the way in). All of it goes on the one root node ``fit`` uses
(scene/gltf_scale.py), composed with what that node already holds, so the model's own
nodes, meshes, skins and clips are as they were."""

from __future__ import annotations

from pathlib import Path
from typing import Any

from geumul.scene.gltf import GltfError, read_gltf
from geumul.scene.gltf_scale import _short, _turn_y, place, read_doc, root_nodes, write_doc
from geumul.scene.inspect import size_of
from geumul.scene.sizes import _guess, judge, usual

#: Where a model's front faces → the turn about Y (degrees) that makes it face +Z.
FRONTS = {"+z": 0.0, "-x": 90.0, "-z": 180.0, "+x": -90.0}


def plan(info: dict[str, Any], name: str, front: str = "+z") -> dict[str, Any]:
    """What normalizing a model (``read_gltf``'s info) does: ``turn`` (degrees about Y),
    ``scale`` (uniform), ``move`` (meters, after both), and ``said``, a line for each."""
    said: list[str] = []
    turn = FRONTS[front]
    if turn:
        said.append(f"turned {turn:g}° so its front, {front}, faces +Z")
    scale = 1.0
    kind = _guess(name)
    verdict = judge(kind, size_of(info)) if kind else None
    if verdict is not None and verdict.units and verdict.scale:
        scale = verdict.scale
        said.append(f"looked made in {verdict.units} for a {kind}: scale {scale:g}")
    corners = [
        [x, y, z]
        for x in (info["min"][0], info["max"][0])
        for y in (info["min"][1], info["max"][1])
        for z in (info["min"][2], info["max"][2])
    ]
    placed = [[c * scale for c in _turn_y(p, turn)] for p in corners]
    lo = [min(p[i] for p in placed) for i in range(3)]
    hi = [max(p[i] for p in placed) for i in range(3)]
    # a thing that hangs (a pendant lamp) hangs from its top: its origin goes there
    u = usual(kind) if kind else None
    hangs = u is not None and u.hangs
    end = -hi[1] if hangs else -lo[1]
    move = [_short(-(lo[0] + hi[0]) / 2), _short(end), _short(-(lo[2] + hi[2]) / 2)]
    if any(round(m * 1000) for m in move):  # less than half a millimeter isn't worth a version
        said.append(
            f"its origin moved to its {'top' if hangs else 'bottom'} center ("
            + ", ".join(f"{round(m * 1000) + 0:+d}" for m in move)  # + 0: no "-0"
            + " mm)"
        )
    return {"turn": turn, "scale": scale, "move": move, "said": said}


def apply(doc: dict[str, Any], turn: float, scale: float, move: list[float]) -> None:
    """Puts the turn, the uniform scale and then the move on the model's root node."""
    for node in root_nodes(doc):
        place(node, [scale] * 3, turn, move)


def normalize(file: Path, front: str = "+z") -> list[str]:
    """Normalizes ``file`` (.glb or .gltf) in place; what it did, a line each ([] when it
    was already as it should be, and the file isn't written)."""
    try:
        info = read_gltf(file)
    except (GltfError, OSError, ValueError) as e:
        raise GltfError(f"{file.name}: {e}") from None
    p = plan(info, file.stem, front)
    if not p["said"]:
        return []
    doc, bin_ = read_doc(file)
    apply(doc, p["turn"], p["scale"], p["move"])
    write_doc(file, doc, bin_)
    return p["said"]
