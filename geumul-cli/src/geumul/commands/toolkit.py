# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""``geumul toolkit``: extra tools for 3D files, run in Blender (geumul/toolkit).

Each one writes a .glb and adds it as a version, as `geumul add` does, with a note saying what
was done, so the history shows the step:

    toolkit convert <file>      FBX, OBJ, STL, PLY, USD, DAE, Alembic or glTF → a .glb beside it
    toolkit clean <asset>       merge points, fix normals, remove loose bits, apply scale
    toolkit decimate <asset>    fewer triangles: --ratio 0.3, or --triangles 5000

clean and decimate start from the asset's newest version and write over its file, so they
refuse when the file has changes no version holds (--force to go ahead).
"""

from __future__ import annotations

import os
import shutil
import tempfile
import time
from pathlib import Path
from typing import Any

import typer

from geumul import toolkit
from geumul.assets.history import missing_note
from geumul.assets.objects import has_object, object_path
from geumul.assets.store import AssetError, AssetStore
from geumul.cli_options import emits_json, in_project
from geumul.commands.assets import (
    PORT_OPTION,
    THREAD_OPTION,
    _asset_arg,
    _done,
    _store,
    _write,
    thread_arg,
)
from geumul.exceptions import UsageError
from geumul.output import out_json, timing, warn
from geumul.scene.gltf import GltfError, read_gltf

app = typer.Typer(
    help=(
        "Convert, clean or decimate 3D files in Blender. Each one adds its .glb as a version, "
        "with a note saying what was done."
    ),
    no_args_is_help=True,
)

#: Below this many triangles, decimating tends to wreck a model's shape (design's chair: 188 → 55).
FEW_TRIANGLES = 500

NOTE_OPTION = typer.Option(
    None, "--note", help='The version\'s note. Default: what was done, such as "Decimated to 30%".'
)
FORCE_OPTION = typer.Option(
    False, "--force", help="Write over the file even if it changed since its newest version."
)


def _replace(dest: Path, made: Path) -> None:
    """The working file, written aside and renamed."""
    dest.parent.mkdir(parents=True, exist_ok=True)
    tmp = dest.with_name(f".{dest.name}.{os.getpid()}.tmp")
    try:
        shutil.copyfile(made, tmp)
        tmp.replace(dest)
    except BaseException:
        tmp.unlink(missing_ok=True)
        raise


def _tracked(store: AssetStore, path: Path) -> Any:
    """The asset at ``path``, if one is there."""
    try:
        a = store.resolve(str(path))
    except AssetError:
        return None
    return None if a.removed else a


def _refuse_unrecorded(store: AssetStore, a: Any, force: bool) -> None:
    if not force:
        try:
            store._refuse_unrecorded(a, "write over it")
        except AssetError as e:
            raise UsageError(str(e)) from None


def _added(
    ctx: typer.Context,
    project: Path,
    dest: Path,
    result: dict[str, Any],
    settings: dict[str, Any],
    note: str,
    made_in: dict[str, str] | None,
    port: str | None,
    started: float,
    command: str,
) -> None:
    body: dict[str, Any] = {"files": [str(dest)], "note": note, "tags": []}
    if made_in:
        body["thread"] = made_in
    a = _write("add", body, project, port=port)["assets"][0]
    before, after = result.get("before") or {}, result.get("after") or {}
    tris = (
        f"{after.get('triangles', 0)} triangles"
        if command == "convert"
        else f"{before.get('triangles', 0)} → {after.get('triangles', 0)} triangles"
    )
    out_json({"asset": a, "toolkit": {**result, "settings": settings}, "note": note})
    timing(f"toolkit {command}", started, a["path"], tris)
    _done()


@app.command("convert")
@in_project(folder=True)
@emits_json()
def convert(
    ctx: typer.Context,
    file: str = typer.Argument(..., help="An FBX, OBJ, STL, PLY, USD, DAE, Alembic or glTF file."),
    out_path: str | None = typer.Option(
        None, "--out", help="Where to write the .glb. Default: beside the file, with its name."
    ),
    note: str | None = NOTE_OPTION,
    force: bool = FORCE_OPTION,
    thread: str | None = THREAD_OPTION,
    port: str | None = PORT_OPTION,
    project: Path | None = None,
) -> None:
    """Convert a file to .glb and add it.

    Its result is the version's `asset`, `toolkit` (the triangles, and the exact settings)
    and the version's `note`.
    """
    started = time.perf_counter()
    assert project is not None
    made_in = thread_arg(thread)
    src = Path(os.path.abspath(file))
    if not src.is_file():
        raise UsageError(f"no such file {file}")
    if src.suffix.lower() not in toolkit.CONVERTS:
        raise UsageError(
            f"convert reads {', '.join(e.lstrip('.').upper() for e in toolkit.CONVERTS)}, not {src.suffix or 'a file with no extension'}"
        )
    dest = Path(os.path.abspath(out_path)) if out_path else src.with_suffix(".glb")
    if dest.suffix.lower() != ".glb":
        raise UsageError(f"--out is a .glb file, not {dest.name}")
    store = _store(project)
    if dest.exists():
        a = _tracked(store, dest)
        if a:
            _refuse_unrecorded(store, a, force)
            warn(
                f"{a.path} is an asset already: this conversion is its next version. "
                "`geumul versions` lists the earlier ones, and `geumul restore` puts one back"
            )
        elif not force:
            raise UsageError(
                f"{dest} is there already. Pass --out to write elsewhere, or --force to write over it"
            )
    with tempfile.TemporaryDirectory(prefix="geumul-toolkit-") as tmp:
        made = Path(tmp) / "out.glb"
        result = toolkit.run({"op": "convert", "in": str(src), "out": str(made)})
        _replace(dest, made)
    rel = os.path.relpath(src, project).replace(os.sep, "/")
    settings = {"from": rel, "out": os.path.relpath(dest, project).replace(os.sep, "/")}
    note = note or toolkit.describe(result, rel) or "Converted"
    _added(ctx, project, dest, result, settings, note, made_in, port, started, "convert")


def _rework(
    ctx: typer.Context,
    project: Path | None,
    asset: str,
    job: dict[str, Any],
    force: bool,
    thread: str | None,
    port: str | None,
    command: str,
    note: str | None,
) -> None:
    """clean and decimate: the asset's newest version through Blender, as a new version."""
    started = time.perf_counter()
    assert project is not None
    made_in = thread_arg(thread)
    store = _store(project)
    try:
        a = store.resolve(_asset_arg(asset, f"toolkit {command}"))
    except AssetError as e:
        raise UsageError(str(e)) from None
    if a.removed:
        raise UsageError(f"{a.path} was removed. Run `geumul restore` first")
    if not a.path.lower().endswith(".glb"):
        raise UsageError(
            f"{command} works on .glb assets. Run `geumul toolkit convert {a.path}` first"
        )
    _refuse_unrecorded(store, a, force)
    head = a.head
    if not has_object(store.root, head["hash"]):
        store.bring_back(a, [head])
    if not has_object(store.root, head["hash"]):
        raise UsageError(missing_note(store.root, a.path, head.get("v")))
    with tempfile.TemporaryDirectory(prefix="geumul-toolkit-") as tmp:
        # Blender's importer goes by the extension; the object store's files have none
        src = Path(tmp) / "in.glb"
        shutil.copyfile(object_path(store.root, head["hash"]), src)
        made = Path(tmp) / "out.glb"
        result = toolkit.run({**job, "op": command, "in": str(src), "out": str(made)})
        # the triangles and points the files hold: Blender's own counts are of its meshes,
        # which split points (and drop flat triangles) differently from the exporter
        for key, file in (("before", src), ("after", made)):
            try:
                info = read_gltf(file)
            except (GltfError, OSError, ValueError):
                continue
            result[key] = {"triangles": info["triangles"], "points": info["vertices"]}
        said = toolkit.describe(result)
        if said is None:
            # nothing changed: no version, and the file stays as it was (design, e8ae6942)
            out_json({"asset": None, "toolkit": {**result, "settings": job}, "note": None})
            timing(f"toolkit {command}", started, a.path, "nothing to change")
            _done()
        _replace(store.abs(a.path), made)
    before = (result.get("before") or {}).get("triangles") or 0
    if command == "decimate" and before < FEW_TRIANGLES:
        after = (result.get("after") or {}).get("triangles") or 0
        warn(
            f"{a.path} went from {before} triangles to {after}. Decimating a model this small "
            f"often breaks its shape. Check it with `geumul render {a.path}`. To undo, run "
            f"`geumul restore {a.path} v{a.versions}`."
        )
    _added(
        ctx,
        project,
        store.abs(a.path),
        result,
        job,
        note or said,
        made_in,
        port,
        started,
        command,
    )


