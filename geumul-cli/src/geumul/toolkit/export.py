# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""Export: one version of a .glb asset as GLB, USDZ or STL, through Blender (in_blender.py's
export op), with an explicit scale and up axis. What `geumul export` and the model page's
Export… both run, by the asset op of that name (assets/ops.py).

It writes a file and says where; it doesn't add it. Adding it (as a new asset, or as the next
version of the asset at that path) is `geumul add`, or the page's button after an export.

Two steps, so the server can do the quick one where its other writes happen and run Blender
off to the side: plan() reads the store and picks the file, write() makes it.
"""

from __future__ import annotations

import os
import shutil
import tempfile
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from geumul import toolkit
from geumul.assets.history import missing_note
from geumul.assets.objects import has_object, object_path
from geumul.assets.store import AssetError, AssetStore
from geumul.exceptions import UsageError
from geumul.scene.files import inside

FORMATS = ("glb", "usdz", "stl")

#: Each format's usual up axis: glTF's is Y; USDZ is read Y up by Apple's Quick Look; STL goes
#: to slicers and CAD, which take Z up.
UP = {"glb": "y", "usdz": "y", "stl": "z"}


#: Formats that hold the model still: made from it as the viewer shows it, with no clip playing.
#: (Blender's glTF importer leaves a clip on, so a still export would hold its first frame: a
#: ball at the top of its bounce.)
STILL = ("usdz", "stl")


def without_clips(glb: bytes) -> bytes:
    """A .glb with its animations taken out of its JSON, and the rest byte for byte."""
    import json
    import struct

    if len(glb) < 20 or glb[:4] != b"glTF":
        return glb
    n, kind = struct.unpack("<I4s", glb[12:20])
    if kind != b"JSON":
        return glb
    doc = json.loads(glb[20 : 20 + n])
    if not doc.get("animations"):
        return glb
    del doc["animations"]
    text = json.dumps(doc, separators=(",", ":")).encode()
    text += b" " * (-len(text) % 4)
    rest = glb[20 + n :]
    head = struct.pack(
        "<4sII", b"glTF", struct.unpack("<I", glb[4:8])[0], 12 + 8 + len(text) + len(rest)
    )
    return head + struct.pack("<I4s", len(text), b"JSON") + text + rest


@dataclass
class Plan:
    root: Path
    asset: str
    path: str
    v: int
    object: Path
    dest: Path
    format: str
    scale: float
    up: str


def _number(v: Any, what: str) -> float:
    try:
        n = float(v)
    except (TypeError, ValueError):
        raise UsageError(f"{what} is a number, such as 0.001") from None
    if not n > 0 or n == float("inf"):
        raise UsageError(f"{what} is above 0, such as 0.001")
    return n


def plan(store: AssetStore, b: dict[str, Any]) -> Plan:
    """Which bytes, how, and where to: { asset, format, scale?, up?, v?, out?, force? }.
    out is absolute or from the project's top; by default the file goes beside the asset."""
    fmt = str(b.get("format") or "").lower().lstrip(".")
    if fmt not in FORMATS:
        raise UsageError(f"export writes glb, usdz or stl, not {fmt or 'nothing'}")
    scale = _number(b.get("scale", 1), "the scale")
    up = str(b.get("up") or UP[fmt]).lower()
    if up not in ("y", "z"):
        raise UsageError(f"the up axis is y or z, not {up}")
    ref = b.get("asset")
    if not isinstance(ref, str) or not ref:
        raise UsageError("export needs an asset: its id (a_…) or its path")
    try:
        a = store.resolve(ref)
        if a.removed:
            raise UsageError(f"{a.path} was removed. Run `geumul restore` first")
        if not a.path.lower().endswith(".glb"):
            raise UsageError(f"export works on .glb assets, and {a.path} isn't one")
        v = b.get("v")
        row = store.pick(a, str(v)) if v not in (None, "") else a.head
    except AssetError as e:
        raise UsageError(str(e)) from None
    if not has_object(store.root, row["hash"]):
        store.bring_back(a, [row])
    if not has_object(store.root, row["hash"]):
        raise UsageError(missing_note(store.root, a.path, row.get("v")))
    out = b.get("out")
    if isinstance(out, str) and out:
        dest = Path(os.path.normpath(out if os.path.isabs(out) else store.root / out))
    else:
        here = store.abs(a.path)
        dest = (
            here.with_name(f"{here.stem}-export.glb")
            if fmt == "glb"
            else here.with_suffix(f".{fmt}")
        )
    if dest.suffix.lower() != f".{fmt}":
        raise UsageError(f"a .{fmt} export is written to a .{fmt} file, not {dest.name}")
    if not inside(store.root, dest):
        raise UsageError(f"{out} is outside the project")
    if dest == store.abs(a.path):
        raise UsageError(f"that's {a.path} itself. Pick another file to write to")
    if dest.exists() and b.get("force") is not True:
        # the page offers to write over it; the CLI says how (commands/export.py)
        raise UsageError(f"{store.rel(dest)} is there already.")
    return Plan(
        store.root,
        a.id,
        a.path,
        int(row["v"]),
        object_path(store.root, row["hash"]),
        dest,
        fmt,
        scale,
        up,
    )


def write(p: Plan) -> dict[str, Any]:
    """The file, made in Blender and put in place: where it is, and what it holds."""
    with tempfile.TemporaryDirectory(prefix="geumul-export-") as tmp:
        # Blender's importer goes by the extension; the object store's files have none
        src = Path(tmp) / "in.glb"
        if p.format in STILL:
            src.write_bytes(without_clips(p.object.read_bytes()))
        else:
            shutil.copyfile(p.object, src)
        made = Path(tmp) / f"out.{p.format}"
        result = toolkit.run(
            {
                "op": "export",
                "in": str(src),
                "out": str(made),
                "format": p.format,
                "scale": p.scale,
                "up": p.up,
            }
        )
        p.dest.parent.mkdir(parents=True, exist_ok=True)
        part = p.dest.with_name(f".{p.dest.name}.{os.getpid()}.tmp")
        try:
            shutil.copyfile(made, part)
            part.replace(p.dest)
        except BaseException:
            part.unlink(missing_ok=True)
            raise
    done = result.get("done") or {}
    rel = os.path.relpath(p.dest, p.root).replace(os.sep, "/")
    return {
        "path": rel,
        "file": str(p.dest),
        "format": p.format,
        "scale": p.scale,
        "up": p.up,
        "from": {"id": p.asset, "path": p.path, "v": p.v},
        "size": done.get("size"),
        "triangles": (result.get("after") or {}).get("triangles"),
        "bytes": p.dest.stat().st_size,
        "blender": result.get("blender"),
    }


def usdz_of(glb: Path, into: Path) -> Path:
    """A .usdz of a GLB file as it is, made in Blender into the folder ``into``: for a model
    a scene uses that isn't an asset, which `export --usdz` packs without making it one."""
    src = into / "in.glb"
    data = glb.read_bytes()
    src.write_bytes(without_clips(data) if "usdz" in STILL else data)
    made = into / f"{glb.stem}.usdz"
    toolkit.run(
        {"op": "export", "in": str(src), "out": str(made), "format": "usdz", "scale": 1, "up": "y"}
    )
    src.unlink(missing_ok=True)
    return made
