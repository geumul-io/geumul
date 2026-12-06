# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""`geumul app`: starts the geumul server and runs until stopped (Ctrl-C), or
prints its URL if one is already running on the port. --port 0 picks any free
port; --json prints { url, port, reused, ms } as the first line."""

from __future__ import annotations

import asyncio
import errno
import os
import re
import signal
import time
from typing import Annotated

import typer

from geumul import __version__
from geumul.cli_options import emits_json
from geumul.exceptions import UsageError
from geumul.output import OK, out, out_json, timing, warn
from geumul.server.app import DEFAULT_PORT, HOST, NotBuiltError, find_running_server, start_app_server

#: A background server (started by `geumul render`) goes away after this long with nothing to do.
IDLE_MS = 15 * 60 * 1000


def parse_port(value: str) -> int:
    if not re.fullmatch(r"\d+", value) or int(value) > 65535:
        raise UsageError(f'--port must be a number from 0 to 65535, not "{value}"')
    return int(value)


def port_from(flag: str | None) -> int:
    """--port, GEUMUL_PORT, or 5180."""
    if flag is not None:
        return parse_port(flag)
    env = os.environ.get("GEUMUL_PORT")
    return parse_port(env) if env else DEFAULT_PORT


@emits_json()
def app(
    ctx: typer.Context,
    args: Annotated[list[str] | None, typer.Argument(hidden=True)] = None,
    port: Annotated[str | None, typer.Option("--port", help="The port; 0 picks any free one.")] = None,
    background: Annotated[bool, typer.Option("--background", hidden=True)] = False,
) -> None:
    """Start the geumul server (the studio, its API and live socket) and run until stopped."""
    t0 = time.perf_counter()
    json_out = bool((ctx.obj or {}).get("json"))
    if args:
        raise UsageError(f'app takes no arguments, got "{args[0]}"')
    p = port_from(port)

    def report(url: str, reused: bool) -> None:
        ms = (time.perf_counter() - t0) * 1000
        if json_out:
            out_json({"url": url, "port": int(url.rsplit(":", 1)[1].rstrip("/")), "reused": reused, "ms": round(ms)})
        else:
            out(url)
        timing("app", t0, *(["already running"] if reused else []), url)

    # One server per user: if geumul is already up on this port, use it.
    if p != 0:
        running = find_running_server(p)
        if running:
            if running["version"] and running["version"] != __version__:
                warn(f"the running server is geumul {running['version']}, this is {__version__}; stop it to start this one")
            report(f"http://{HOST}:{p}/", True)
            raise typer.Exit(OK)
    raise typer.Exit(asyncio.run(_serve(p, background, report)))


async def _serve(port: int, background: bool, report: object) -> int:
    stopped = asyncio.Event()
    code = {"value": 0}
    loop = asyncio.get_running_loop()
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
    report(server.url, False)  # type: ignore[operator]
    try:
        await stopped.wait()
    finally:
        try:
            await asyncio.wait_for(server.close(), 3)
        except (TimeoutError, Exception):  # noqa: BLE001 - going anyway
            pass
    return code["value"]
