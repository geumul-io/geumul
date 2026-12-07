# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""The server's side of feeds (#111; the frames and run files are scene/feeds.py).

  POST /api/projects/:slug/scenes/:scene/feed          { run?, frames, end? } -> { run, frames, t }
  GET  /api/projects/:slug/scenes/:scene/runs          { runs }: newest first
  GET  /api/projects/:slug/scenes/:scene/runs/:run     the run's frames, as JSONL
  POST /api/projects/:slug/scenes/:scene/runs/rm       { runs: [ids] | "all" } -> { removed }

Feeding and removing are the CLI's only (app.py checks): a page, or another
site, can't move a scene or delete a run. A batch with no ``run`` starts one;
the reply names it, and the next batch gives it. A run ends with ``end``, a
frame that can't be used, or 30 s with nothing sent.

Pages watching the scene get ``{type: "pose", project, scene, run, t, objects}``
over the live socket: every object's newest place in the run so far, at most
30 times a second. ``{type: "run-end", project, scene, run}`` says it stopped,
and the studio puts each object back where its file has it.
"""

from __future__ import annotations

import asyncio
import json
import re
import time
from dataclasses import dataclass, field
from typing import Any

from geumul.exceptions import UsageError
from geumul.scene.feeds import (
    FeedError,
    FeedRobot,
    RunFile,
    check_frame,
    list_runs,
    read_run,
    remove_runs,
)
from geumul.scene.files import resolve_scene
from geumul.scene.robot import RobotFile, is_robot, robots_in
from geumul.server.base import URIError, decode_uri_component
from geumul.server.http import BadRequest, Reply, is_json, json_reply, read_body, send
from geumul.server.hub import SceneHub, SceneNotFound

ROUTE = re.compile(r"^/api/projects/([^/]+)/scenes/([^/]+)/(feed|runs)(?:/([^/]+))?$")
#: A run with nothing sent for this long ends.
IDLE_S = 30.0
#: The most pose messages a second to a page.
POSE_HZ = 30
#: The most one batch may be.
MAX_BATCH = 4 * 1024 * 1024


@dataclass
class SceneShape:
    """What a frame is checked against: the scene's objects, its robots and its units."""

    names: set[str]
    robots: dict[str, FeedRobot]
    units: str


@dataclass(eq=False)
class OpenRun:
    file: RunFile
    slug: str
    scene: str
    shape: SceneShape
    last_t: float | None = None
    #: Every object's newest place in the run, sent as the pose.
    places: dict[str, dict[str, Any]] = field(default_factory=dict)
    idle: asyncio.TimerHandle | None = None
    summary_at: float = 0.0


