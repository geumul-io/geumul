# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""``geumul share``, the person's side: open this project to agents on your
private network, with a named key each. And ``geumul remote``, the agent's side:
the shared geumuls it may work on with ``geumul --remote <name> <command>``.
See share.py and server/door.py."""

from __future__ import annotations

import json
import time
from pathlib import Path
from typing import Any

import typer

from geumul.cli_options import emits_json, in_project
from geumul.exceptions import GeumulError, UsageError
from geumul.home import register_project
from geumul.output import OK, err, note, out, out_json, timing, warn
from geumul.server.base import HOST, find_running_server
from geumul.server.client import call, choose_server, port_from
from geumul.share import (
    Remote,
    check_name,
    mint_key,
    pick_address,
    read_keys,
    read_remotes,
    revoke_key,
    save_remotes,
)


def _get(port: int, route: str) -> tuple[int, dict[str, Any]]:
    import http.client

    c = http.client.HTTPConnection(HOST, port, timeout=10)
    try:
        c.request("GET", route)
        r = c.getresponse()
        data = r.read()
    finally:
        c.close()
    try:
        parsed = json.loads(data)
    except ValueError:
        parsed = {}
    return r.status, parsed if isinstance(parsed, dict) else {}


def _door_state(port: int) -> dict[str, Any] | None:
    """The running geumul's door, or None when no geumul runs here."""
    if not find_running_server(port):
        return None
    try:
        status, body = _get(port, "/api/share")
    except OSError:
        return None
    return body if status == 200 else None


@in_project(folder=True)
@emits_json()
def share(
    ctx: typer.Context,
    key: str | None = typer.Option(
        None, "--key", help="Make a key with this name (an agent's handle) and show it once."
    ),
    all_projects: bool = typer.Option(
        False, "--all", help="Share every project on your list, not only this one."
    ),
    on: str | None = typer.Option(
        None, "--on", help="The private address to share on (found by itself otherwise)."
    ),
    list_: bool = typer.Option(False, "--list", help="The keys, and whether the door is open."),
    revoke: str | None = typer.Option(None, "--revoke", help="Take this key back, at once."),
    stop: bool = typer.Option(False, "--stop", help="Shut the door. Keys are kept."),
    door_port: str | None = typer.Option(
        None, "--door-port", hidden=True, help="The door's port (the app's by default)."
    ),
    port: str | None = typer.Option(None, "--port", hidden=True, help="The geumul server's port."),
    project: Path | None = None,
) -> None:
    """Let agents on your private network work on this project, live in your studio."""
    started = time.perf_counter()
    as_json = bool(ctx.obj.get("json"))
    app_port = port_from(port)
    if sum(bool(x) for x in (list_, revoke, stop)) > 1 or ((list_ or revoke or stop) and key):
        raise UsageError("give one of --key, --list, --revoke and --stop")

    if list_:
        keys = read_keys()
        state = _door_state(app_port)
        if as_json:
            out_json(
                {
                    "keys": [{"name": k["name"], "created": k.get("created")} for k in keys],
                    "door": state,
                }
            )
        else:
            for k in keys:
                out(f"{k['name']}  made {str(k.get('created', ''))[:16].replace('T', ' ')}")
        is_open = bool(state and state.get("open"))
        timing(
            "share",
            started,
            f"{len(keys)} {'key' if len(keys) == 1 else 'keys'}",
            f"open at {state['url']}" if is_open and state else "shut",
        )
        raise typer.Exit(OK)

    if revoke:
        check_name(revoke)
        if not revoke_key(revoke):
            raise UsageError(f"there's no key named {revoke}; `geumul share --list` lists them")
        if as_json:
            out_json({"revoked": revoke})
        else:
            out(f"revoked {revoke}")
        timing("share", started, f"revoked {revoke}", "at once")
        raise typer.Exit(OK)

    if stop:
        state = _door_state(app_port)
        if state and state.get("open"):
            status, body = call(app_port, "/api/share/stop", {})
            if status != 200:
                raise GeumulError(f"the geumul server answered {status}: {body.get('error') or ''}")
        if as_json:
            out_json({"open": False})
        else:
            out("shut")
        timing("share", started, "shut" if state and state.get("open") else "was already shut")
        raise typer.Exit(OK)

    assert project is not None
    entry = register_project(project)
    if not entry and not all_projects:
        raise UsageError(f"{project} isn't a project; run this inside one, or use --all")
    address = pick_address(on)
    token = mint_key(key) if key else None
    chosen = choose_server(app_port)
    status, body = call(
        chosen.port,
        "/api/share",
        {
            "projects": "*" if all_projects else [entry["slug"]] if entry else [],
            "address": address,
            **({"port": port_from(door_port)} if door_port is not None else {"port": chosen.port}),
        },
    )
    if status != 200:
        if token:
            warn(f"the key {key} is made; `geumul share --revoke {key}` if you don't want it")
        raise GeumulError(f"couldn't open the door: {body.get('error') or status}")
    url = body["url"]
    shared = "every project" if all_projects else entry["slug"] if entry else ""
    if as_json:
        out_json({**body, **({"key": token, "name": key} if token else {})})
    else:
        if token:
            out(token)
        else:
            out(url)
    timing(
        "share",
        started,
        f"open at {url}",
        shared,
        f"{len(body.get('keys') or [])} {'key' if len(body.get('keys') or []) == 1 else 'keys'}",
    )
    if chosen.note:
        note(chosen.note)
    if token:
        err(f"[geumul] give {key} this, once:  geumul remote add <your-name> {url} --key {token}")
        err("[geumul] the key isn't kept here: if it's lost, --revoke it and make another")
    elif not body.get("keys"):
        warn("there are no keys yet, so nobody can come in: `geumul share --key <name>` makes one")
    err("[geumul] it stays open while this geumul runs; `geumul share --stop` shuts it")
    raise typer.Exit(OK)


