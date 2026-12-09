# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""``geumul inspect <scene|model>``: the scene or model as text, on stdout.
Ported from src/cli/inspect-command.ts: the same report, ``--json`` data,
messages and exit codes (2 when the scene has errors, each its own line).

A model is a GLB or glTF, an STL or OBJ (read by scene/meshes.py), or an FBX or
USD, read from the GLB Blender makes of it (assets/display.py)."""

from __future__ import annotations

import os
import time
from pathlib import Path
from typing import NoReturn

import typer

from geumul.assets.derived import MODEL, ROBOT
from geumul.cli_options import emits_json, in_project
from geumul.exceptions import UsageError
from geumul.output import OK, USAGE, fail, failed, out, out_json, timing
from geumul.scene.files import is_scene_file, resolve_scene
from geumul.scene.gltf import GltfError
from geumul.scene.inspect import inspect_model, inspect_robot, inspect_scene
from geumul.scene.robot import RobotError


def _inspect_picture(ctx: typer.Context, target: str, started: float) -> NoReturn:
    """A rendered picture: the receipt it carries (#215), how it was made."""
    from geumul.render.receipt import read_file, receipt_text

    file = Path(target)
    if not file.is_file():
        raise UsageError(f"no such file {target}")
    receipt = read_file(file)
    if receipt is None:
        raise UsageError(
            f"{target} carries no receipt: Geumul didn't render it, or rendered it before pictures carried one"
        )
    out_json(receipt) if ctx.obj.get("json") else out(receipt_text(receipt))
    timing("inspect", started, file.name)
    raise typer.Exit(OK)


@in_project(folder=True)
@emits_json()
def inspect(
    ctx: typer.Context,
    args: list[str] | None = typer.Argument(
        None,
        help="A scene (its name or file), a model (.glb, .gltf, .stl, .obj, .fbx, .usd, .usdz), or a picture geumul render made (.png).",
    ),
    project: Path | None = None,
) -> None:
    """Describe a scene or model in text.

    Prints its sizes, triangles, materials, lights and warnings.
    """
    started = time.perf_counter()
    args = args or []
    if not args:
        raise UsageError(
            "inspect needs a scene (its name or file), a model (.glb, .stl, .obj, .fbx, .usdz…), a robot (.urdf) or a rendered picture (.png)"
        )
    if len(args) > 1:
        raise UsageError(f'inspect takes one scene or model, got "{args[1]}" as well')
    target = args[0]
    cwd = os.getcwd()
    if target.lower().endswith(".png"):
        _inspect_picture(ctx, target, started)
    if ROBOT.search(target):
        file = os.path.abspath(os.path.join(cwd, target))
        if not os.path.exists(file):
            raise UsageError(f"no such file {target}")
        try:
            # package:// meshes are looked for inside the project, or beside the file outside one
            report = inspect_robot(file, cwd, project or Path(os.path.dirname(file)))
        except RobotError as e:
            raise UsageError(f"couldn't read {target} as a robot: {e}") from None
    # a scene's own file (.scene.usda) is a scene, though USD is also a model's format
    elif MODEL.search(target) and not is_scene_file(target):
        file = os.path.abspath(os.path.join(cwd, target))
        if not os.path.exists(file):
            raise UsageError(f"no such file {target}")
        try:
            report = inspect_model(file, cwd, project or Path(cwd))
        except (GltfError, ValueError) as e:
            raise UsageError(str(e)) from None
    else:
        assert project is not None
        ref = resolve_scene(project, target, Path(cwd))
        if not ref:
            raise UsageError(f'no scene "{target}" in {project}')
        report = inspect_scene(project, ref)
    out_json(report.data) if ctx.obj.get("json") else out(report.text)
    timing("inspect", started, os.path.basename(target))
    if report.errors:
        fail(failed(report.errors[0], problems=list(report.errors)))
    raise typer.Exit(USAGE if report.errors else OK)
