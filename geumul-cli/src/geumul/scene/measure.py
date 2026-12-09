# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""An object's own size: its model's or primitive's extent times its ``scale``, in meters,
not turned (``rotate`` left out), so a chair turned 45° isn't measured wider than it is. It
reads what ``inspect`` reads, so ``geumul test``'s sizes check and ``fit`` agree."""

from __future__ import annotations

import math
from pathlib import Path
from typing import Any

from geumul.scene.gltf import GltfError
from geumul.scene.inspect import measure_object, size_of
from geumul.scene.robot import RobotError


def own_size(
    root: Path, files: list[dict[str, Any]], obj: dict[str, Any], unit: str
) -> list[float] | None:
    """An object's size in meters, [w, h, d]: its own box at its scale, not turned. None when
    there's nothing to measure (a model that didn't read). Read as ``inspect`` reads it
    (measure_object), standing at the origin unturned."""
    if not obj.get("build") and not obj.get("source"):
        return None
    alone = {**obj, "at": [0, 0, 0], "rotate": [0, 0, 0]}
    try:
        box = measure_object(root, files, "", alone, unit).box
    except (GltfError, RobotError, OSError, ValueError, KeyError):
        return None
    if not math.isfinite(box["min"][0]):
        return None
    return size_of(box)


def own_box(
    root: Path,
    files: list[dict[str, Any]],
    obj: dict[str, Any],
    unit: str,
    rotate: list[float],
    scale: list[float],
) -> dict[str, list[float]] | None:
    """An object's box in meters, turned by ``rotate`` and at ``scale`` but at the origin:
    ``fit``'s measure of how far its bottom is below its origin. Read as ``own_size`` reads
    it. None as ``own_size``."""
    if not obj.get("build") and not obj.get("source"):
        return None
    alone = {**obj, "at": [0, 0, 0], "rotate": rotate, "scale": scale}
    try:
        box = measure_object(root, files, "", alone, unit).box
    except (GltfError, RobotError, OSError, ValueError, KeyError):
        return None
    if not math.isfinite(box["min"][0]):
        return None
    return box