@app.command("clean")
@in_project(folder=True)
@emits_json()
def clean(
    ctx: typer.Context,
    asset: str = typer.Argument(..., help="The asset: its id, link or path."),
    merge: float = typer.Option(
        0.0001, "--merge", help="Merge points closer than this (in the file's units)."
    ),
    no_merge: bool = typer.Option(False, "--no-merge", help="Don't merge points."),
    no_normals: bool = typer.Option(False, "--no-normals", help="Don't fix normals."),
    no_loose: bool = typer.Option(False, "--no-loose", help="Don't remove loose points and edges."),
    no_scale: bool = typer.Option(False, "--no-scale", help="Don't apply scale."),
    note: str | None = NOTE_OPTION,
    force: bool = FORCE_OPTION,
    thread: str | None = THREAD_OPTION,
    port: str | None = PORT_OPTION,
    project: Path | None = None,
) -> None:
    """Clean a model's mesh and add it as a version.

    Merges points, fixes normals, removes loose bits and applies scale; each can be switched off.
    Its result is the version's `asset`, `toolkit` (the triangles, and the exact settings)
    and the version's `note`.
    """
    if no_merge and no_normals and no_loose and no_scale:
        raise UsageError("every step is switched off, so there's nothing to clean")
    if merge <= 0 and not no_merge:
        raise UsageError("--merge is a distance above 0; --no-merge switches merging off")
    job = {
        "merge": None if no_merge else merge,
        "normals": not no_normals,
        "loose": not no_loose,
        "scale": not no_scale,
    }
    _rework(ctx, project, asset, job, force, thread, port, "clean", note)


