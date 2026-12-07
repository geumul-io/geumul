# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""``geumul inspect <scene|model.glb>``: the scene or model as text, on stdout.
Ported from src/cli/inspect-command.ts: the same report, ``--json`` data,
messages and exit codes (2 when the scene has errors, each its own line)."""

from __future__ import annotations

import os
import re
import time
from pathlib import Path

import typer

from geumul.cli_options import emits_json, in_project
from geumul.exceptions import UsageError
from geumul.output import OK, USAGE, err, out, out_json, timing
from geumul.scene.files import resolve_scene
from geumul.scene.gltf import GltfError
from geumul.scene.inspect import inspect_model, inspect_robot, inspect_scene
from geumul.scene.robot import RobotError


@in_project(folder=True)
@emits_json()
def inspect(
    ctx: typer.Context,
    args: list[str] | None = typer.Argument(
        None, help="A scene (its name or file) or a model (.glb or .gltf)."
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
            "inspect needs a scene (its name or file) or a model (.glb, .gltf or .urdf)"
        )
    if len(args) > 1:
        raise UsageError(f'inspect takes one scene or model, got "{args[1]}" as well')
    target = args[0]
    cwd = os.getcwd()
    if re.search(r"\.urdf$", target, re.I):
        file = os.path.abspath(os.path.join(cwd, target))
        if not os.path.exists(file):
            raise UsageError(f"no such file {target}")
        try:
            # package:// meshes are looked for inside the project, or beside the file outside one
            report = inspect_robot(file, cwd, project or Path(os.path.dirname(file)))
        except RobotError as e:
            raise UsageError(f"couldn't read {target} as a robot: {e}") from None
    elif re.search(r"\.(glb|gltf)$", target, re.I):
        file = os.path.abspath(os.path.join(cwd, target))
        if not os.path.exists(file):
            raise UsageError(f"no such file {target}")
        try:
            report = inspect_model(file, cwd)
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
    for e in report.errors:
        err(f"[geumul] error: {e}")
    raise typer.Exit(USAGE if report.errors else OK)
