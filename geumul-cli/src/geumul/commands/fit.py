# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""``geumul fit <scene> <object>… --height 90cm``: give things in a scene a size.

It sets each object's ``scale`` so its own size (its box turned with it, as
scene/measure.py measures it) is the one asked for, keeping its proportions unless
``--stretch`` is given. The change is one version of the scene, as ``set`` makes.
"""

from __future__ import annotations

import fnmatch
import os
import re
import time
from pathlib import Path
from typing import Any

import typer

from geumul import remote
from geumul.cli_options import emits_json, in_project
from geumul.commands.assets import THREAD_OPTION, _store, _write, thread_arg
from geumul.commands.scenes import ScenesProblems, _scene_arg, write_edits
from geumul.commands.toolkit import _refuse_unrecorded, _tracked
from geumul.exceptions import UsageError
from geumul.output import OK, out, out_json, timing
from geumul.output import note as note_
from geumul.scene.edit import Edit
from geumul.scene.files import load_scene, problem_line
from geumul.scene.fit import SIDES, new_scale, parse_size, side_length, tidy
from geumul.scene.gltf import GltfError, read_gltf
from geumul.scene.gltf_scale import scale_model
from geumul.scene.inspect import length, size_of
from geumul.scene.measure import own_size
from geumul.scene.versions import said_of

#: What `fit` scales in its own file; other model formats are converted first.
MODEL_FILE = re.compile(r"\.(glb|gltf|stl|obj|fbx|ply|dae|usd|usda|usdc|usdz|abc)$", re.I)
SCALED_IN_FILE = (".glb", ".gltf")


def _fit_model(
    ctx: typer.Context,
    project: Path,
    given: str,
    want: dict[int, float],
    stretch: bool,
    dry_run: bool,
    force: bool,
    note: str | None,
    made_in: dict[str, str] | None,
    port: str | None,
    started: float,
) -> None:
    """A model's own file, scaled so the model has the size wanted."""
    file = Path(given) if Path(given).is_absolute() else Path.cwd() / given
    rel = os.path.relpath(file, project).replace(os.sep, "/")
    if not given.lower().endswith(SCALED_IN_FILE):
        raise UsageError(
            f"fit scales .glb and .gltf files; run `geumul toolkit convert {given}` first"
        )
    if not file.is_file():
        raise UsageError(f"no file {given}")
    if rel.startswith("../"):
        raise UsageError(f"{given} is outside the project, {project}")
    try:
        before = size_of(read_gltf(file))
    except (GltfError, OSError, ValueError) as e:
        raise UsageError(f"{given}: can't measure it: {e}") from None
    factor = new_scale(before, [1.0, 1.0, 1.0], want, stretch)
    if isinstance(factor, str):
        raise UsageError(f"{given}: {factor}")
    after = [b * f for b, f in zip(before, factor, strict=True)]
    same = all(abs(f - 1) < 1e-6 for f in factor)  # what's left of fitting it before
    shown = tidy(factor, None)
    line = f"{rel}: {_dims(before, 'm')} → {_dims(after, 'm')} m" + (
        " (already)" if same else f" (scale {shown})"
    )
    fitted = {"path": rel, "before": before, "after": after, "scale": shown, "changed": not same}
    if dry_run or same:
        if ctx.obj.get("json"):
            out_json({"path": str(file), "fitted": [fitted], "dryRun": dry_run})
        else:
            out(line)
        timing("fit", started, ("would change " if dry_run else "nothing to change: ") + line)
        raise typer.Exit(OK)
    store = _store(project)
    asset = _tracked(store, Path(rel))
    if asset is not None:
        _refuse_unrecorded(store, asset, force)
    try:
        scale_model(file, factor)
    except (GltfError, OSError, ValueError) as e:
        raise UsageError(f"{given}: {e}") from None
    version = None
    if asset is not None:
        body: dict[str, Any] = {"files": [str(file)], "note": note or f"fit: {line}", "tags": []}
        if made_in:
            body["thread"] = made_in
        version = _write("add", body, project, port=port)["assets"][0]
    if ctx.obj.get("json"):
        out_json({"path": str(file), "fitted": [fitted], "asset": version})
    else:
        out(str(file))
    timing("fit", started, line)
    if version is not None:
        note_(f"{rel} is v{version['v']} now")
    raise typer.Exit(OK)


def _dims(size: list[float], unit: str) -> str:
    return " × ".join(length(m, unit) for m in size)


