# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""Talking to the geumul server from the CLI, as src/cli/server-client.ts does.
The server is the one writer of a project's scenes and assets, and holds the
warm renderer, so commands that write or render go through it: the one running
on the port if it runs this code, else one started in the background (it goes
away after 15 quiet minutes). A server someone started with `geumul app` that
runs other code is never stopped; a private background server on a free port is
used instead, and the command says so.
"""

from __future__ import annotations

import http.client
import json
import os
import socket
import subprocess
import sys
import time
from collections.abc import Callable
from dataclasses import dataclass
from typing import Any

from geumul.exceptions import UsageError
from geumul.home import AGENT_HEADER, agent_name, geumul_home
from geumul.output import warn
from geumul.server.base import DEFAULT_PORT, HOST, find_running_server, source_stamp
from geumul.setup.layout import web_dir


def parse_port(value: str) -> int:
    if not value.isdigit() or not value.isascii() or int(value) > 65535:
        raise UsageError(f'--port must be a number from 0 to 65535, not "{value}"')
    return int(value)


def port_from(flag: str | None = None) -> int:
    """--port, GEUMUL_PORT, or 5180."""
    if flag is not None:
        return parse_port(flag)
    env = os.environ.get("GEUMUL_PORT")
    return parse_port(env) if env else DEFAULT_PORT


def write_locally() -> bool:
    """Whether writes skip the server and happen here, under the project's lock:
    GEUMUL_WRITER=local says so, and so does a web app that isn't built (no
    server can start without it)."""
    return os.environ.get("GEUMUL_WRITER") == "local" or not (web_dir() / "index.html").is_file()


def call(port: int, route: str, body: Any) -> tuple[int, Any]:
    """A JSON POST to the server, as the CLI (no Origin), signed with the agent's
    name if it has one: (status, parsed body)."""
    headers = {"Content-Type": "application/json"}
    if name := agent_name():
        headers[AGENT_HEADER] = name
    c = http.client.HTTPConnection(HOST, port, timeout=15 * 60)
    try:
        c.request("POST", route, json.dumps(body).encode("utf-8"), headers)
        r = c.getresponse()
        data = r.read()
    finally:
        c.close()
    try:
        parsed = json.loads(data)
    except ValueError:
        parsed = {}
    return r.status, parsed if isinstance(parsed, dict) else {}


def call_lines(
    port: int, route: str, body: Any, heard: Callable[[dict[str, Any]], None]
) -> tuple[int, Any]:
    """As call, for a route that streams (``progress: true``): each line as it comes to
    ``heard``, until the one with the answer, ``{"status", "body"}``. A route that
    answers at once, as one that refuses does, is read as call reads it."""
    headers = {"Content-Type": "application/json"}
    if name := agent_name():
        headers[AGENT_HEADER] = name
    c = http.client.HTTPConnection(HOST, port, timeout=15 * 60)
    try:
        c.request("POST", route, json.dumps(body).encode("utf-8"), headers)
        r = c.getresponse()
        if "ndjson" not in (r.getheader("Content-Type") or ""):
            data = r.read()
            try:
                parsed = json.loads(data)
            except ValueError:
                parsed = {}
            return r.status, parsed if isinstance(parsed, dict) else {}
        while raw := r.readline():
            try:
                line = json.loads(raw)
            except ValueError:
                continue
            if not isinstance(line, dict):
                continue
            if "status" in line and "body" in line:
                answer = line["body"]
                return int(line["status"]), answer if isinstance(answer, dict) else {}
            heard(line)
    finally:
        c.close()
    return 500, {"error": "the geumul server stopped before it answered"}


def get(port: int, route: str) -> tuple[int, Any]:
    """A JSON GET from the server, as the CLI (no Origin): (status, parsed body)."""
    headers = {}
    if name := agent_name():
        headers[AGENT_HEADER] = name
    c = http.client.HTTPConnection(HOST, port, timeout=60)
    try:
        c.request("GET", route, headers=headers)
        r = c.getresponse()
        data = r.read()
    finally:
        c.close()
    try:
        parsed = json.loads(data)
    except ValueError:
        parsed = {}
    return r.status, parsed if isinstance(parsed, dict) else {}


@dataclass
class Chosen:
    port: int
    started: bool
    note: str | None = None


def _note_file():  # noqa: ANN202
    return geumul_home() / "render-server.json"


def choose_server(port: int, studio: bool = False) -> Chosen:
    """Which geumul server to use: the one on ``port`` if it runs this code; a
    background one there if none runs (or ours runs out of date, and is
    replaced); else a private background server on a free port, which the
    command notes. Only ``studio`` (render --camera studio) needs the server
    the person has open. Raises UsageError when no server can be had."""
    stamp = source_stamp()
    running = find_running_server(port)
    if running and running["stamp"] == stamp:
        return Chosen(port, False)
    if running and studio:
        if running["stamp"] is None:
            raise UsageError(
                f"--camera studio renders from the studio open on port {port}, and that server is older than "
                "`geumul render`, so it can't; restart `geumul app` there, or render without --camera studio"
            )
        warn(
            f"the Geumul server on port {port} runs other code than this Geumul; rendering the studio's camera with it anyway"
        )
        return Chosen(port, False)
    if running and running["background"]:
        stop_background(port)
        if _start(port):
            return Chosen(port, True)
    elif not running and _start(port):
        return Chosen(port, True)
    if studio:
        raise UsageError(
            f"--camera studio needs the studio's Geumul server on port {port}, and none is running there; "
            "open the scene in `geumul app`"
        )
    # Not ours to replace, or the port is taken: a private server.
    why = (
        f"the Geumul server on port {port} runs other code (another worktree or an older build)"
        if running
        else f"port {port} is taken"
    )
    noted = _read_note()
    if noted:
        there = find_running_server(noted)
        if there and there["background"] and there["stamp"] == stamp:
            return Chosen(noted, False, f"{why}; used a private server on port {noted}")
        if there and there["background"]:
            stop_background(noted)
    for _ in range(3):
        free = _free_port()
        if _start(free):
            _note_file().parent.mkdir(parents=True, exist_ok=True)
            _note_file().write_text(json.dumps({"port": free}) + "\n", encoding="utf-8")
            return Chosen(free, True, f"{why}; started a private server on port {free}")
    raise UsageError(f"couldn't start a Geumul server; run `geumul app --port {port}` to see why")


def _read_note() -> int | None:
    try:
        port = json.loads(_note_file().read_text(encoding="utf-8")).get("port")
    except (OSError, ValueError, AttributeError):
        return None
    return port if isinstance(port, int) and not isinstance(port, bool) and port > 0 else None


def stop_background(port: int) -> None:
    """Asks a background server to stop (only those stop on request) and waits for it to go."""
    try:
        call(port, "/api/stop", {})
    except OSError:
        pass
    gone = time.monotonic() + 5
    while find_running_server(port, 0.3) and time.monotonic() < gone:
        time.sleep(0.1)


def geumul_command() -> list[str]:
    """How to run this geumul again: the frozen binary itself, or this Python with the package."""
    if getattr(sys, "frozen", False):
        return [sys.executable]
    return [sys.executable, "-m", "geumul"]


def _start(port: int) -> bool:
    """Starts a background server on ``port``; False if it can't listen there."""
    kwargs: dict[str, Any] = {}
    if os.name == "nt":
        kwargs["creationflags"] = subprocess.CREATE_NEW_PROCESS_GROUP | subprocess.DETACHED_PROCESS  # type: ignore[attr-defined]
    else:
        kwargs["start_new_session"] = True
    child = subprocess.Popen(  # noqa: S603 - our own binary
        [*geumul_command(), "app", "--background", "--port", str(port)],
        stdin=subprocess.DEVNULL,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        **kwargs,
    )
    until = time.monotonic() + 15
    while time.monotonic() < until:
        time.sleep(0.1)
        there = find_running_server(port, 0.3)
        if there and there["background"]:
            return True
        if child.poll() is not None:
            return False
    return False


def _free_port() -> int:
    with socket.socket() as s:
        s.bind((HOST, 0))
        return s.getsockname()[1]
