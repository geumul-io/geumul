# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""``geumul project``: the project list the studio shows (``~/.geumul/projects.json``).
Only an explicit step adds to it: ``geumul project add``, ``geumul app`` run in a
project, or the app's Add a folder… and Try an example (#156)."""

from __future__ import annotations

import os
import time
from pathlib import Path
from typing import Any

import typer

from geumul.cli_options import emits_json
from geumul.exceptions import UsageError
from geumul.home import FolderRefused, add_folder, forget_project, project_root, read_registry
from geumul.output import OK, out, out_json, timing

app = typer.Typer(help="List, add and remove the projects the studio shows.", no_args_is_help=True)


def _row(p: dict[str, Any]) -> dict[str, Any]:
    return {
        "slug": p["slug"],
        "name": p["name"],
        "path": p["path"],
        "gone": not Path(p["path"]).is_dir(),
    }


@app.command("ls")
@emits_json()
def project_ls(ctx: typer.Context) -> None:
    """List the projects. One whose folder is gone is marked; the studio doesn't show it."""
    started = time.perf_counter()
    rows = [_row(p) for p in read_registry()]
    if (ctx.obj or {}).get("json"):
        out_json({"projects": rows})
    else:
        for r in rows:
            out(f"{r['slug']}  {r['path']}{'  (gone)' if r['gone'] else ''}")
    gone = sum(r["gone"] for r in rows)
    timing(
        "project ls",
        started,
        f"{len(rows)} {'project' if len(rows) == 1 else 'projects'}",
        *([f"{gone} gone"] if gone else []),
    )
    raise typer.Exit(OK)


@app.command("add")
@emits_json()
def project_add(
    ctx: typer.Context,
    folder: str | None = typer.Argument(None, help="The folder; this one when left out."),
) -> None:
    """Add a project, as the app's Add a folder… does: the project the folder is in, or the folder itself."""
    started = time.perf_counter()
    path = os.path.abspath(os.path.expanduser(folder or os.getcwd()))
    root = project_root(path) if os.path.isdir(path) else None
    before = {p["path"] for p in read_registry()}
    try:
        entry = add_folder(path)
    except FolderRefused as e:
        raise UsageError(str(e)) from None
    added = (str(root) if root else entry["path"]) not in before
    if (ctx.obj or {}).get("json"):
        out_json({**_row(entry), "added": added})
    else:
        out(f"{entry['slug']}  {entry['path']}")
    timing("project add", started, entry["slug"], *([] if added else ["already on the list"]))
    raise typer.Exit(OK)


@app.command("rm")
@emits_json()
def project_rm(
    ctx: typer.Context,
    names: list[str] | None = typer.Argument(None, help="The projects' names, as ls lists them."),
    gone: bool = typer.Option(False, "--gone", help="Every project whose folder is gone."),
) -> None:
    """Take projects off the list. Their folders aren't touched."""
    started = time.perf_counter()
    names = list(names or [])
    if not names and not gone:
        raise UsageError("rm needs a project's name, or --gone: `geumul project rm scratch`")
    listed = {p["slug"]: p for p in read_registry()}
    unknown = [n for n in names if n not in listed]
    if unknown:
        raise UsageError(f'no project "{unknown[0]}" on the list; `geumul project ls` lists them')
    chosen = [
        *names,
        *(s for s, p in listed.items() if gone and not Path(p["path"]).is_dir() and s not in names),
    ]
    removed = [s for s in chosen if forget_project(s)]
    if (ctx.obj or {}).get("json"):
        out_json({"removed": removed})
    else:
        for s in removed:
            out(s)
    timing("project rm", started, f"{len(removed)} removed")
    raise typer.Exit(OK)
