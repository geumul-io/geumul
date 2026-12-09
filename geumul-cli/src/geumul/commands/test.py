# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""``geumul test <scene>``: a scene's checks (issue #215, Phase 3), so an agent can fix and run it
again until it passes. Always on: ``sizes`` (each thing against the usual size of things like
it), ``floating`` and ``overlapping`` (on the studio's own shapes, in the render page). The
geumul server runs them (POST /api/test) and saves the result while nothing changes
(scene/checks.py)."""

from __future__ import annotations

import os
import time
from pathlib import Path
from typing import Any

import typer

from geumul.cli_options import emits_json, in_project
from geumul.commands.assets import PORT_OPTION
from geumul.exceptions import GeumulError, UsageError
from geumul.output import CHECK, OK, note, out, out_json, timing, warn

#: How many of a failing check's finds the text lists; --json has every one.
SHOWN = 12

_FROM = {"id": "by its id", "model": "by its model's file name", "meta": "by its meta.category"}

#: A failing check's line in the text, counting what it found; each find follows on its own line.
_COUNTED = {
    "sizes": ("thing isn't its usual size", "things aren't their usual size"),
    "floating": ("thing floats", "things float"),
    "overlapping": ("pair overlaps", "pairs overlap"),
    "faces": ("thing faces too far off", "things face too far off"),
}


def _mark(ok: bool | None) -> str:
    return "✓" if ok is True else "✗" if ok is False else "–"


def _lines(result: dict[str, Any]) -> list[str]:
    width = max((len(c["name"]) for c in result["checks"]), default=0) + 2
    lines: list[str] = []
    for c in result["checks"]:
        found = c.get("found") or []
        says = c["says"]
        if c["ok"] is False and found and c["kind"] in _COUNTED:
            one, many = _COUNTED[c["kind"]]
            says = f"{len(found)} {one if len(found) == 1 else many}"
        lines.append(f"{_mark(c['ok'])} {c['name'].ljust(width)}{says}")
        # one find, not counted: its line said it
        if c["ok"] is not False or (len(found) == 1 and c["kind"] not in _COUNTED):
            continue
        for f in found[:SHOWN]:
            how = f" · a {f['category']} {_FROM[f['from']]}" if f.get("from") in _FROM else ""
            lines.append(f"    {f['says']}{how}")
        if len(found) > SHOWN:
            lines.append(f"    and {len(found) - SHOWN} more (--json lists every one)")
    return lines


@in_project(folder=True)
@emits_json()
def test(
    ctx: typer.Context,
    scene: str = typer.Argument(..., help="The scene: its name or file."),
    check: str | None = typer.Option(
        None,
        "--check",
        help="Show only this check, by its name: sizes, floating, overlapping, or one the scene declares.",
    ),
    fresh: bool = typer.Option(
        False,
        "--fresh",
        help="Run every check again, not reading the result saved for an unchanged scene.",
    ),
    port: str | None = PORT_OPTION,
    project: Path | None = None,
) -> None:
    """Check a scene: each thing its real size, nothing floating, nothing overlapping.

    Prints one line per check, ✓ or ✗, then what each failing one found.

    Exits 1 when a check fails.
    """
    started = time.perf_counter()
    from geumul.scene.files import resolve_scene
    from geumul.server.client import call, choose_server, port_from

    assert project is not None
    ref = resolve_scene(project, scene, Path.cwd())
    if ref is None:
        raise UsageError(f'no scene "{scene}" in this project')
    server = choose_server(port_from(port))
    ask: dict[str, Any] = {"root": str(project), "target": scene, "cwd": os.getcwd()}
    if check is not None:
        ask["check"] = check
    if fresh:
        ask["fresh"] = True
    try:
        status, body = call(server.port, "/api/test", ask)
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
                f"the geumul server on port {server.port} is older than `geumul test`; stop it and run this again"
            )
        lines = body.get("errors") or [body.get("error") or f"the server answered {status}"]
        if status >= 500:
            raise GeumulError("\n".join(lines))
        raise UsageError("\n".join(lines))
    if check is not None and body["total"] == 0:
        raise UsageError(
            f'no check "{check}" in {ref.rel}; its checks: {", ".join(body.get("names") or [])}'
        )
    passed = body["failed"] == 0 and body["skipped"] == 0
    if ctx.obj.get("json"):
        out_json({k: v for k, v in body.items() if k not in ("browser", "key", "names")})
    else:
        out("\n".join(_lines(body)))
    for line in body.get("warnings") or []:
        warn(line)
    for name in body.get("shapeless") or []:
        warn(
            f"{name}: no shape to check (its model didn't load), so floating and overlapping leave it out"
        )
    said = [ref.rel, f"{body['passed']} of {body['total']} passed"]
    if body.get("cached"):
        said.append("unchanged since the last test")
    timing("test", started, *said)
    raise typer.Exit(OK if passed else CHECK)
