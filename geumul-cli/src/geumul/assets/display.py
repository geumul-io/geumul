# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""A model in a format the browser can't read (FBX, USD), as a file to show it by.

A USD is flattened by usd-core into one USDZ, which three.js's USDLoader reads
(usd_display), so it shows without Blender; Blender's GLB of it is the fallback.

The viewer, thumbnails, `geumul render` and `geumul inspect` read GLB, glTF, STL and OBJ
themselves. FBX and USD go through the toolkit's Blender (geumul/toolkit, the one entry point
to Blender) into a GLB, which is derived data, like a thumbnail: kept by the bytes' hash, never
a version, and the original stays the asset.

    .geumul/display/<hash>.glb    the GLB it is shown by
    .geumul/display/<hash>.txt    why Blender couldn't read it, so it isn't tried again

The folder has its own .gitignore, since projects made before it existed have a
.geumul/.gitignore without it.
"""

from __future__ import annotations

import os
import shutil
import tempfile
from pathlib import Path
from typing import Any

from geumul.assets.derived import CONVERTED, write_derived
from geumul.assets.objects import geumul_dir
from geumul.exceptions import UsageError
from geumul.scene.validate import USD_KINDS

#: The formats Blender shows, by their usual names.
FORMATS = {".fbx": "FBX", ".usd": "USD", ".usda": "USD", ".usdc": "USD", ".usdz": "USDZ"}


class CantShow(UsageError):
    """Blender couldn't read the file. Said again each time, without running Blender again."""


def is_converted(rel: str) -> bool:
    return CONVERTED.search(rel) is not None


def display_dir(root: Path) -> Path:
    return geumul_dir(root) / "display"


def display_path(root: Path, h: str) -> Path:
    return display_dir(root) / f"{h}.glb"


def _failed_path(root: Path, h: str) -> Path:
    return display_dir(root) / f"{h}.txt"


def has_display(root: Path, h: str) -> bool:
    return display_path(root, h).exists()


def display_glb(root: Path, h: str, src: Path, ext: str) -> Path:
    """The GLB that shows ``src`` (an FBX or USD whose bytes hash to ``h``): made in Blender the
    first time, then kept. Raises NoBlender when there's no Blender (said each time, since one
    may be installed later), or CantShow when Blender couldn't read it."""
    from geumul import toolkit

    out = display_path(root, h)
    if out.exists():
        return out
    failed = _failed_path(root, h)
    if failed.exists():
        raise CantShow(failed.read_text(encoding="utf-8").strip())
    try:
        toolkit.blender()
    except toolkit.NoBlender:
        # before any work, in words about the file rather than the toolkit
        raise toolkit.NoBlender(
            f"reading {FORMATS.get(ext.lower(), ext.lstrip('.').upper())} files needs Blender. "
            "Run `geumul install --blender` to download Blender 4.5 LTS"
        ) from None
    d = display_dir(root)
    d.mkdir(parents=True, exist_ok=True)
    ignore = d / ".gitignore"
    if not ignore.exists():
        write_derived(ignore, "# Written by geumul: made from the objects, so not committed.\n*\n")
    with tempfile.TemporaryDirectory(prefix="geumul-display-") as tmp:
        # Blender's importer goes by the extension, which a version's bytes don't have. A
        # working file is read where it is, so a USD's references to files beside it resolve.
        named = src
        if src.suffix.lower() != ext.lower():
            named = Path(tmp) / f"in{ext.lower()}"
            try:
                os.symlink(src, named)
            except OSError:
                shutil.copyfile(src, named)
        made = Path(tmp) / "out.glb"
        try:
            toolkit.run({"op": "convert", "in": str(named), "out": str(made)})
        except toolkit.NoBlender:
            raise
        except UsageError as e:
            # Blender ran and said why: keep that, so it isn't run again on these bytes
            write_derived(failed, f"{e}\n")
            raise CantShow(str(e)) from None
        write_derived(out, made.read_bytes())
    return out


#: Each file's hash, by its path and stat, so a scene's pushes don't read its textures again.
_hashes: dict[str, tuple[tuple[int, int], str]] = {}


def _hash(path: str) -> str:
    from geumul.assets.objects import hash_file

    st = os.stat(path)
    stat = (st.st_mtime_ns, st.st_size)
    known = _hashes.get(path)
    if known and known[0] == stat:
        return known[1]
    h = hash_file(Path(path))[0]
    _hashes[path] = (stat, h)
    return h


def usd_key(file: Path) -> tuple[str, list[Path]] | None:
    """What a USD file's USDZ is kept by: the hashes of every file it uses (its layers, the
    layers they reference, their textures), and those files. None when usd-core can't read it."""
    import hashlib
    import importlib

    try:
        Sdf: Any = importlib.import_module("pxr.Sdf")
        UsdUtils: Any = importlib.import_module("pxr.UsdUtils")
    except ImportError:
        return None
    try:
        layers, assets, _unresolved = UsdUtils.ComputeAllDependencies(Sdf.AssetPath(str(file)))
    except Exception:  # noqa: BLE001 - a file usd-core can't parse
        return None
    if not layers:
        return None
    key = hashlib.sha256()
    used = []
    for path in sorted({lay.realPath for lay in layers} | set(assets)):
        if path and os.path.isfile(path):
            key.update(_hash(path).encode())
            used.append(Path(path))
    return key.hexdigest(), used


