# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""``geumul find <name>``: which project a scene or asset is in, and where its file is,
across the project list (#163). Run inside a project that isn't on the list, it looks
there too, and says so."""

from __future__ import annotations

import os
import time
from pathlib import Path
from typing import Any

import typer

from geumul.cli_options import emits_json
from geumul.exceptions import UsageError
from geumul.home import project_root, read_registry
from geumul.output import OK, note, out, out_json, timing


def _matches(root: Path, slug: str, listed: bool, q: str) -> list[dict[str, Any]]:
    from geumul.assets.log import AssetLog, log_path
    from geumul.scene.files import find_scenes

    found: list[dict[str, Any]] = []
    for s in find_scenes(root):
        if q in s.name.casefold():
            found.append(
                {
                    "project": slug,
                    "listed": listed,
                    "kind": "scene",
                    "name": s.name,
                    "path": s.rel,
                    "file": str(s.file),
                }
            )
    if log_path(root).exists():
        log = AssetLog(root)
        log.refresh()
        for a in log.in_use():
            name = a.path.rsplit("/", 1)[-1]
            if q in name.casefold():
                found.append(
                    {
                        "project": slug,
                        "listed": listed,
                        "kind": "asset",
                        "name": name,
                        "path": a.path,
                        "file": str(root / a.path),
                    }
                )
    return found


@emits_json()
def find(
    ctx: typer.Context,
    args: list[str] | None = typer.Argument(None, help="Part of a scene's or asset's name."),
) -> None:
    """Find a scene or asset by name in every project: its project and its file."""
    started = time.perf_counter()
    args = args or []
    if len(args) != 1 or not args[0].strip():
        raise UsageError("find takes one name: `geumul find kitchen`")
    q = args[0].strip().casefold()
    projects = [p for p in read_registry() if Path(p["path"]).is_dir()]
    here = project_root(os.getcwd())
    unlisted = here is not None and all(Path(p["path"]) != here for p in projects)
    matches: list[dict[str, Any]] = []
    for p in projects:
        matches += _matches(Path(p["path"]), p["slug"], True, q)
    if unlisted and here is not None:
        from geumul.home import named_project

        named = named_project(here)
        matches += _matches(here, named["slug"] if named else here.name, False, q)
    if (ctx.obj or {}).get("json"):
        out_json({"matches": matches})
    else:
        for m in matches:
            mark = "" if m["listed"] else "  (this folder, not on the list)"
            out(f"{m['project']}  {m['kind']}  {m['path']}  {m['file']}{mark}")
    if not matches:
        note(f'nothing found named like "{args[0].strip()}"')
    timing("find", started, f"{len(matches)} found")
    raise typer.Exit(OK)
