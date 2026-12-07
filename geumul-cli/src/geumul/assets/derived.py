# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""Data made from an object's bytes, cached by hash and never the truth, as
src/assets/derived.ts keeps it: delete .geumul/stats/ and it all comes back.

    .geumul/stats/<hash>.json    a model's size, triangles and clips, read as `geumul inspect` reads it
    .geumul/display/<hash>.glb   an FBX or USD as a GLB, to show it by (assets/display.py)

    .geumul/thumbs/<hash>.r<rev>.webp         a model version's thumbnail (and .strip. its hover strip), lit by the default
    .geumul/thumbs/<hash>.r<rev>.l<fp>.webp   the same, lit by its model's own lighting (lighting.py's fingerprint)
    .geumul/thumbs/scene-<key>.webp      a scene's picture, keyed by its text and its files' change times
    .geumul/thumbs/scene-<key>.json      that scene's measured size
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

#: Every model format geumul shows: in the viewer, its thumbnail, `render` and `inspect`.
MODEL = re.compile(r"\.(glb|gltf|stl|obj|fbx|usd|usda|usdc|usdz)$", re.I)
#: A robot, URDF or MuJoCo's MJCF: its links and joints read by scene/robot.py and scene/mjcf.py, drawn by urdf-loader. Not an asset kind of its own yet.
ROBOT = re.compile(r"\.(urdf|xml)$", re.I)
#: Read as glTF.
GLTF = re.compile(r"\.(glb|gltf)$", re.I)
#: Read by three.js's STLLoader and OBJLoader in the browser, and by scene/meshes.py here.
MESH = re.compile(r"\.(stl|obj)$", re.I)
#: Shown through a GLB that Blender makes (assets/display.py).
CONVERTED = re.compile(r"\.(fbx|usd|usda|usdc|usdz)$", re.I)
#: Bumped when the stats gain a field, so cached stats are read again (the TypeScript's number).
STATS_VERSION = 2
#: How thumbnails are drawn; their file names carry it. 4: lit by lighting.py's DEFAULT, the viewer's own.
#: 5: that default made calmer (a weak environment, so a white wall's faces differ).
THUMB_REV = 5


def is_model(rel: str) -> bool:
    return MODEL.search(rel) is not None


def stats_path(root: Path, h: str) -> Path:
    return geumul_dir(root) / "stats" / f"{h}.json"


def _lit(fp: str | None) -> str:
    return f".l{fp}" if fp else ""


def thumb_path(root: Path, h: str, fp: str | None = None) -> Path:
    """A version's thumbnail; ``fp`` is its model's own lighting's fingerprint, None for the default."""
    return geumul_dir(root) / "thumbs" / f"{h}.r{THUMB_REV}{_lit(fp)}.webp"


def strip_path(root: Path, h: str, fp: str | None = None) -> Path:
    return geumul_dir(root) / "thumbs" / f"{h}.strip.r{THUMB_REV}{_lit(fp)}.webp"


def thumb_url(base: str, h: str, fp: str | None = None) -> str:
    """Where the page asks for a version's thumbnail (server/assets.py serves it, drawing it the first time)."""
    return f"{base}/thumbs/{h}{_lit(fp)}.webp?r={THUMB_REV}"


def strip_url(base: str, h: str, fp: str | None = None) -> str:
    return f"{base}/thumbs/{h}{_lit(fp)}.strip.webp?r={THUMB_REV}"


#: How scene pictures are drawn; part of their key, so bumping it draws them all again.
SCENE_THUMB_REV = 1


def scene_thumb_key(text: str, files: list[dict[str, Any]]) -> str:
    """What a scene's picture depends on: its file's text and the change time of
    each file it names. Any of them changing is a new key, so a new picture; the
    old one is left for `geumul gc`-style cleanup, as model thumbs are."""
    import hashlib

    parts = [f"scene-thumb r{SCENE_THUMB_REV} r{THUMB_REV}", text]
    parts += sorted(f"{f['ref']}\t{f['mtime']}" for f in files)
    return hashlib.sha256("\n".join(parts).encode("utf-8")).hexdigest()


def scene_thumb_path(root: Path, key: str) -> Path:
    return geumul_dir(root) / "thumbs" / f"scene-{key}.webp"


def scene_thumb_meta_path(root: Path, key: str) -> Path:
    """The scene's measured size beside its picture, as `{ "size": [w, h, d] | null }`."""
    return geumul_dir(root) / "thumbs" / f"scene-{key}.json"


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
    (that's cached too, so it isn't tried again). An FBX or USD is read from the
    GLB it's shown by, and has none until that's made (its thumbnail makes it)."""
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
    source = object_path(root, h)
    if CONVERTED.search(rel):
        from geumul.assets.display import display_path

        source = display_path(root, h)
        if not source.exists():
            return None  # not cached: it's read once the GLB is made
    stats: dict[str, Any] | None = None
    try:
        if MESH.search(rel):
            from geumul.scene.meshes import read_mesh

            g = read_mesh(source, os.path.splitext(rel)[1])
        else:
            g = read_gltf(source)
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