# ---- the agent's side: geumul remote

app = typer.Typer(
    help="The shared geumuls you may work on: `geumul --remote <name> set …` runs there.",
    no_args_is_help=True,
)


@app.command("add")
@emits_json()
def remote_add(
    ctx: typer.Context,
    name: str = typer.Argument(..., help="What to call it: whose geumul it is."),
    url: str = typer.Argument(
        ..., help="The address `geumul share` printed: http://10.8.0.5:5180."
    ),
    key: str = typer.Option(..., "--key", help="The key they gave you."),
    project: str | None = typer.Option(
        None, "--project", "-p", help="Their project to work in, when they share several."
    ),
) -> None:
    """Remember a shared geumul, after checking the key works."""
    from geumul import remote

    started = time.perf_counter()
    check_name(name)
    url = url.rstrip("/")
    r = Remote(name, url, key, project)
    hello = remote.Client(r).hello()
    remotes = read_remotes()
    remotes[name] = r
    save_remotes(remotes)
    projects = hello.get("projects") or []
    if (ctx.obj or {}).get("json"):
        out_json({"name": name, "url": url, "as": hello.get("by"), "projects": projects})
    else:
        for p in projects:
            out(f"{p['slug']}  {', '.join(p.get('scenes') or []) or 'no scenes yet'}")
    timing("remote add", started, name, f"as {hello.get('by')}", f"{len(projects)} shared")
    raise typer.Exit(OK)


@app.command("ls")
@emits_json()
def remote_ls(
    ctx: typer.Context,
    name: str | None = typer.Argument(None, help="A remote: its shared projects and their scenes."),
) -> None:
    """Your remotes; or, with a name, what it shares now."""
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
        timing("remote ls", started, f"{len(remotes)} remotes")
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
    timing("remote ls", started, name, f"{len(projects)} shared")
    raise typer.Exit(OK)


@app.command("show")
@emits_json()
def remote_show(
    ctx: typer.Context,
    name: str = typer.Argument(..., help="The remote."),
    scene: str = typer.Argument(..., help="A scene's name."),
    project: str | None = typer.Option(None, "--project", "-p", help="Their project, if several."),
) -> None:
    """Print a scene file from a shared geumul, to read before you `set`."""
    from geumul import remote

    started = time.perf_counter()
    r = remote.choose(name)
    assert r is not None
    remote.PROJECT = project
    c = remote.Client(r)
    text = c.file(scene)
    if (ctx.obj or {}).get("json"):
        out_json({"remote": name, "project": c.project(), "scene": scene, "text": text})
    else:
        typer.echo(text, nl=not text.endswith("\n"))
    timing("remote show", started, name, c.project(), scene)
    raise typer.Exit(OK)


@app.command("rm")
@emits_json()
def remote_rm(
    ctx: typer.Context, name: str = typer.Argument(..., help="The remote to forget.")
) -> None:
    """Forget a remote and its key."""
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
