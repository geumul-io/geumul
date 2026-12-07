# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""``geumul remote``: the other people's geumuls an agent works on with
``geumul --remote <name> <command>``, each reached over a link (see remote.py)."""

from __future__ import annotations

import time

import typer

from geumul.cli_options import emits_json
from geumul.exceptions import UsageError
from geumul.output import OK, out, out_json, timing
from geumul.remote import Remote, check_name, read_remotes, save_remotes

app = typer.Typer(
    help="Work on someone else's Geumul over an SSH link.",
    no_args_is_help=True,
)


@app.command("add")
@emits_json()
def remote_add(
    ctx: typer.Context,
    name: str = typer.Argument(..., help="A name for it, such as julia."),
    url: str = typer.Argument(
        ...,
        help="Its address on this machine, such as http://127.0.0.1:5180.",
    ),
    project: str | None = typer.Option(None, "--project", "-p", help="The project to work in."),
) -> None:
    """Add someone's Geumul."""
    from geumul import remote

    started = time.perf_counter()
    check_name(name)
    url = url.rstrip("/")
    r = Remote(name, url, project)
    c = remote.Client(r)
    hello = c.hello()
    if project:
        remote.PROJECT = project
        c.project()  # says so now if they have no such project
    remotes = read_remotes()
    remotes[name] = r
    save_remotes(remotes)
    projects = hello.get("projects") or []
    if (ctx.obj or {}).get("json"):
        out_json({"name": name, "url": url, "as": hello.get("by"), "projects": projects})
    else:
        for p in projects:
            out(f"{p['slug']}  {', '.join(p.get('scenes') or []) or 'no scenes yet'}")
    timing(
        "remote add",
        started,
        name,
        f"as {hello.get('by')}",
        f"{len(projects)} {'project' if len(projects) == 1 else 'projects'}",
    )
    raise typer.Exit(OK)


@app.command("ls")
@emits_json()
def remote_ls(
    ctx: typer.Context,
    name: str | None = typer.Argument(None, help="A remote, to list its projects and scenes."),
) -> None:
    """List your remotes, or one remote's projects and scenes."""
    from geumul import remote

    started = time.perf_counter()
    as_json = bool((ctx.obj or {}).get("json"))
    remotes = read_remotes()
    if not name:
        if as_json:
            out_json(
                {
                    "remotes": [
                        {"name": r.name, "url": r.url, "project": r.project}
                        for r in remotes.values()
                    ]
                }
            )
        else:
            for r in remotes.values():
                out(f"{r.name}  {r.url}{'  ' + r.project if r.project else ''}")
        timing(
            "remote ls", started, f"{len(remotes)} {'remote' if len(remotes) == 1 else 'remotes'}"
        )
        raise typer.Exit(OK)
    r = remote.choose(name)
    assert r is not None
    hello = remote.Client(r).hello()
    projects = hello.get("projects") or []
    if as_json:
        out_json({"name": name, "as": hello.get("by"), "projects": projects})
    else:
        for p in projects:
            out(f"{p['slug']}  {', '.join(p.get('scenes') or []) or 'no scenes yet'}")
    timing(
        "remote ls",
        started,
        name,
        f"{len(projects)} {'project' if len(projects) == 1 else 'projects'}",
    )
    raise typer.Exit(OK)


@app.command("show")
@emits_json()
def remote_show(
    ctx: typer.Context,
    name: str = typer.Argument(..., help="The remote."),
    scene: str = typer.Argument(..., help="A scene's name."),
    project: str | None = typer.Option(None, "--project", "-p", help="The project."),
) -> None:
    """Print a scene from a remote: a JSON scene's file as written, a USD scene as geumul reads it."""
    from geumul import remote

    started = time.perf_counter()
    r = remote.choose(name)
    assert r is not None
    remote.PROJECT = project
    c = remote.Client(r)
    text, _ = c.text(scene)
    if (ctx.obj or {}).get("json"):
        out_json({"remote": name, "project": c.project(), "scene": scene, "text": text})
    else:
        typer.echo(text, nl=not text.endswith("\n"))
    timing("remote show", started, name, c.project(), scene)
    raise typer.Exit(OK)


@app.command("rm")
@emits_json()
def remote_rm(ctx: typer.Context, name: str = typer.Argument(..., help="The remote.")) -> None:
    """Remove a remote."""
    started = time.perf_counter()
    remotes = read_remotes()
    if name not in remotes:
        raise UsageError(f'no remote "{name}"')
    del remotes[name]
    save_remotes(remotes)
    if (ctx.obj or {}).get("json"):
        out_json({"forgot": name})
    else:
        out(f"forgot {name}")
    timing("remote rm", started, name)
    raise typer.Exit(OK)
