# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""``geumul measure <scene> a [b]``: how big things are, how far apart and which way, in the
scene's units (#215, Phase 3), so an agent needn't judge it from a picture. The geumul
server measures them on the studio's own shapes (POST /api/measure)."""

from __future__ import annotations

import os
import time
from pathlib import Path
from typing import Any

import typer

from geumul.cli_options import emits_json, in_project
from geumul.commands.assets import PORT_OPTION
from geumul.exceptions import GeumulError, UsageError
from geumul.output import OK, note, out_json, timing, warn


@in_project(folder=True)
@emits_json()
def measure(
    ctx: typer.Context,  # noqa: ARG001
    scene: str = typer.Argument(..., help="The scene: its name or file."),
    a: str = typer.Argument(..., help="What to measure: an id, ids with *, a group or a category."),
    b: str | None = typer.Argument(None, help="What to measure it against, picked the same way."),
    port: str | None = PORT_OPTION,
    project: Path | None = None,
) -> None:
    """Measure things in a scene: their sizes, and how far apart and which way.
    The result lists each thing in `things`: its size, bottom, top and center. With a second
    thing, `between` gives the closest pair: center to center, apart at the closest (on the
    real shapes, so a chair under a table touches it), and where the second is from the
    first: ahead, to the right and up, as the first faces. Lengths are in the scene's units.
    """
    started = time.perf_counter()
    from geumul.scene.files import resolve_scene
    from geumul.server.client import call, choose_server, port_from

    assert project is not None
    ref = resolve_scene(project, scene, Path.cwd())
    if ref is None:
        raise UsageError(f'no scene "{scene}" in this project')
    server = choose_server(port_from(port))
    ask: dict[str, Any] = {"root": str(project), "target": scene, "cwd": os.getcwd(), "a": a}
    if b is not None:
        ask["b"] = b
    try:
        status, body = call(server.port, "/api/measure", ask)
    except OSError as e:
        if server.note:
            note(server.note)
        raise GeumulError(
            f"the geumul server on port {server.port} stopped answering: {e}"
        ) from None
    if server.note:
        note(server.note)
    if status != 200:
        if status == 404:
            raise GeumulError(
                f"the geumul server on port {server.port} is older than `geumul measure`; stop it and run this again"
            )
        lines = body.get("errors") or [body.get("error") or f"the server answered {status}"]
        if status >= 500:
            raise GeumulError("\n".join(lines))
        raise UsageError("\n".join(lines))
    out_json({k: v for k, v in body.items() if k not in ("browser", "warnings")})
    for line in body.get("warnings") or []:
        warn(line)
    for name in body.get("shapeless") or []:
        warn(f"{name}: no shape to measure (its model didn't load)")
    timing("measure", started)
    raise typer.Exit(OK)
