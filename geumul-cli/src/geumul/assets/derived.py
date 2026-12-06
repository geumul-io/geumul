# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""Data made from an object's bytes, cached by hash and never the truth, as
src/assets/derived.ts keeps it: delete .geumul/stats/ and it all comes back.

    .geumul/stats/<hash>.json    a model's size, triangles and clips, read as `geumul inspect` reads it

Thumbnails and strips (.geumul/thumbs/) come with the render engine, in phase 3.
"""

from __future__ import annotations

import json
import os
import re
import secrets
from pathlib import Path
from typing import Any

from geumul.assets.objects import geumul_dir, has_object, object_path
from geumul.js import fixed, stringify
from geumul.scene.gltf import read_gltf

MODEL = re.compile(r"\.(glb|gltf)$", re.I)
#: Bumped when the stats gain a field, so cached stats are read again (the TypeScript's number).
STATS_VERSION = 2
#: How thumbnails are drawn (the TypeScript's THUMB_REV); their file names carry it.
THUMB_REV = 3


def is_model(rel: str) -> bool:
    return MODEL.search(rel) is not None


def stats_path(root: Path, h: str) -> Path:
    return geumul_dir(root) / "stats" / f"{h}.json"


def thumb_path(root: Path, h: str) -> Path:
    return geumul_dir(root) / "thumbs" / f"{h}.r{THUMB_REV}.webp"


def strip_path(root: Path, h: str) -> Path:
    return geumul_dir(root) / "thumbs" / f"{h}.strip.r{THUMB_REV}.webp"


def strip_clip(clips: list[dict[str, Any]]) -> dict[str, Any] | None:
    """The clip a strip shows: the first that isn't a rest pose, else the first."""
    for c in clips:
        if not re.match(r"(idle|rest|t-?pose|bind)", c["name"], re.I):
            return c
    return clips[0] if clips else None


def write_derived(file: Path, data: str | bytes) -> None:
    """Writes a derived file whole, so a reader never sees half of one."""
    file.parent.mkdir(parents=True, exist_ok=True)
    tmp = file.with_name(f"{file.name}.{os.getpid()}.{secrets.token_hex(3)}.tmp")
    try:
        tmp.write_bytes(data.encode("utf-8") if isinstance(data, str) else data)
        tmp.replace(file)
    except BaseException:
        tmp.unlink(missing_ok=True)
        raise


def has_stats(root: Path, h: str) -> bool:
    return stats_path(root, h).exists()


def model_stats(root: Path, h: str, rel: str) -> dict[str, Any] | None:
    """A model version's stats, from the cache or read now and cached. None for a
    file that isn't a model, one whose bytes aren't here, or one that won't read
    (that's cached too, so it isn't tried again)."""
    if not is_model(rel):
        return None
    file = stats_path(root, h)
    try:
        cached = json.loads(file.read_text(encoding="utf-8"))
        if cached.get("v") == STATS_VERSION:
            return cached.get("stats")
    except (OSError, ValueError, AttributeError):
        pass  # not made yet
    if not has_object(root, h):
        return None
    stats: dict[str, Any] | None = None
    try:
        g = read_gltf(object_path(root, h))
        stats = {
            "triangles": g["triangles"],
            "vertices": g["vertices"],
            "size": [fixed(g["max"][i] - g["min"][i], 6) for i in range(3)],
            "materials": len(g["materials"]),
            "textures": len(g["textures"]),
            "clips": g["clips"],
        }
    except Exception:  # noqa: BLE001 - a .gltf whose buffers are separate files, or a broken file
        stats = None
    try:
        write_derived(file, stringify({"v": STATS_VERSION, "stats": stats}) + "\n")
    except OSError:
        pass  # a cache: not having it costs a re-read
    return stats
