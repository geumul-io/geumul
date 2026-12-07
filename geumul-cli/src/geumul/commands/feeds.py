# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""`geumul feed` and `geumul runs` (#111): drive a scene from a running
process, and list or remove its recorded runs. The frames and files are
scene/feeds.py's; the server's side is server/feeds.py."""

from __future__ import annotations

import json
import os
import queue
import sys
import threading
import time
from pathlib import Path
from typing import Any

import typer

from geumul import remote
from geumul.cli_options import emits_json, in_project
from geumul.commands.scenes import _scene_arg
from geumul.exceptions import GeumulError, UsageError
from geumul.home import read_registry
from geumul.output import OK, note, out, out_json, timing
from geumul.scene.feeds import list_runs, remove_runs
from geumul.scene.files import scene_name_of
from geumul.server.base import encode_uri_component, find_running_server
from geumul.server.client import call, choose_server, port_from

#: How often a batch goes to the server while frames come in.
BATCH_S = 0.05
#: The most frames in one batch.
BATCH_FRAMES = 2000


class _Feed:
    """Where the batches go: this machine's server, or a remote's."""

    def __init__(self, project: Path | None, scene: str, port_flag: str | None) -> None:
        self.note: str | None = None
        if remote.ACTIVE:
            self.client: remote.Client | None = remote.client()
            self.path = f"{self.client.scene(scene)}/feed"
            self.where = remote.ACTIVE.name
            return
        assert project is not None
        self.client = None
        here = os.path.realpath(project)
        slug = next(
            (p["slug"] for p in read_registry() if os.path.realpath(p["path"]) == here), None
        )
        if slug is None:
            raise GeumulError(f"{project} isn't on the project list; run `geumul app` here once")
        port = port_from(port_flag)
        # The server the studio is open on, whatever code it runs; else a background one.
        if find_running_server(port) is None:
            chosen = choose_server(port)
            port, self.note = chosen.port, chosen.note
        self.port = port
        self.path = (
            f"/api/projects/{encode_uri_component(slug)}/scenes/{encode_uri_component(scene)}/feed"
        )
        self.where = f"port {port}"

    def post(self, body: dict[str, Any]) -> tuple[int, dict[str, Any]]:
        if self.client:
            return self.client.json("POST", self.path, body)
        try:
            return call(self.port, self.path, body)
        except OSError as e:
            raise GeumulError(f"the geumul server on {self.where} stopped answering: {e}") from None


def _lines(stream: Any, q: queue.Queue[tuple[int, str] | None]) -> None:
    for n, line in enumerate(stream, 1):
        q.put((n, line))
    q.put(None)


@in_project(folder=True)
@emits_json()
def feed(
    ctx: typer.Context,
    scene: str | None = typer.Argument(None, help="The scene: its name, or its file."),
    stdin: bool = typer.Option(False, "--stdin", help="Read frames from stdin, one JSON a line."),
    port: str | None = typer.Option(None, "--port", hidden=True, help="The geumul server's port."),
    project: Path | None = None,
) -> None:
    """Move a scene's objects from a running process.

    Each line is a frame: {"t": 12.5, "objects": {"robot": {"at": [1.2, 0, 0.4], "rot": [0, 90, 0]}}}.
    t is seconds. at is in the scene's units. rot is degrees XYZ, or a quaternion [x, y, z, w].
    Both are in the scene's own frame (Y-up), with no conversion.
    The studio shows the objects move; the scene file doesn't change.
    The run is recorded for `geumul render --at` and the studio's timeline.
    Prints the run's id.
    """
    started = time.perf_counter()
    if not scene:
        raise UsageError("feed needs a scene: its name, or a path to its .scene.json file")
    if not stdin:
        raise UsageError(
            f"feed reads frames from stdin: `<your program> | geumul feed {scene} --stdin`"
        )
    if remote.ACTIVE:
        name = scene_name_of(scene)
    else:
        assert project is not None
        name = _scene_arg(project, scene, "feed").name
    to = _Feed(project, name, port)

    lines: queue.Queue[tuple[int, str] | None] = queue.Queue()
    threading.Thread(target=_lines, args=(sys.stdin, lines), daemon=True).start()
    run: str | None = None
    pending: list[tuple[int, Any]] = []
    got: dict[str, Any] = {"frames": 0, "t": None}

    def send(end: bool = False) -> None:
        nonlocal run, pending
        if not pending and (run is None or not end):
            return
        batch, pending = pending, []
        status, body = to.post(
            {
                **({"run": run} if run else {}),
                "frames": [f for _, f in batch],
                **({"end": True} if end else {}),
            }
        )
        run = body.get("run") or run
        if status == 422 and "index" in body:
            raise UsageError(f"line {batch[body['index']][0]}: {body.get('error')}")
        if status != 200:
            if status == 404 and "error" not in body:
                raise GeumulError(
                    f"the geumul server on {to.where} is older than `geumul feed`; restart it"
                )
            raise GeumulError(body.get("error") or f"the server answered {status}")
        got.update(frames=body.get("frames", 0), t=body.get("t"))

    last_sent = time.monotonic()
    try:
        while True:
            wait = max(0.0, last_sent + BATCH_S - time.monotonic())
            try:
                item = lines.get(timeout=wait) if pending else lines.get()
            except queue.Empty:
                item = ...
            if item is None:
                send(end=True)
                break
            if item is not ...:
                n, line = item
                if line.strip():
                    try:
                        pending.append((n, json.loads(line)))
                    except ValueError:
                        send(end=True)
                        raise UsageError(f"line {n} isn't JSON: {line.strip()[:80]}") from None
            if pending and (
                len(pending) >= BATCH_FRAMES or time.monotonic() - last_sent >= BATCH_S
            ):
                send()
                last_sent = time.monotonic()
    except KeyboardInterrupt:
        send(end=True)

    if run is None:
        raise UsageError("feed got no frames on stdin")
    t = got.get("t")
    if ctx.obj.get("json"):
        out_json({"run": run, "scene": name, "frames": got["frames"], "t": t})
    else:
        out(run)
    span = f"{t[0]:g} to {t[1]:g} s" if t else "no frames"
    timing("feed", started, f"{got['frames']} frames", span, name)
    if to.note:
        note(to.note)
    raise typer.Exit(OK)


def _run_line(r: dict[str, Any]) -> str:
    t = r.get("t")
    parts = [
        r["run"],
        f"{r.get('frames', 0)} {'frame' if r.get('frames') == 1 else 'frames'}",
        f"{t[0]:g} to {t[1]:g} s" if t else "",
        r.get("by") or "",
        "recording" if r.get("recording") else "",
    ]
    return "  ".join(p for p in parts if p)


@in_project(folder=True)
@emits_json()
def runs(
    ctx: typer.Context,
    scene: str | None = typer.Argument(None, help="The scene: its name, or its file."),
    rm: list[str] | None = typer.Option(None, "--rm", help="Remove this run; repeatable."),
    all_runs: bool = typer.Option(False, "--all", help="Remove every run of the scene."),
    project: Path | None = None,
) -> None:
    """List a scene's recorded runs, newest first, or remove them.

    Each line is a run's id, its frames, its first and last t, and who fed it.
    Runs are only removed with --rm or --all.
    """
    started = time.perf_counter()
    if not scene:
        raise UsageError("runs needs a scene: its name, or a path to its .scene.json file")
    if rm and all_runs:
        raise UsageError("--rm removes the runs it names and --all every run; give one of them")
    removing = list(rm or []) or ("all" if all_runs else None)
    if remote.ACTIVE:
        c = remote.client()
        name = scene_name_of(scene)
        if removing:
            status, body = c.json("POST", f"{c.scene(name)}/runs/rm", {"runs": removing})
        else:
            status, body = c.json("GET", f"{c.scene(name)}/runs")
        if status != 200:
            raise c.fail(status, body)
        listed, removed = body.get("runs") or [], body.get("removed")
    else:
        assert project is not None
        name = _scene_arg(project, scene, "runs").name
        if removing:
            ids = [r["run"] for r in list_runs(project, name)] if removing == "all" else removing
            listed, removed = [], remove_runs(project, name, ids)
        else:
            listed, removed = list_runs(project, name), None
    if removed is not None:
        if ctx.obj.get("json"):
            out_json({"removed": removed})
        else:
            for r in removed:
                out(r)
        timing("runs", started, f"removed {len(removed)}", name)
        raise typer.Exit(OK)
    if ctx.obj.get("json"):
        out_json({"runs": listed})
    else:
        for r in listed:
            out(_run_line(r))
        if not listed:
            note(
                f"No runs of {name} yet; record one with `<your program> | geumul feed {name} --stdin`"
            )
    timing("runs", started, f"{len(listed)} {'run' if len(listed) == 1 else 'runs'}", name)
    raise typer.Exit(OK)