@in_project(folder=True)
@emits_json()
def fit(
    ctx: typer.Context,
    args: list[str] | None = typer.Argument(
        None, help="The scene, then its objects: ids, or patterns such as 'chair-*'."
    ),
    height: str | None = typer.Option(None, "--height", help="Its height, such as 90cm."),
    width: str | None = typer.Option(None, "--width", help="Its width (along X)."),
    depth: str | None = typer.Option(None, "--depth", help="Its depth (along Z, front to back)."),
    size: str | None = typer.Option(
        None, "--size", help="Width x height x depth, such as 50x90x50cm: it fits inside."
    ),
    stretch: bool = typer.Option(
        False, "--stretch", help="Set each given side on its own, changing its proportions."
    ),
    dry_run: bool = typer.Option(False, "--dry-run", help="Say what would change; change nothing."),
    force: bool = typer.Option(
        False,
        "--force",
        help="A model file: write over it even if it changed since its newest version.",
    ),
    note: str | None = typer.Option(None, "--note", help="A note for the version this makes."),
    thread: str | None = THREAD_OPTION,
    port: str | None = typer.Option(None, "--port", hidden=True, help="The Geumul server's port."),
    project: Path | None = None,
) -> None:
    """Give objects in a scene, or a model file, a size, keeping their proportions.

    In a scene: measures each object's own size (turning it doesn't change it) and sets
    its scale; a bare number is in the scene's units; one version, as `set` makes. A
    .glb or .gltf: scales the model in its file, so every scene using it changes; a
    bare number is in meters; a new version when the file is an asset.
    """
    started = time.perf_counter()
    made_in = thread_arg(thread)
    args = args or []
    if remote.ACTIVE:
        raise UsageError(
            "fit measures the scene's model files, so it runs where they are: on that machine"
        )
    is_model = bool(args) and MODEL_FILE.search(args[0]) is not None
    if not is_model and len(args) < 2:
        raise UsageError(
            "fit needs a scene and its objects (`geumul fit hall chair-B07 --height 90cm`),"
            " or a model file (`geumul fit models/chair.glb --height 90cm`)"
        )
    if size is not None and any(v is not None for v in (height, width, depth)):
        raise UsageError("give --size, or --height, --width and --depth, not both")
    if size is None and all(v is None for v in (height, width, depth)):
        raise UsageError(
            "fit needs a size: --height, --width, --depth or --size, such as --height 90cm"
        )
    assert project is not None

    def wanted(units: str) -> dict[int, float]:
        want: dict[int, float] = {}
        if size is not None:
            parsed = parse_size(size, units)
            if isinstance(parsed, str):
                raise UsageError(f"--size {parsed}")
            want = dict(enumerate(parsed))
        for axis, given in enumerate((width, height, depth)):
            if given is not None:
                v = side_length(given, units)
                if isinstance(v, str):
                    raise UsageError(f"--{SIDES[axis]} {v}")
                want[axis] = v
        return want

    if is_model:
        if len(args) > 1:
            raise UsageError(f"a model file is fitted as a whole; {args[1]} isn't needed")
        _fit_model(
            ctx,
            project,
            args[0],
            wanted("m"),
            stretch,
            dry_run,
            force,
            note,
            made_in,
            port,
            started,
        )
    name, patterns = args[0], args[1:]
    ref = _scene_arg(project, name, "fit")
    loaded = load_scene(project, ref)
    if not loaded.scene:
        raise ScenesProblems(
            [problem_line(ref, p) for p in loaded.problems if p["level"] == "error"]
        )
    scene = loaded.scene
    units = scene["units"]

    want = wanted(units)

    names: list[str] = []
    for pattern in patterns:
        hit = [n for n in scene["objects"] if fnmatch.fnmatchcase(n, pattern)]
        if not hit:
            raise UsageError(
                f'no object in {ref.rel} is "{pattern}"; it has {len(scene["objects"])} objects'
                " (`geumul inspect` lists them)"
            )
        names += [n for n in hit if n not in names]

    fitted: list[dict[str, Any]] = []
    lines: list[str] = []
    edits: list[Edit] = []
    for n in names:
        obj = scene["objects"][n]
        before = own_size(project, loaded.files, obj, units)
        if before is None:
            what = obj.get("source") or "it"
            raise UsageError(f"objects.{n}: can't measure it: {what} didn't read")
        scale = new_scale(before, obj["scale"], want, stretch)
        if isinstance(scale, str):
            raise UsageError(f"objects.{n}: {scale}")
        written = ((loaded.raw or {}).get("objects") or {}).get(n, {}).get("scale")
        value = tidy(scale, written)
        as_list = value if isinstance(value, list) else [value] * 3
        after = [
            b / abs(s) * abs(v) if s else 0
            for b, s, v in zip(before, obj["scale"], as_list, strict=True)
        ]
        same = all(abs(a - b) < 1e-9 for a, b in zip(as_list, obj["scale"], strict=True))
        lines.append(
            f"{n}: {_dims(before, units)} → {_dims(after, units)} {units}"
            + (" (already)" if same else f" (scale {value})")
        )
        fitted.append(
            {"name": n, "before": before, "after": after, "scale": value, "changed": not same}
        )
        if not same:
            edits.append(Edit(["objects", n, "scale"], value))

    said = lines[0] if len(lines) == 1 else f"{len(edits)} of {len(lines)} objects"
    if dry_run or not edits:
        if ctx.obj.get("json"):
            out_json({"path": str(ref.file), "fitted": fitted, "dryRun": dry_run})
        else:
            for line in lines:
                out(line)
        timing(
            "fit", started, ("would change " if dry_run else "nothing to change: ") + said, ref.rel
        )
        raise typer.Exit(OK)
    write_edits(
        ctx, project, name, edits, port, made_in, started, "fit",
        said=said, version=said_of({"note": note}),
        report=(lines if len(lines) > 1 else [], {"fitted": fitted}),
    )  # fmt: skip
