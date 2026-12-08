# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""``geumul export <asset> --format glb|usdz|stl``: one version of a model as another file,
made in Blender (geumul/toolkit/export.py), with its scale and up axis said outright.

It goes through the geumul server's POST /api/projects/:slug/assets/export when one can be
had, the route the model page's Export… uses, else runs here. --add then adds the file, as
`geumul add` does: a new asset, or the next version of the one at that path.

``geumul export <scene> --format glb`` writes a whole scene as one GLB, made from the studio's
own scene in the render page (web/src/render/export-glb.ts, issue #179): no Blender.

``geumul export <scene> --format usdz`` (or ``--usdz``) packages a whole scene as one .usdz
other tools open (scene/usd_export.py): each GLB model's .usdz is made here first, as
`export <model> --format usdz --add` makes it, unless the one beside it was made from the
model's newest version already. ``--format usd`` is that package flattened into one plain
.usd layer, models inlined, its images in ``<name>_assets/`` beside it.
"""

from __future__ import annotations

import time
from pathlib import Path
from typing import Any

import typer

from geumul.cli_options import emits_json, in_project
from geumul.commands.assets import PORT_OPTION, THREAD_OPTION, _asset_arg, _done, _write, thread_arg
from geumul.exceptions import UsageError
from geumul.output import out, out_json, timing
from geumul.toolkit.export import FORMATS, UP, usdz_of

#: What a scene exports as (issue #179): one GLB, a USDZ package, or one plain USD layer.
SCENE_FORMATS = ("glb", "usdz", "usd")


def _size(size: list[float] | None, scale: float) -> str:
    """[0.48, 0.505, 0.48] → "48 × 50.5 × 48 cm" (w × h × d), in the unit that reads best;
    scaled, the file's own numbers, since a scaled length is in no unit Geumul knows."""
    if not size:
        return ""
    if scale != 1:
        return f"scale {scale:g}, " + " × ".join(f"{round(n, 4):g}" for n in size)
    big = max(size)
    unit, k = ("m", 1.0) if big >= 1 else ("cm", 100.0) if big >= 0.01 else ("mm", 1000.0)
    return " × ".join(f"{round(n * k, 2):g}" for n in size) + f" {unit}"


@in_project(folder=True)
@emits_json()
def export(
    ctx: typer.Context,
    asset: str = typer.Argument(
        ..., help="The asset: its id, link or path. A .glb, or a scene (its name or file)."
    ),
    fmt: str | None = typer.Option(
        None, "--format", "-f", help="A model: glb, usdz or stl. A scene: glb, usdz or usd."
    ),
    usdz: bool = typer.Option(
        False,
        "--usdz",
        help="A scene as one .usdz: the same as --format usdz.",
    ),
    shot: str | None = typer.Option(
        None,
        "--shot",
        help="A scene's .usdz or .usd: a shot, baked in a frame at a time. Default: none, a still.",
    ),
    variant: str | None = typer.Option(
        None, "--variant", help="A scene's export: the variant it shows. Default: none."
    ),
    scale: float = typer.Option(
        1.0, "--scale", help="Multiplies every length, such as 1000 for an STL in millimeters."
    ),
    up: str | None = typer.Option(
        None, "--up", help="The file's up axis, y or z. Default: y for glb and usdz, z for stl."
    ),
    version: str | None = typer.Option(
        None, "--version", help="The version to export, such as v2. Default: the newest."
    ),
    out_path: str | None = typer.Option(
        None,
        "--out",
        help="Where to write it. Default: beside the asset, with its name (chair.usdz; chair-export.glb).",
    ),
    force: bool = typer.Option(False, "--force", help="Write over a file that's there already."),
    add: bool = typer.Option(
        False, "--add", help="Add the file as an asset, or as the next version of the one there."
    ),
    note: str | None = typer.Option(
        None,
        "--note",
        help='With --add, the version\'s note. Default: "Exported from chair.glb v3".',
    ),
    thread: str | None = THREAD_OPTION,
    port: str | None = PORT_OPTION,
    project: Path | None = None,
) -> None:
    """Export a model as GLB, USDZ or STL, made in Blender.

    Prints the file's path; with --add, the asset's line, as add prints it.
    """
    started = time.perf_counter()
    assert project is not None
    # a scene: --format glb|usdz|usd (--usdz is --format usdz)
    if usdz and fmt is not None:
        raise UsageError("--usdz is --format usdz; give one of them")
    scene_fmt = "usdz" if usdz else fmt.lower().lstrip(".") if fmt is not None else None
    if scene_fmt in SCENE_FORMATS and (usdz or _names_a_scene(project, asset)):
        if scale != 1.0 or up is not None or version or add or note:
            given = next(
                f
                for f, on in (
                    ("--scale", scale != 1.0), ("--up", up), ("--version", version),
                    ("--add", add), ("--note", note),
                )
                if on
            )  # fmt: skip
            raise UsageError(f"{given} is for a model's export, not a scene's")
        if scene_fmt == "glb":
            if shot is not None:
                raise UsageError("--shot is for a scene's .usdz or .usd; a GLB is a still")
            _scene_glb(ctx, project, asset, variant, out_path, force, port, started)
        else:
            _scene_usdz(ctx, project, asset, shot, variant, out_path, force, thread, port, started, flat=scene_fmt == "usd")  # fmt: skip
        return
    if shot is not None or variant is not None:
        raise UsageError(
            f"--{'shot' if shot is not None else 'variant'} is for a scene's export: give --format usdz or usd"
        )
    if fmt is None:
        raise UsageError(
            "export needs --format: glb, usdz or stl for a model; glb, usdz or usd for a scene"
        )
    fmt = fmt.lower().lstrip(".")
    if fmt not in FORMATS:
        if fmt == "usd":
            raise UsageError(
                f"--format usd is for a scene, and {asset} isn't one; a model exports as glb, usdz or stl"
            )
        raise UsageError(f"--format is glb, usdz or stl for a model, not {fmt}")
    if up is not None and up.lower() not in ("y", "z"):
        raise UsageError(f"--up is y or z, not {up}")
    if note is not None and not add:
        raise UsageError("--note is the note of the version --add makes; pass --add too")
    made_in = thread_arg(thread)
    body: dict[str, Any] = {
        "asset": _asset_arg(asset, "export"),
        "format": fmt,
        "scale": scale,
        "up": (up or UP[fmt]).lower(),
        "force": force,
    }
    if version:
        body["v"] = version
    if out_path:
        body["out"] = str(Path(out_path).absolute())
    try:
        done = _write("export", body, project, port=port)
    except UsageError as e:
        if str(e).endswith(" is there already."):
            raise UsageError(
                f"{e} Pass --force to write over it, or --out to write elsewhere"
            ) from None
        raise
    said = f"{done['format']}, {done['up'].upper()} up, {_size(done.get('size'), done['scale'])}"
    if not add:
        if ctx.obj.get("json"):
            out_json({"export": done})
        else:
            out(done["file"])
        timing("export", started, done["path"], said)
        _done()
    src = done["from"]
    added: dict[str, Any] = {
        "files": [done["file"]],
        "note": note or f"Exported from {Path(src['path']).name} v{src['v']}",
        "tags": [],
    }
    if made_in:
        added["thread"] = made_in
    a = _write("add", added, project, port=port)["assets"][0]
    if ctx.obj.get("json"):
        out_json({"export": done, "asset": a})
    else:
        words = {
            "same": "unchanged",
            "version": "new version",
            "readded": "added again",
            "added": "added",
        }
        out(f"{a['id']}  v{a['v']}  {a['path']}  {words[a['result']]}")
    timing("export", started, done["path"], said)
    _done()


def _scene_usdz(
    ctx: typer.Context,
    project: Path,
    name: str,
    shot: str | None,
    variant: str | None,
    out_path: str | None,
    force: bool,
    thread: str | None,
    port: str | None,
    started: float,
    flat: bool = False,
) -> None:
    """A scene as one .usdz: its GLB models' .usdz first (made, and added as versions, when
    the newest isn't made from the model's newest version), then the package. With ``flat``,
    a plain .usd instead: the package flattened into one layer, its images beside it."""
    import os
    import tempfile

    from geumul.assets.store import AssetError, AssetStore
    from geumul.output import note as say
    from geumul.output import warn
    from geumul.scene import usd_export
    from geumul.scene.files import load_scene, problem_line, resolve_ref, resolve_scene
    from geumul.scene.validate import BUILT_IN_HDRIS

    ref = resolve_scene(project, name, Path.cwd())
    if ref is None:
        raise UsageError(f'no scene "{name}" in this project')
    loaded = load_scene(project, ref)
    # errors refuse, one line each; warnings (a field geumul ignores) don't, as for a render
    errors = [p for p in loaded.problems if p["level"] == "error"]
    if errors:
        raise UsageError("\n".join(problem_line(ref, p) for p in errors))
    raw = loaded.raw
    shots: dict[str, Any] = raw["shots"] if isinstance(raw.get("shots"), dict) else {}
    try:
        scene = usd_export.chosen(raw, variant)
    except ValueError as e:
        raise UsageError(str(e)) from None
    if shot is not None and shot not in shots:
        raise UsageError(f'{ref.file.name} has no shot "{shot}" (its shots: {", ".join(shots) or "none"})')  # fmt: skip

    ext = ".usd" if flat else ".usdz"
    dest = Path(out_path).absolute() if out_path else ref.file.with_name(f"{ref.name}{ext}")
    if dest.suffix.lower() != ext:
        raise UsageError(f"--format {ext[1:]} writes a {ext} file, not {dest.name}")
    if dest.exists() and not force:
        raise UsageError(f"{os.path.relpath(dest)} is there already. Pass --force to write over it, or --out to write elsewhere")  # fmt: skip

    # each GLB model's .usdz, beside it: made from the model's newest version
    Usd, UsdGeom = usd_export._pxr_module("Usd"), usd_export._pxr_module("UsdGeom")

    store = AssetStore(project)
    made_in = thread_arg(thread)
    #: .usdz files of models that aren't assets, for as long as the package takes to build
    loose = tempfile.TemporaryDirectory(prefix="geumul-export-models-")
    models: dict[str, usd_export.Model] = {}
    for obj, src in usd_export.glb_sources(scene).items():
        if src in models:
            continue
        file = resolve_ref(project, ref.file, src)
        if file is None or not file.is_file():
            warn(f"{obj}: its model {src} isn't there, so it's left out")
            continue
        rel = os.path.relpath(file, project).replace(os.sep, "/")
        try:
            a = store.resolve(rel)
        except AssetError:
            # a model nobody added (a 0.1.3 project's often): packed as it is, not made an asset
            into = Path(loose.name) / str(len(models))
            into.mkdir()
            usdz_file = usdz_of(file, into)
            say(f"{rel}: packed as it is, since it isn't an asset")
            stage = Usd.Stage.Open(str(usdz_file), Usd.Stage.LoadNone)
            models[src] = usd_export.Model(usdz_file, UsdGeom.GetStageMetersPerUnit(stage))
            continue
        usdz_file = file.with_suffix(".usdz")
        made_from = f"Exported from {file.name} v{a.head['v']}"
        try:
            have = store.resolve(os.path.relpath(usdz_file, project).replace(os.sep, "/"))
            fresh = usdz_file.is_file() and have.head.get("note") == made_from
        except AssetError:
            fresh = False
        if not fresh:
            done = _write("export", {"asset": a.id, "format": "usdz", "scale": 1, "up": "y", "force": True}, project, port=port)  # fmt: skip
            body: dict[str, Any] = {"files": [done["file"]], "note": made_from, "tags": []}
            if made_in:
                body["thread"] = made_in
            added = _write("add", body, project, port=port)["assets"][0]
            say(f"{rel}: made {added['path']} v{added['v']} in Blender")
        stage = Usd.Stage.Open(str(usdz_file), Usd.Stage.LoadNone)
        models[src] = usd_export.Model(usdz_file, UsdGeom.GetStageMetersPerUnit(stage))

    # the environment's image
    env: dict[str, Any] = scene["environment"] if isinstance(scene.get("environment"), dict) else {}
    hdri_name = env.get("hdri", "studio") if env else "studio"
    hdri: Path | None = None
    if hdri_name in BUILT_IN_HDRIS and hdri_name != "none":
        from geumul.setup.layout import web_dir

        # the studio's own is a room three.js draws, saved as an image for this (scripts/studio_hdri.py)
        hdri = web_dir() / "hdri" / ("studio.exr" if hdri_name == "studio" else f"{hdri_name}.hdr")
    elif isinstance(hdri_name, str) and hdri_name != "none":
        hdri = resolve_ref(project, ref.file, hdri_name)
    if hdri is not None and not hdri.is_file():
        warn(f"the environment's image {hdri_name} isn't there, so the package has none")
        hdri = None

    # a .usd: the package is built aside first, then flattened into the file
    packed = tempfile.TemporaryDirectory(prefix="geumul-export-usd-") if flat else None
    package = Path(packed.name) / f"{ref.name}.usdz" if packed else dest
    try:
        built = usd_export.build(
            raw,
            package,
            models=models,
            hdri=hdri,
            shot=shot,
            variant=variant,
            also_frame=usd_export.left_out_boxes(project, ref.file, scene),
        )
    except ValueError as e:
        raise UsageError(str(e)) from None
    finally:
        loose.cleanup()
    try:
        problems = usd_export.check(package)
        beside = usd_export.flatten_to_usd(package, dest) if flat else []
    finally:
        if packed:
            packed.cleanup()
    rel_out = os.path.relpath(dest)
    if ctx.obj.get("json"):
        out_json({"usd" if flat else "usdz": str(dest), **{k: v for k, v in built.__dict__.items() if k != "file"}, "file": str(dest), "problems": problems, **({"beside": [str(p) for p in beside]} if flat else {})})  # fmt: skip
    else:
        out(str(dest))
    for line in built.left_out:
        warn(f"not in it: {line}")
    for line in problems:
        warn(f"usdchecker: {line}")

    def n(count: int, word: str) -> str:
        return f"{count} {word}{'' if count == 1 else 's'}"

    said = [n(built.objects, "object"), n(len(built.models), "model")]
    if built.hdri:
        said.append(f"environment {built.hdri}")
    if built.shot:
        said.append(f"shot {built.shot}, {n(built.frames, 'frame')}")
    if built.variant:
        said.append(f"variant {built.variant}")
    if beside:
        # a .usd holds no images: they're in a folder next to it, which goes where it goes
        said.append(f"{n(len(beside), 'image')} in {os.path.relpath(beside[0].parent)}")
    timing("export", started, rel_out, " · ".join(said))
    _done()


def _names_a_scene(project: Path, given: str) -> bool:
    """Whether `export` was given a scene (its name or file) rather than a model."""
    from geumul.scene.files import is_scene_file, resolve_scene

    if given.lower().endswith((".glb", ".gltf")) and not is_scene_file(given):
        return False
    return resolve_scene(project, given, Path.cwd()) is not None


def _scene_glb(
    ctx: typer.Context,
    project: Path,
    name: str,
    variant: str | None,
    out_path: str | None,
    force: bool,
    port: str | None,
    started: float,
) -> None:
    """A scene as one GLB: the studio's own scene, exported in the render page by the geumul server."""
    import base64
    import os

    from geumul.exceptions import GeumulError
    from geumul.output import note, warn
    from geumul.scene.files import resolve_scene
    from geumul.server.client import call, choose_server, port_from

    ref = resolve_scene(project, name, Path.cwd())
    assert ref is not None
    dest = Path(out_path).absolute() if out_path else ref.file.with_name(f"{ref.name}.glb")
    if dest.suffix.lower() != ".glb":
        raise UsageError(f"--format glb writes a .glb file, not {dest.name}")
    if dest.exists() and not force:
        raise UsageError(f"{os.path.relpath(dest)} is there already. Pass --force to write over it, or --out to write elsewhere")  # fmt: skip
    server = choose_server(port_from(port))
    ask: dict[str, Any] = {"root": str(project), "target": name, "cwd": os.getcwd()}
    if variant:
        ask["variant"] = variant
    try:
        status, body = call(server.port, "/api/export-scene", ask)
    except OSError as e:
        if server.note:
            note(server.note)
        raise GeumulError(
            f"the geumul server on port {server.port} stopped answering: {e}"
        ) from None
    if status != 200:
        if server.note:
            note(server.note)
        if status == 404:
            raise GeumulError(
                f"the geumul server on port {server.port} is older than `geumul export --format glb`; stop it and run this again"
            )
        lines = body.get("errors") or [body.get("error") or f"the server answered {status}"]
        if status >= 500:
            raise GeumulError("\n".join(lines))
        raise UsageError("\n".join(lines))
    glb = base64.b64decode(body["glb"])
    dest.parent.mkdir(parents=True, exist_ok=True)
    part = dest.with_name(f".{dest.name}.{os.getpid()}.tmp")
    try:
        part.write_bytes(glb)
        part.replace(dest)
    except BaseException:
        part.unlink(missing_ok=True)
        raise
    left_out: list[str] = body.get("leftOut") or []
    if ctx.obj.get("json"):
        out_json({
            "glb": str(dest),
            "file": str(dest),
            "bytes": len(glb),
            "objects": body.get("objects"),
            "groups": body.get("groups"),
            "lights": body.get("lights"),
            "leftOut": left_out,
            "warnings": body.get("warnings") or [],
        })  # fmt: skip
    else:
        out(str(dest))
    for line in body.get("warnings") or []:
        warn(line)
    for line in left_out:
        warn(f"not in it: {line}")

    def n(count: int, word: str) -> str:
        return f"{count} {word}{'' if count == 1 else 's'}"

    said = [
        n(body.get("objects") or 0, "object"),
        n(body.get("groups") or 0, "group"),
        n(body.get("lights") or 0, "light"),
    ]
    timing("export", started, os.path.relpath(dest), " · ".join(said))
    _done()
