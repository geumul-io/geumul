# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""`geumul lighting <model>`: how a model on its own is lit, in the viewer,
its pictures and `geumul render`; and changing it (assets/lighting.py)."""

from __future__ import annotations

import os
from pathlib import Path
from typing import Any

import typer

from geumul import remote
from geumul.assets.derived import ROBOT, is_model
from geumul.assets.lighting import DEFAULT, fingerprint, lighting_path, read_lighting, set_values
from geumul.cli_options import emits_json, in_project
from geumul.commands.assets import PORT_OPTION, _asset_arg, _done, _store, _write
from geumul.exceptions import UsageError
from geumul.output import out_json, warn


@in_project(folder=True)
@emits_json()
def lighting(
    ctx: typer.Context,
    args: list[str] | None = typer.Argument(None, help="The model: its path or id."),
    set_: list[str] | None = typer.Option(
        None,
        "--set",
        help="Change one value, such as key.intensity=2, environment.rotate=90 or look.exposure=0.5 "
        "(again for more). A first word other than environment or look is a light's name; "
        "null takes a value off, and rim=null takes the light away.",
    ),
    reset: bool = typer.Option(False, "--reset", help="Go back to the default lighting."),
    port: str | None = PORT_OPTION,
    project: Path | None = None,
) -> None:
    """Show or change how a model on its own is lit: in the viewer, its thumbnail and `geumul render`."""
    args = args or []
    if len(args) != 1:
        raise UsageError(
            "lighting needs one model, such as `geumul lighting models/chair.glb`"
            if not args
            else f'lighting takes one model, got "{args[1]}" as well'
        )
    if reset and set_:
        raise UsageError("--reset and --set don't go together; reset first, then set")
    assert project is not None
    if remote.ACTIVE:
        c = remote.client()
        row = c.asset_row(args[0])
        aid, path, own, bad = row["id"], row["path"], row.get("lighting"), row.get("lightingError")
    else:
        a = _store(project).resolve(_asset_arg(args[0], "lighting"))
        if a.removed:
            raise UsageError(f"{a.path} ({a.id}) was removed")
        aid, path = a.id, a.path
        own, bad = read_lighting(project, aid)
    if not (is_model(path) or ROBOT.search(path)):
        raise UsageError(f"{path} isn't a model or a robot; lighting is for those")
    if bad:
        warn(f"{bad}; it's lit by the default until that's fixed")

    if reset or set_:
        setup = None if reset else set_values(own if own is not None else DEFAULT, set_ or [])
        body = {"asset": aid, "lighting": setup}
        got = (
            remote.client().lighting(aid, setup)
            if remote.ACTIVE
            else _write("lighting", body, project, port=port)
        )
        own = got["lighting"]

    out_json(_shown(project, aid, path, own))
    _done()


def _shown(project: Path, aid: str, path: str, own: dict[str, Any] | None) -> dict[str, Any]:
    setup = own if own is not None else DEFAULT
    file = os.path.relpath(lighting_path(project, aid), project).replace(os.sep, "/")
    return {
        "asset": aid,
        "path": path,
        "own": own is not None,
        "file": file if own is not None else None,
        "lighting": setup,
        "fingerprint": fingerprint(own) if own is not None else None,
    }
