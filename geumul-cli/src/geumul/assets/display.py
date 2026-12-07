# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""A model in a format the browser can't read (FBX, USD), as a GLB to show it by.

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

from geumul.assets.derived import CONVERTED, write_derived
from geumul.assets.objects import geumul_dir
from geumul.exceptions import UsageError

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
    """Whether a model version can be shown here: always for a format the browser reads, and for
    an FBX or USD once its GLB is made, or when Blender is here to make it (and has not failed)."""
    if not is_converted(rel):
        return True
    if has_display(root, h):
        return True
    return not _failed_path(root, h).exists() and blender_here()