@app.command("decimate")
@in_project(folder=True)
@emits_json()
def decimate(
    ctx: typer.Context,
    asset: str = typer.Argument(..., help="The asset: its id, link or path."),
    ratio: float | None = typer.Option(
        None, "--ratio", help="The share of triangles to leave, above 0 and below 1, such as 0.3."
    ),
    triangles: int | None = typer.Option(
        None, "--triangles", help="About how many triangles to leave."
    ),
    note: str | None = NOTE_OPTION,
    force: bool = FORCE_OPTION,
    thread: str | None = THREAD_OPTION,
    port: str | None = PORT_OPTION,
    project: Path | None = None,
) -> None:
    """Decimate a model to fewer triangles and add it as a version.

    Its result is the version's `asset`, `toolkit` (the triangles before and after, and the
    exact settings) and the version's `note`.
    """
    if (ratio is None) == (triangles is None):
        raise UsageError(
            "decimate needs one of --ratio (such as 0.3) or --triangles (such as 5000)"
        )
    if ratio is not None and not 0 < ratio < 1:
        raise UsageError("--ratio is above 0 and below 1, such as 0.3")
    if triangles is not None and triangles < 1:
        raise UsageError("--triangles is 1 or more")
    job: dict[str, Any] = {"ratio": ratio} if ratio is not None else {"triangles": triangles}
    _rework(ctx, project, asset, job, force, thread, port, "decimate", note)
