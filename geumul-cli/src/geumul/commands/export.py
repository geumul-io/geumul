# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""``geumul export <asset> --format glb|usdz|stl``: one version of a model as another file,
made in Blender (geumul/toolkit/export.py), with its scale and up axis said outright.

It goes through the geumul server's POST /api/projects/:slug/assets/export when one can be
had, the route the model page's Export… uses, else runs here. --add then adds the file, as
`geumul add` does: a new asset, or the next version of the one at that path.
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
from geumul.toolkit.export import FORMATS, UP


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
    asset: str = typer.Argument(..., help="The asset: its id, link or path. A .glb."),
    fmt: str = typer.Option(..., "--format", "-f", help="glb, usdz or stl."),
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
    fmt = fmt.lower().lstrip(".")
    if fmt not in FORMATS:
        raise UsageError(f"--format is glb, usdz or stl, not {fmt}")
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
