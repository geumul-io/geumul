# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""`geumul app`: starts the geumul server and runs until stopped (Ctrl-C), or
prints its URL if one is already running on the port. --port 0 picks any free
port; --json prints { url, port, reused, ms } as the first line."""

from __future__ import annotations

import asyncio
import errno
import os
import signal
import time
from collections.abc import Callable
from typing import Annotated

import typer

from geumul import __version__
from geumul.cli_options import emits_json
from geumul.exceptions import UsageError
from geumul.output import OK, out, out_json, print_answer, timing, warn
from geumul.server.base import HOST, find_running_server, source_stamp
from geumul.server.client import port_from, stop_background

#: A background server (started by `geumul render`) goes away after this long with nothing to do.
IDLE_MS = 15 * 60 * 1000


@emits_json()
def app(
    ctx: typer.Context,
    args: Annotated[list[str] | None, typer.Argument(hidden=True)] = None,
    port: Annotated[
        str | None, typer.Option("--port", help="The port; 0 picks any free one.")
    ] = None,
    background: Annotated[bool, typer.Option("--background", hidden=True)] = False,
) -> None:
    """Start the geumul app.

    Runs until stopped.
    """
    t0 = time.perf_counter()
    json_out = bool((ctx.obj or {}).get("json"))
    if args:
        raise UsageError(f'app takes no arguments, got "{args[0]}"')
    p = port_from(port)
    if not background:
        _add_here()

    def report(url: str, reused: bool) -> None:
        ms = (time.perf_counter() - t0) * 1000
        if json_out:
            out_json(
                {
                    "url": url,
                    "port": int(url.rsplit(":", 1)[1].rstrip("/")),
                    "reused": reused,
                    "ms": round(ms),
                }
            )
        else:
            out(url)
        timing("app", t0, *(["already running"] if reused else []), url)
        print_answer()  # now, not when it stops: it runs on

    # One server per user: if geumul is already up on this port, use it.
    if p != 0:
        running = find_running_server(p)
        if running and running["background"] and running["stamp"] != source_stamp():
            # one a command started, running other code (an older Geumul, before an update):
            # this one takes its place, as a command that writes would
            stop_background(p)
            running = find_running_server(p)
        if running:
            if running["version"] and running["version"] != __version__:
                warn(
                    f"the running server is geumul {running['version']}, this is {__version__}; stop it to start this one"
                )
            report(f"http://{HOST}:{p}/", True)
            raise typer.Exit(OK)
    raise typer.Exit(asyncio.run(_serve(p, background, report)))


def _add_here() -> None:
    """`geumul app` run in a project adds it to the project list: that's opening it in the
    studio. No other command does (#156), nor the background server a render starts, so a
    scratch folder an agent renders in isn't a project until someone adds it. Never fails."""
    from pathlib import Path

    from geumul.home import project_root, register_project

    try:
        root = project_root(os.getcwd())
        # The desktop app starts it in the home folder, which isn't a project even under git.
        if root is not None and root != Path.home() and root.parent != root:
            register_project(root)
    except Exception as e:  # noqa: BLE001
        warn(f"couldn't add this project to the project list: {e}")


async def _serve(port: int, background: bool, report: Callable[[str, bool], None]) -> int:
    stopped = asyncio.Event()
    code = {"value": 0}
    loop = asyncio.get_running_loop()
    from geumul.server.app import NotBuiltError, start_app_server

    try:
        server = await start_app_server(
            port=port,
            on_idle=stopped.set if background else None,
            idle_s=float(os.environ.get("GEUMUL_IDLE_MS", IDLE_MS)) / 1000 if background else None,
        )
    except NotBuiltError as e:
        raise UsageError(str(e)) from None
    except OSError as e:
        if e.errno == errno.EADDRINUSE:
            if find_running_server(port, any_home=True):
                # Another machine's geumul, brought here by a link (someone's ssh -R): never ours to open.
                raise UsageError(
                    f"port {port} has another machine's geumul on it (a link, such as someone's ssh -R), "
                    "not yours; pass --port <n> for your own, or `geumul --remote <name>` to work on theirs"
                ) from None
            raise UsageError(
                f"port {port} is in use by something other than geumul; pass --port <n>, or --port 0 for any free port"
            ) from None
        raise
    # Ctrl-C or a kill: close the browser and the server, then go.
    for sig in (signal.SIGINT, signal.SIGTERM, getattr(signal, "SIGHUP", None)):
        if sig is None:
            continue

        def on_signal(s: signal.Signals = sig) -> None:
            code["value"] = 130 if s == signal.SIGINT else 0
            stopped.set()

        try:
            loop.add_signal_handler(sig, on_signal)
        except (NotImplementedError, RuntimeError):  # Windows: Ctrl-C arrives as KeyboardInterrupt
            pass
    report(server.url, False)
    try:
        await stopped.wait()
    finally:
        try:
            await asyncio.wait_for(server.close(), 3)
        except (TimeoutError, Exception):  # noqa: BLE001 - going anyway
            pass
    return code["value"]
