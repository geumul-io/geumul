# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""An object's own size: its model's or primitive's extent times its ``scale``, in meters,
not turned (``rotate`` left out), so a chair turned 45° isn't measured wider than it is. It
reads what ``inspect`` reads, so ``geumul test``'s sizes check and ``fit`` agree."""

from __future__ import annotations

import math
from pathlib import Path
from typing import Any

from geumul.scene.gltf import (
    GltfError,
    compose,
    empty_box,
    euler_xyz,
    expand_by_corners,
    multiply,
    read_gltf,
)
from geumul.scene.inspect import primitive_box, size_of
from geumul.scene.robot import Z_UP, RobotError, is_robot, posed, robot_file, robot_values


def own_size(
    root: Path, files: list[dict[str, Any]], obj: dict[str, Any], unit: str
) -> list[float] | None:
    """An object's size in meters, [w, h, d]: its own box at its scale, not turned. None when
    there's nothing to measure (a model that didn't read)."""
    box = own_box(root, files, obj, unit, compose([0, 0, 0], euler_xyz([0, 0, 0]), obj["scale"]))
    return None if box is None else size_of(box)


def own_box(
    root: Path, files: list[dict[str, Any]], obj: dict[str, Any], unit: str, m: Any
) -> dict[str, list[float]] | None:
    """An object's box in meters through the matrix ``m`` (``fit`` gives its turn and scale,
    without its place, for how far its bottom is below its origin). None as ``own_size``."""
    box = empty_box()
    if obj.get("build"):
        b = primitive_box(obj["build"])
        expand_by_corners(box, b["min"], b["max"], m)
    elif obj.get("source"):
        file = next((f["file"] for f in files if f["ref"] == obj["source"]), None)
        if file is None:
            return None
        try:
            if is_robot(obj["source"]):
                rf = robot_file(root, file)
                p = posed(rf, robot_values(rf, obj.get("joints") or {}, unit), multiply(m, Z_UP))
                box = p.box
            else:
                from geumul.assets.display import is_converted
                from geumul.scene.inspect import _read_model

                info = (
                    _read_model(str(file), root)[0] if is_converted(str(file)) else read_gltf(file)
                )
                expand_by_corners(box, info["min"], info["max"], m)
        except (GltfError, RobotError, OSError, ValueError, KeyError):
            return None
    else:
        return None
    if not math.isfinite(box["min"][0]):
        return None
    return box
