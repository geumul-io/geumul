# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""`geumul lighting <model>`: how a model on its own is lit, in the viewer,
its pictures and `geumul render`; and changing it (assets/lighting.py)."""

from __future__ import annotations

import json
import os
import time
from pathlib import Path
from typing import Any

import typer

from geumul import remote
from geumul.assets.derived import ROBOT, is_model
from geumul.assets.lighting import DEFAULT, fingerprint, lighting_path, read_lighting, set_values
from geumul.cli_options import emits_json, in_project
from geumul.commands.assets import PORT_OPTION, _asset_arg, _done, _store, _write
from geumul.exceptions import UsageError
from geumul.output import out, out_json, timing, warn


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
    started = time.perf_counter()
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

    shown = _shown(aid, path, own)
    if ctx.obj.get("json"):
        out_json(shown)
    else:
        for line in _lines(project, shown):
            out(line)
        timing("lighting", started)
    _done()


def _shown(aid: str, path: str, own: dict[str, Any] | None) -> dict[str, Any]:
    setup = own if own is not None else DEFAULT
    return {
        "asset": aid,
        "path": path,
        "own": own is not None,
        "lighting": setup,
        "fingerprint": fingerprint(own) if own is not None else None,
    }


def _value(v: Any) -> str:
    return json.dumps(v) if not isinstance(v, str) else v


def _lines(project: Path, shown: dict[str, Any]) -> list[str]:
    file = os.path.relpath(lighting_path(project, shown["asset"]), project).replace(os.sep, "/")
    head = (
        f"{shown['path']} is lit by its own lighting ({file})"
        if shown["own"]
        else f"{shown['path']} is lit by the default"
    )
    setup = shown["lighting"]
    lights = setup.get("lights") or {}
    width = max([len(n) for n in lights] + [len("environment")])
    rows = [head]
    for name, light in lights.items():
        rest = "  ".join(f"{k} {_value(v)}" for k, v in light.items() if k != "type")
        rows.append(f"  {name.ljust(width)}  {light.get('type', '?')}  {rest}".rstrip())
    if not lights:
        rows.append(f"  {'lights'.ljust(width)}  none")
    for block in ("environment", "look"):
        if block in setup:
            rows.append(
                f"  {block.ljust(width)}  "
                + "  ".join(f"{k} {_value(v)}" for k, v in setup[block].items())
            )
    return rows