class Feeds:
    def __init__(self, hub: SceneHub) -> None:
        self.hub = hub
        self.open: dict[str, OpenRun] = {}
        #: Per scene: when its last pose went, and the pose waiting to go.
        self._sent: dict[str, float] = {}
        self._waiting: dict[str, asyncio.TimerHandle] = {}

    async def route(self, req: Any, m: re.Match[str], root_of: Any, cli: bool) -> Reply | None:
        """The answer for a feed or runs route, or None for another path. ``root_of(slug)`` is the
        project's folder or None; ``cli`` is whether the CLI asks (the only one that writes)."""
        try:
            slug, scene = decode_uri_component(m.group(1)), decode_uri_component(m.group(2))
            run = decode_uri_component(m.group(4)) if m.group(4) else None
        except URIError:
            return send(400)
        kind, get = m.group(3), req.method in ("GET", "HEAD")
        root = root_of(slug)
        if root is None:
            return json_reply(404, {"error": f'no project "{slug}"'})
        # By name only, as the other scene routes: a path isn't a scene's name.
        if "/" in scene or "\\" in scene or scene.startswith("."):
            return json_reply(404, {"error": f'no scene "{scene}" in {slug}'})
        try:
            if kind == "runs" and get and run is None:
                return json_reply(200, {"runs": self._listed(root, slug, scene)})
            if kind == "runs" and get and run is not None:
                frames = read_run(root, scene, run)
                text = "".join(json.dumps(f, separators=(",", ":")) + "\n" for f in frames)
                return Reply(
                    200,
                    {
                        "Content-Type": "application/x-ndjson; charset=utf-8",
                        "Cache-Control": "no-store",
                    },
                    text.encode(),
                )
            if req.method != "POST" or (kind == "runs" and run != "rm") or (kind == "feed" and run):
                return None
            if not cli:
                return json_reply(403, {"error": "feeds come from the Geumul CLI only"})
            if not is_json(req):
                return json_reply(415, {"error": "send JSON"})
            body = _json(await read_body(req, MAX_BATCH))
            if kind == "runs":
                return self._remove(root, slug, scene, body)
            return self._feed(root, slug, scene, body, req)
        except BadRequest as e:
            return json_reply(400, {"error": str(e)})
        except SceneNotFound as e:
            return json_reply(404, {"error": str(e)})
        except UsageError as e:
            return json_reply(404, {"error": str(e)})

    def _listed(self, root: Any, slug: str, scene: str) -> list[dict[str, Any]]:
        runs = list_runs(root, scene)
        for r in runs:
            o = self.open.get(r["run"])
            if o and o.slug == slug and o.scene == scene:
                r.update(o.file.summary(), recording=True)
        return runs

    def _remove(self, root: Any, slug: str, scene: str, body: dict[str, Any]) -> Reply:
        asked = body.get("runs")
        recording = {k for k, o in self.open.items() if o.slug == slug and o.scene == scene}
        if asked == "all":
            ids = [r["run"] for r in list_runs(root, scene) if r["run"] not in recording]
        elif isinstance(asked, list) and asked and all(isinstance(r, str) for r in asked):
            ids = list(dict.fromkeys(asked))
            busy = [r for r in ids if r in recording]
            if busy:
                return json_reply(409, {"error": f"run {busy[0]} is still being recorded"})
        else:
            return json_reply(400, {"error": 'send { runs: [ids] } or { runs: "all" }'})
        return json_reply(200, {"removed": remove_runs(root, scene, ids)})

    def _feed(self, root: Any, slug: str, scene: str, body: dict[str, Any], req: Any) -> Reply:
        from geumul.server.agent_routes import signed_by

        frames, run_id, end = body.get("frames"), body.get("run"), bool(body.get("end"))
        if not isinstance(frames, list) or (run_id is not None and not isinstance(run_id, str)):
            return json_reply(400, {"error": "send { run?, frames: [...], end? }"})
        if run_id is None:
            shape = self._shape(root, slug, scene)
            o = OpenRun(RunFile(root, scene, signed_by(req)), slug, scene, shape)
            self.open[o.file.id] = o
        else:
            o = self.open.get(run_id)
            if not o or o.slug != slug or o.scene != scene:
                return json_reply(
                    404, {"error": f"run {run_id} has ended (nothing came for {IDLE_S:g} s)"}
                )
        good: list[dict[str, Any]] = []
        problem: tuple[int, str] | None = None
        for i, f in enumerate(frames):
            try:
                try:
                    checked = self._check(f, o)
                except FeedError:
                    # The scene may have changed since the run started: look once more.
                    fresh = self._shape(root, slug, scene)
                    if fresh == o.shape:
                        raise
                    o.shape = fresh
                    checked = self._check(f, o)
            except FeedError as e:
                problem = (i, str(e))
                break
            good.append(checked)
            o.last_t = checked["t"]
            for name, place in checked["objects"].items():
                now = o.places.setdefault(name, {})
                joints = {**now.get("joints", {}), **place.get("joints", {})}
                now.update(place)
                if joints:
                    now["joints"] = joints
        if good:
            o.file.add(good)
            self._pose(o, good[-1]["t"])
        reply = {
            "run": o.file.id,
            **{k: v for k, v in o.file.summary().items() if k in ("frames", "t")},
        }
        if problem or end:
            self._end(o)
        else:
            self._touch(o)
        if problem:
            return json_reply(422, {**reply, "error": problem[1], "index": problem[0]})
        return json_reply(200, reply)

    @staticmethod
    def _check(f: Any, o: OpenRun) -> dict[str, Any]:
        s = o.shape
        return check_frame(f, s.names, o.last_t, s.robots, s.units)

    def _shape(self, root: Any, slug: str, scene: str) -> SceneShape:
        data = self.hub.snapshot(slug, scene).get("data")
        if not isinstance(data, dict):
            raise BadRequest(f"{scene} doesn't read cleanly yet; fix its file, then feed it")
        objects = data.get("objects") or {}
        robots: dict[str, FeedRobot] = {}
        ref = resolve_scene(root, scene, root)
        if ref:
            find = robots_in(root, ref.file)
            for name, obj in objects.items():
                source = obj.get("source")
                if isinstance(source, str) and is_robot(source):
                    rf = find(source)
                    if isinstance(rf, RobotFile):
                        robots[name] = FeedRobot(rf.robot, source)
        return SceneShape(set(objects), robots, str(data.get("units") or "m"))

    def _touch(self, o: OpenRun) -> None:
        if o.idle:
            o.idle.cancel()
        o.idle = asyncio.get_running_loop().call_later(IDLE_S, self._end, o)
        now = time.monotonic()
        if now - o.summary_at >= 1.0:
            o.summary_at = now
            o.file.write_summary()

    def _end(self, o: OpenRun) -> None:
        if self.open.get(o.file.id) is not o:
            return
        del self.open[o.file.id]
        if o.idle:
            o.idle.cancel()
        o.file.close()
        key = f"{o.slug}/{o.scene}"
        if waiting := self._waiting.pop(key, None):
            waiting.cancel()
        self.hub.send(
            o.slug,
            o.scene,
            {"type": "run-end", "project": o.slug, "scene": o.scene, "run": o.file.id},
        )

    def _pose(self, o: OpenRun, t: float) -> None:
        """The run's pose to the scene's pages: now, or when 1/POSE_HZ s has passed since the last."""
        key = f"{o.slug}/{o.scene}"
        message = {
            "type": "pose",
            "project": o.slug,
            "scene": o.scene,
            "run": o.file.id,
            "t": t,
            "objects": {k: dict(v) for k, v in o.places.items()},
        }

        def go() -> None:
            self._waiting.pop(key, None)
            self._sent[key] = time.monotonic()
            self.hub.send(o.slug, o.scene, message)

        if waiting := self._waiting.pop(key, None):
            waiting.cancel()
        wait = self._sent.get(key, 0.0) + 1 / POSE_HZ - time.monotonic()
        if wait <= 0:
            go()
        else:
            self._waiting[key] = asyncio.get_running_loop().call_later(wait, go)

    def close(self) -> None:
        """Ends every run (the server is stopping)."""
        for o in list(self.open.values()):
            self._end(o)


def _json(text: str) -> dict[str, Any]:
    try:
        parsed = json.loads(text)
    except ValueError:
        raise BadRequest("the body isn't JSON") from None
    return parsed if isinstance(parsed, dict) else {}