def usd_display_version(root: Path, src: Path, ext: str) -> Path:
    """usd_display for a version's bytes, which are kept without their extension."""
    with tempfile.TemporaryDirectory(prefix="geumul-display-") as tmp:
        named = Path(tmp) / f"in{ext.lower()}"
        try:
            os.symlink(src, named)
        except OSError:
            shutil.copyfile(src, named)
        return usd_display(root, named)


def usd_display(root: Path, file: Path) -> Path:
    """The USDZ that shows a USD file in the browser (three.js's USDLoader): flattened by
    usd-core into one layer, so its references and sublayers are in it, packaged with its
    textures. Kept by the hashes of every file it uses, so changing a file it references
    makes a new one. Raises CantShow when usd-core can't read it."""
    import importlib

    try:
        # Any, as usd.py takes them: pxr's stubs don't list what its modules hold
        Sdf: Any = importlib.import_module("pxr.Sdf")
        Usd: Any = importlib.import_module("pxr.Usd")
        UsdUtils: Any = importlib.import_module("pxr.UsdUtils")
    except ImportError:
        raise CantShow("showing USD needs usd-core: `pip install geumul[usd]`") from None
    found = usd_key(file)
    if found is None:
        raise CantShow(f"USD can't read {file.name}")
    out = display_dir(root) / f"{found[0]}.usdz"
    if out.exists():
        return out
    stage = Usd.Stage.Open(str(file))
    if stage is None:
        raise CantShow(f"USD can't read {file.name}")
    d = display_dir(root)
    d.mkdir(parents=True, exist_ok=True)
    ignore = d / ".gitignore"
    if not ignore.exists():
        write_derived(ignore, "# Written by geumul: made from the objects, so not committed.\n*\n")
    with tempfile.TemporaryDirectory(prefix="geumul-display-") as tmp:
        from geumul.scene.usd_mesh import mesh_shapes

        # text, not crate: three.js r187 reads a crate file's transforms wrong
        flat = Path(tmp) / "model.usda"
        layer = stage.Flatten()
        # said outright, since three.js reads an unsaid unit as metres and USD as centimetres
        # (and an unsaid up axis as Y, which USD also leaves to the reader's default)
        UsdGeom: Any = importlib.import_module("pxr.UsdGeom")
        made = Usd.Stage.Open(layer)
        UsdGeom.SetStageMetersPerUnit(made, UsdGeom.GetStageMetersPerUnit(stage))
        UsdGeom.SetStageUpAxis(made, UsdGeom.GetStageUpAxis(stage))
        # three.js draws only meshes: a Cube or Sphere prim becomes one
        mesh_shapes(made)
        layer.Export(str(flat))
        made = Path(tmp) / "model.usdz"
        if not UsdUtils.CreateNewUsdzPackage(Sdf.AssetPath(str(flat)), str(made)):
            raise CantShow(f"USD can't package {file.name}")
        write_derived(out, made.read_bytes())
    return out


#: How long whether Blender is here is trusted, since finding it runs it.
_BLENDER_S = 60.0
_blender: dict[str, float | bool] = {}


def display_file(root: Path, file: Path) -> Path:
    """The GLB that shows a file in the project, versioned or not: by its bytes' hash, so a file
    whose bytes a version holds shares that version's GLB."""
    from geumul.assets.objects import hash_file

    h, _size = hash_file(file)
    return display_glb(root, h, file, file.suffix)


def blender_here() -> bool:
    """Whether the toolkit's Blender is on this machine, looked up at most once a minute."""
    import time

    from geumul import toolkit

    now = time.monotonic()
    if now - float(_blender.get("at", -_BLENDER_S * 2)) >= _BLENDER_S:
        try:
            toolkit.blender()
            _blender["here"] = True
        except toolkit.NoBlender:
            _blender["here"] = False
        _blender["at"] = now
    return bool(_blender["here"])


def can_show(root: Path, h: str, rel: str) -> bool:
    """Whether a model version can be shown here: always for a format the browser reads, for a
    USD when usd-core is installed, and for an FBX (or a USD without usd-core) once its GLB is
    made, or when Blender is here to make it (and has not failed)."""
    if not is_converted(rel):
        return True
    if rel.lower().endswith(USD_KINDS) and usd_here():
        return True
    if has_display(root, h):
        return True
    return not _failed_path(root, h).exists() and blender_here()


def usd_here() -> bool:
    """Whether usd-core is installed, so a USD is shown without Blender."""
    import importlib.util

    return importlib.util.find_spec("pxr") is not None
