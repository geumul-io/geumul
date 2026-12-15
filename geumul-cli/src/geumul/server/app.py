# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""The local server behind `geumul app`, as src/server/app-server.ts runs it.
One runs per user, on 127.0.0.1:5180. It serves the built web app, a small
JSON API, and a WebSocket the page holds open to know the server is there and
to hear about scene and asset changes.

  GET  /api/health                            { ok, name: "geumul", version, stamp, background }
  POST /api/stop                              stops a server `geumul render` started in the background
  GET  /api/projects                          { projects }
  POST /api/projects/:slug/forget             takes a project off the list
  GET  /api/projects/:slug/checkouts          { checkouts }: the repository's other checkouts, off the list, with scenes
  POST /api/reveal                            { path }: shows a project's file in the file manager (the app's page only)
  GET  /api/projects/:slug/scenes/:scene      the scene as the page gets it (ScenePush)
  GET  /api/projects/:slug/scenes/:scene?v=3  the scene as it was after its v3, in the same shape, with v and latest
  GET  /api/projects/:slug/scenes/:scene/versions  { path, versions }: its saves, oldest first (scene/versions.py)
  GET  /api/projects/:slug/scenes/:scene/thumb  { src, size }: the scene's picture, drawn once per state of
                                               its file and the files it names, and its size in metres
  POST /api/projects/:slug/scenes/:scene/set  { edits: [{ path, value } | { path, remove: true }] }: as the person from the app,
                                              as the agent from the CLI; the server is the one writer
  GET  /api/projects/:slug/files/<path>       a GLB, STL, OBJ, texture, HDRI or video from the project
                                              (an FBX or USD with ?as=glb: a GLB made of it in Blender)
                                              (a USD with ?as=usdz: flattened into one USDZ by usd-core)
  …/assets, …/objects, …/thumbs               see assets.py
  GET  /api/theme                             ~/.mycelium/theme.json, or 204
  GET  /api/projects/:slug/activity           the project's record, newest first (see activity.py)
  POST /api/render                            `geumul render`'s work
  POST /api/export-scene                      `geumul export <scene> --format glb`: the GLB, made in the render page
  POST /api/test                              `geumul test <scene>`: its checks, the shape ones in the render page
  POST /api/layout                            `geumul layout <scene> <name>`: which copies fit, tried in the render page
  POST /api/measure                           `geumul measure <scene> a [b]`: sizes, distances and direction
  WS   /api/live                              hello; watch / camera / unwatch / watch-assets / unwatch-assets /
                                              watch-room / unwatch-room (who is working: room_activity.py);
                                              projects, to every page, when the list changes (see projects.py)
  GET  /api/mycelium/rooms, /threads?ref=     the rooms window's, asked of the mycelium CLI (see mycelium.py)
  POST /api/mycelium/post                     posts as the person: from the app's own page only
  GET  /api/mycelium/rooms/:room/threads[/:thread|channel/messages]   a room's threads, and one thread
  POST /api/mycelium/tasks                    a new task, as the person: from the app's own page only
  GET  /api/mycelium/rooms/:room/members       who's in a room and who's working, asked afresh
  POST /api/mycelium/interrupt                 interrupts a member with a message the person sent
  GET  /api/projects/:slug/assets/:id/worked-on, …/scenes/:name/worked-on   the threads it was made in
  GET  /api/hello, and a scene's file and changes, a new scene, an upload and a
       project's render: the CLI's, for an agent here or over a link (agent_routes.py)

Any web page can send requests to 127.0.0.1, so the server checks who is
asking: the Host header must name this server (stops DNS rebinding), a
WebSocket must come from the app's own origin, and a write from that origin or
from none (the CLI: a browser always sends one).
"""

from __future__ import annotations

import asyncio
import base64
import contextlib
import json
import math
import os
import posixpath
import re
import time
from collections.abc import Callable
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs

from aiohttp import WSMsgType, web

from geumul import __version__
from geumul.assets.derived import (
    CONVERTED,
    MESH,
    MODEL,
    ROBOT,
    model_stats,
    scene_thumb_key,
    scene_thumb_meta_path,
    scene_thumb_path,
    strip_clip,
    strip_path,
    thumb_path,
    write_derived,
)
from geumul.assets.display import CantShow, display_file, usd_display, usd_display_version, usd_here
from geumul.assets.lighting import file_lighting
from geumul.assets.log import thread_of
from geumul.assets.objects import object_path
from geumul.assets.ops import BadOp, perform
from geumul.assets.store import AssetError
from geumul.checkouts import RevealRefused, other_checkouts, reveal, reveal_target
from geumul.checkouts import forget_cache as forget_checkouts
from geumul.config import ConfigError, drop_value, project_config_path, set_value
from geumul.exceptions import GeumulError
from geumul.home import (
    FolderRefused,
    add_example,
    add_folder,
    find_project,
    forget_project,
    home_id,
    list_projects,
    project_item,
    read_registry,
    unlisted_project,
)
from geumul.js import js_round, stringify
from geumul.linked import render_target
from geumul.lock import LockedError
from geumul.render.engine import RenderEngine
from geumul.render.jobs import (
    RenderInputError,
    Target,
    export_scene_glb,
    fit_layout,
    measure_scene,
    render_robot_thumb,
    render_scene_thumb,
    render_strip,
    render_thumb,
    test_scene,
)
from geumul.render.jobs import render as render_jobs
from geumul.scene import versions as scene_versions
from geumul.scene.edit import Edit, json_parse
from geumul.scene.files import (
    SceneError,
    file_entry,
    inside,
    is_scene_file,
    load_scene,
    log_outside,
    pushed_file,
    read_lines,
    read_log,
    resolve_scene,
)
from geumul.scene.paths import parse_path
from geumul.scene.robot import RobotError, is_robot, read_robot, to_urdf
from geumul.scene.validate import USD_KINDS
from geumul.server.activity import activity
from geumul.server.agent_routes import AgentRoutes, signed_by
from geumul.server.assets import AssetRoutes
from geumul.server.base import (
    DEFAULT_PORT,
    HOST,
    URIError,
    decode_uri_component,
    encode_uri_component,
    mycelium_theme_path,
    source_stamp,
)
from geumul.server.feeds import ROUTE as _FEED
from geumul.server.feeds import Feeds
from geumul.server.http import (
    BadRequest,
    Reply,
    is_json,
    json_reply,
    read_body,
    send,
    send_file,
    url_parts,
)
from geumul.server.hub import SceneHub, SceneNotFound
from geumul.server.mycelium import MAX_SNAPSHOT, Relay, RelayError
from geumul.server.picker import NoPicker, Picker, PickerBusy
from geumul.server.projects import ProjectList
from geumul.server.room_activity import RoomActivity
from geumul.setup.browser import NoBrowserError
from geumul.setup.layout import package_dir, web_dir
from geumul.toolkit import NoBlender

#: A post may carry a snapshot: a PNG as a data URL, a third bigger than the PNG.
POST_LIMIT = MAX_SNAPSHOT * 4 // 3 + 64 * 1024

#: What the page may fetch from a project: what a scene can name, and nothing else.
PROJECT_FILE_TYPES = {
    ".glb",
    ".gltf",
    # a USD file flattened for the browser (?as=usdz)
    ".usdz",
    ".stl",
    ".obj",
    ".mtl",
    ".bmp",
    ".bin",
    # a robot, and the Collada meshes its links may draw
    ".urdf",
    ".dae",
    ".png",
    ".jpg",
    ".jpeg",
    ".webp",
    ".hdr",
    ".exr",
    ".gif",
    ".mp4",
    ".webm",
}
#: How often the server pings each open page, so a dead socket is noticed.
PING_S = 15.0
THUMB_PX = 256
#: A strip's frames: square, smaller than the still (a card is ~200 px), 24 across one loop of the clip.
STRIP_PX = 192
STRIP_FRAMES = 24

_FORGET = re.compile(r"^/api/projects/([^/]+)/forget$")
_CHECKOUTS = re.compile(r"^/api/projects/([^/]+)/checkouts$")
_ROOM = re.compile(r"^/api/projects/([^/]+)/room$")
_WORKED_ON = re.compile(r"^/api/projects/([^/]+)/(assets|scenes)/([^/]+)/worked-on$")
_SCENE = re.compile(r"^/api/projects/([^/]+)/scenes/([^/]+)(/set|/thumb|/versions)?$")
#: A scene's picture on the Scenes page: 4:3, as the page drew them.
SCENE_THUMB_SIZE = (480, 360)
_ACTIVITY = re.compile(r"^/api/projects/([^/]+)/activity$")
_UNDO = re.compile(r"^/api/projects/([^/]+)/undo$")
_FILE = re.compile(r"^/api/projects/([^/]+)/files/(.+)$")
_ROOM_THREADS = re.compile(r"^/api/mycelium/rooms/([^/]+)/threads(?:/([^/]+)/messages)?$")
_ROOM_MEMBERS = re.compile(r"^/api/mycelium/rooms/([^/]+)/members$")


class NotBuiltError(Exception):
    """The web app isn't built, so there is nothing to serve."""


def _is_vec3(v: Any) -> bool:
    return (
        isinstance(v, list)
        and len(v) == 3
        and all(
            isinstance(n, int | float) and not isinstance(n, bool) and math.isfinite(n) for n in v
        )
    )


def _truthy(v: Any) -> bool:
    """JavaScript's truthiness: {} and [] are true; None, False, 0, NaN and "" aren't."""
    if isinstance(v, float) and math.isnan(v):
        return False
    return v not in (None, False, 0, "")


def parse_camera(m: dict[str, Any]) -> dict[str, Any] | None:
    fov = m.get("fov")
    if not _is_vec3(m.get("position")) or not _is_vec3(m.get("target")):
        return None
    if not isinstance(fov, int | float) or isinstance(fov, bool) or not (1 < fov < 179):
        return None
    return {"position": m["position"], "target": m["target"], "fov": fov}


def parse_edits(body: str) -> list[Edit]:
    """``{ edits: [{ path: "lights.key.intensity" | [..], value }] }`` from the page."""
    try:
        parsed = json_parse(body)
    except ValueError:
        raise BadRequest("the body isn't JSON") from None
    edits = parsed.get("edits") if isinstance(parsed, dict) else None
    if not isinstance(edits, list) or not edits:
        raise BadRequest("send { edits: [{ path, value }] }")
    out: list[Edit] = []
    for e in edits:
        p = e.get("path") if isinstance(e, dict) else None
        value = e.get("value") if isinstance(e, dict) else None
        # `remove: true` takes the key out: the studio's undo of a value the file didn't have.
        remove = isinstance(e, dict) and e.get("remove") is True
        if isinstance(p, str):
            try:
                out.append(Edit(parse_path(p), value, remove))
            except ValueError as err:
                raise BadRequest(str(err)) from None
        elif isinstance(p, list) and all(
            isinstance(x, str) or (isinstance(x, int | float) and not isinstance(x, bool))
            for x in p
        ):
            out.append(Edit(p, value, remove))
        else:
            raise BadRequest("each edit needs a path")
    return out


@dataclass
class AppServer:
    url: str
    port: int
    runner: web.ServerRunner
    closers: list[Callable[[], Any]] = field(default_factory=list)

    async def close(self) -> None:
        for c in self.closers:
            r = c()
            if asyncio.iscoroutine(r):
                await r
        await self.runner.cleanup()


async def start_app_server(
    *,
    port: int = DEFAULT_PORT,
    web_root: Path | None = None,
    version: str | None = __version__,
    on_idle: Callable[[], Any] | None = None,
    idle_s: float | None = None,
    ping_s: float = PING_S,
    picker: Picker | None = None,
    example: Path | None = None,
) -> AppServer:
    root = Path(os.path.abspath(web_root or web_dir()))
    index = root / "index.html"
    if not index.is_file():
        raise NotBuiltError(f"the web app isn't built (no {index}); run `npm run build` first")
    stamp = source_stamp(root)
    background = on_idle is not None
    hub = SceneHub()
    feeds = Feeds(hub)
    project_list = ProjectList()
    picker = picker or Picker()
    example = example or package_dir("example")
    cameras: dict[str, dict[str, Any]] = {}
    sockets: set[web.WebSocketResponse] = set()
    bound = {"port": 0}  # known once listening; the request checks read it

    def host_ok(req: web.BaseRequest) -> bool:
        """This machine's loopback, by name. The port is ours, except for the CLI: an
        SSH forward (ssh -R 5181:127.0.0.1:5180) brings this geumul to an agent's
        machine at another port, and its requests say that one. A page can't use
        that: a browser's Host is the address it went to, and a rebinding page's is
        its own name, never 127.0.0.1 or localhost."""
        host = req.headers.get("host", "")
        if host in (f"{HOST}:{bound['port']}", f"localhost:{bound['port']}"):
            return True
        name, _, port_ = host.rpartition(":")
        return name in (HOST, "localhost") and port_.isdigit() and cli_ok(req)

    def origin_ok(req: web.BaseRequest) -> bool:
        """The app's own page: its exact origin, and when the browser says, from the same origin."""
        origin = req.headers.get("origin")
        site = req.headers.get("sec-fetch-site")
        return origin in (
            f"http://{HOST}:{bound['port']}",
            f"http://localhost:{bound['port']}",
        ) and site in (None, "same-origin")

    def cli_ok(req: web.BaseRequest) -> bool:
        """The CLI: no Origin, and no Sec-Fetch-Site (or "none", a typed URL). A
        browser sends Sec-Fetch-Site on every request and Origin on every POST."""
        return "origin" not in req.headers and req.headers.get("sec-fetch-site") in (None, "none")

    def local_ok(req: web.BaseRequest) -> bool:
        return cli_ok(req) or origin_ok(req)

    def page_ok(req: web.BaseRequest) -> bool:
        """The Mycelium relay's callers. A post is the app's own page only: it must carry our
        Origin (every browser and webview sends one on a POST), so neither another site nor
        the CLI can post as the person. A read refuses what is visibly another site; one with
        no Origin and no Sec-Fetch-Site is let through, since a webview may send neither (the
        desktop app's WebKit) and a local process could run mycelium itself anyway."""
        if "origin" in req.headers:
            return origin_ok(req)
        if req.method != "GET":
            return False
        return req.headers.get("sec-fetch-site") in (None, "same-origin")

    assets = AssetRoutes(cli_ok, local_ok)
    assets.scenes = hub
    relay = Relay()
    working = RoomActivity(relay)
    held: dict[str, RenderEngine] = {}

    def engine() -> RenderEngine:
        """The render engine, started when a picture is first wanted."""
        if "engine" not in held:
            held["engine"] = RenderEngine(f"http://{HOST}:{bound['port']}/")
        return held["engine"]

    async def make_derived(
        slug: str,
        store: Any,
        h: str,
        rel: str,
        strip: bool,
        lighting: dict[str, Any] | None = None,
        fp: str | None = None,
    ) -> bool:
        """A model version's thumbnail or hover strip, rendered and kept by hash and by the
        fingerprint ``fp`` of its model's own ``lighting`` (None: the default). An STL or OBJ is
        read as itself; an FBX or USD by the GLB Blender makes of it."""
        if rel and ROBOT.search(rel):
            # a robot by its file in the project, where its meshes are (h is its picture's key)
            webp = await render_robot_thumb(
                engine(), root=store.root, slug=slug, rel=rel, size=THUMB_PX, lighting=lighting
            )
            write_derived(thumb_path(store.root, h, fp), webp)
            return True
        base = f"http://{HOST}:{bound['port']}/api/projects/{encode_uri_component(slug)}"
        url, ext, beside = f"{base}/objects/{h}", "glb", None
        if rel and MESH.search(rel):
            ext = os.path.splitext(rel)[1].lstrip(".").lower()
            # an OBJ's MTL files and textures, from the folder it's in
            folder = posixpath.dirname(rel)
            beside = f"{base}/files/" + "".join(
                encode_uri_component(p) + "/" for p in folder.split("/") if p
            )
        elif rel and CONVERTED.search(rel):
            if rel.lower().endswith(USD_KINDS) and usd_here():
                # flattened into one USDZ by usd-core, which the page reads with three's USDLoader
                shown = await asyncio.to_thread(
                    usd_display_version,
                    store.root,
                    object_path(store.root, h),
                    os.path.splitext(rel)[1],
                )
                ext = "usdz"
            else:
                shown = await assets.display(store, h, rel)
            url = f"{base}/files/" + "/".join(
                encode_uri_component(p) for p in Path(os.path.relpath(shown, store.root)).parts
            )
        clip = (
            strip_clip((model_stats(store.root, h, rel) or {}).get("clips") or [])
            if rel and MODEL.search(rel)
            else None
        )
        if strip:
            if not clip:
                return False
            _v, webp = await render_strip(
                engine(),
                hash=h,
                url=url,
                ext=ext,
                beside=beside,
                size=STRIP_PX,
                clip=clip["name"],
                frames=STRIP_FRAMES,
                lighting=lighting,
            )
            write_derived(strip_path(store.root, h, fp), webp)
            return True
        # An animated model's still is its strip's first frame, framed for every pose, so hovering doesn't jump in scale.
        if clip:
            _v, webp = await render_strip(
                engine(),
                hash=h,
                url=url,
                ext=ext,
                beside=beside,
                size=THUMB_PX,
                clip=clip["name"],
                frames=STRIP_FRAMES,
                still=True,
                lighting=lighting,
            )
        else:
            webp = await render_thumb(
                engine(), hash=h, url=url, ext=ext, beside=beside, size=THUMB_PX, lighting=lighting
            )
        write_derived(thumb_path(store.root, h, fp), webp)
        return True

    assets.renderer = make_derived

    # Idle: no page connected and no request for idle_s.
    idle: dict[str, asyncio.TimerHandle | None] = {"timer": None}

    def touch() -> None:
        if not idle_s or not on_idle:
            return
        if idle["timer"]:
            idle["timer"].cancel()

        def fire() -> None:
            if sockets:
                touch()
            else:
                on_idle()

        idle["timer"] = asyncio.get_running_loop().call_later(idle_s, fire)

    async def handler(req: web.BaseRequest) -> web.StreamResponse:
        touch()
        pathname, search = url_parts(req.raw_path)
        if req.headers.get("upgrade", "").lower() == "websocket":
            if pathname != "/api/live" or not host_ok(req) or not origin_ok(req):
                return await Reply(403).send(req)
            return await live(req)
        if not host_ok(req):
            r: web.StreamResponse | Reply = send(421, "wrong host\n")
        else:
            r = await (
                api(req, pathname, search)
                if pathname.startswith("/api/")
                else serve_static(req, pathname)
            )
        return await r.send(req) if isinstance(r, Reply) else r

    async def add_route(req: web.BaseRequest, route: str) -> Reply:
        """The app's first launch: add a folder by path, by the machine's own
        folder picker, or as a copy of the example. Held to the same rules as set."""
        if not local_ok(req):
            return json_reply(403, {"error": "projects are added from the geumul app or CLI only"})
        # pick and example take no body (the page sends a bare POST); any body sent is JSON.
        bare = route != "POST /api/projects" and not req.content_length and not req.body_exists
        if not bare and not is_json(req):
            return json_reply(415, {"error": "send JSON"})
        # A checkout the page offered to add is about to be on the list.
        forget_checkouts()
        try:
            body = json_parse(await read_body(req) or "{}")
        except ValueError:
            return json_reply(400, {"error": "the body isn't JSON"})
        try:
            if route == "POST /api/projects":
                return json_reply(
                    200, add_folder(body.get("path") if isinstance(body, dict) else None)
                )
            if route == "POST /api/projects/example":
                return json_reply(200, add_example(example))
            try:
                chosen = await picker.pick()
            except PickerBusy:
                return json_reply(409, {"error": "A folder picker is already open."})
            except NoPicker as e:
                return json_reply(501, {"error": str(e)})
            return json_reply(200, {"project": None if chosen is None else add_folder(chosen)})
        except FolderRefused as e:
            return json_reply(400, {"error": str(e)})

    async def worked_on_route(req: web.BaseRequest, m: re.Match[str]) -> Reply:
        """GET /api/projects/:slug/assets/:id/worked-on and …/scenes/:name/worked-on: the threads
        its versions (a scene's changes) were made in, from the `thread` each line records,
        newest first. An asset's are its version hashes; a scene's, its change numbers. A read of
        Mycelium, so the app's own page, as the relay's are."""
        if not page_ok(req):
            return json_reply(403, {"error": "Mycelium is reached from the geumul app only"})
        try:
            slug, kind, name = (decode_uri_component(m.group(i)) for i in (1, 2, 3))
        except URIError:
            return send(400)
        root = assets.project_path(slug)
        if not root or not root.is_dir():
            return json_reply(404, {"error": f'no project "{slug}"'})
        made: list[dict[str, Any]]
        if kind == "assets":
            store = assets.store_for(slug)
            if not store:
                return json_reply(404, {"error": f'no project "{slug}"'})
            try:
                asset = store.resolve(name)
            except AssetError as e:
                return json_reply(404, {"error": str(e)})
            made = [
                {"id": v["hash"], "at": v.get("at"), "thread": v.get("thread")}
                for v in store.log.versions(asset.id)
            ]
        else:
            try:
                scene = resolve_scene(root, name, root)
            except (OSError, ValueError, SceneError):
                scene = None
            if not scene:
                return json_reply(404, {"error": f'no scene "{name}" in {slug}'})
            made = [
                {"id": str(n), "at": e.get("at"), "thread": e.get("thread")}
                for n, e in enumerate(read_log(root, scene), 1)
            ]
        try:
            return json_reply(200, await relay.worked_on(made))
        except RelayError as e:
            return json_reply(e.status, {"error": str(e)})

    async def room_route(req: web.BaseRequest, raw_slug: str) -> Reply:
        """POST /api/projects/:slug/room {room}: sets the project's Mycelium room, mycelium.room in
        its .geumul/config.toml (committed: the team shares it); null unsets it. The app's page
        asks which room once, when a project has none, and saves the answer here."""
        # the app, or the CLI (which could write the file itself); never another site
        if not local_ok(req):
            return json_reply(403, {"error": "writes come from the geumul app or CLI only"})
        if not is_json(req):
            return json_reply(415, {"error": "send JSON"})
        try:
            slug = decode_uri_component(raw_slug)
            body = json_parse(await read_body(req) or "{}")
        except URIError:
            return send(400)
        except ValueError:
            return json_reply(400, {"error": "the body isn't JSON"})
        room = body.get("room", ...) if isinstance(body, dict) else ...
        if room is not None and not isinstance(room, str):
            return json_reply(400, {"error": "send { room }: a room's name, or null for none"})
        entry = next((p for p in read_registry() if p.get("slug") == slug), None)
        if entry is None:
            return json_reply(404, {"error": "no such project"})
        root = Path(entry["path"])
        if not root.is_dir():
            return json_reply(404, {"error": f"the project's folder is gone: {root}"})
        file = project_config_path(root)
        try:
            if room is None:
                drop_value(file, "mycelium.room")
            else:
                set_value(file, "mycelium.room", room.strip())
        except ConfigError as e:
            return json_reply(400, {"error": str(e)})
        except OSError as e:
            return json_reply(500, {"error": f"couldn't write {file}: {e.strerror}"})
        return json_reply(200, project_item(entry))

    async def api(req: web.BaseRequest, pathname: str, search: str) -> web.StreamResponse | Reply:
        route = f"{req.method} {pathname}"
        if route == "GET /api/health":
            return json_reply(
                200,
                {
                    "ok": True,
                    "name": "geumul",
                    "version": version,
                    "stamp": stamp,
                    "background": background,
                    "home": home_id(),
                },
            )
        if route == "POST /api/stop":
            # Only a server `geumul render` started in the background stops on request.
            if not local_ok(req) or not on_idle:
                return json_reply(403, {"error": "only a background server stops on request"})
            if not is_json(req):
                return json_reply(415, {"error": "send JSON"})
            stop = on_idle
            asyncio.get_running_loop().call_later(0.01, stop)
            return json_reply(200, {"ok": True})
        if route == "GET /api/projects":
            try:
                return json_reply(200, {"projects": list_projects()})
            except Exception as e:  # noqa: BLE001
                return json_reply(500, {"error": str(e)})
        if route == "GET /api/theme":
            try:
                # Passed on as data; the page checks it before using it.
                return json_reply(
                    200, json_parse(mycelium_theme_path().read_text(encoding="utf-8"))
                )
            except (OSError, ValueError):
                return send(204)
        if route in ("POST /api/projects", "POST /api/projects/pick", "POST /api/projects/example"):
            return await add_route(req, route)
        if (m := _FORGET.match(pathname)) and req.method == "POST":
            if not origin_ok(req):
                return json_reply(403, {"error": "writes come from the geumul app only"})
            try:
                slug = decode_uri_component(m.group(1))
            except URIError:
                return send(400)
            return (
                json_reply(200, {"ok": True})
                if forget_project(slug)
                else json_reply(404, {"error": "no such project"})
            )
        if (m := _CHECKOUTS.match(pathname)) and req.method == "GET":
            try:
                slug = decode_uri_component(m.group(1))
            except URIError:
                return send(400)
            known = next((p for p in read_registry() if p["slug"] == slug), None)
            if not known:
                return json_reply(404, {"error": f'no project "{slug}"'})
            root = Path(known["path"])
            found = await asyncio.to_thread(other_checkouts, root) if root.is_dir() else []
            return json_reply(200, {"checkouts": found})
        if route == "POST /api/reveal":
            if not origin_ok(req):
                return json_reply(403, {"error": "the geumul app's page shows files, nothing else"})
            if not is_json(req):
                return json_reply(415, {"error": "send JSON"})
            try:
                body = json_parse(await read_body(req) or "{}")
            except ValueError:
                return json_reply(400, {"error": "the body isn't JSON"})
            try:
                target = reveal_target(body.get("path") if isinstance(body, dict) else None)
            except RevealRefused as e:
                return json_reply(404, {"error": str(e)})
            if not reveal(target):
                return json_reply(501, {"error": "this computer has no file manager to show it in"})
            return json_reply(200, {"ok": True})
        if (m := _WORKED_ON.match(pathname)) and req.method == "GET":
            return await worked_on_route(req, m)
        if (m := _ROOM.match(pathname)) and req.method == "POST":
            return await room_route(req, m.group(1))
        if pathname.startswith("/api/mycelium/"):
            return await mycelium_route(req, route, search)
        if m := _FEED.match(pathname):

            def root_of(slug: str) -> Path | None:
                p = next((x for x in read_registry() if x["slug"] == slug), None)
                return Path(p["path"]) if p else None

            r1 = await feeds.route(req, m, root_of, cli_ok(req))
            if r1 is not None:
                return r1
        if (cli_ok(req) or (origin_ok(req) and agents.for_page(req, pathname))) and (
            r0 := await agents.route(req, pathname, search)
        ) is not None:
            return r0
        if route == "POST /api/export-scene":
            if not local_ok(req):
                return json_reply(403, {"error": "exports are asked for by the Geumul CLI only"})
            if not is_json(req):
                return json_reply(415, {"error": "send JSON"})
            return await export_scene_route(req)
        if route == "POST /api/test":
            if not local_ok(req):
                return json_reply(403, {"error": "tests are asked for by the Geumul CLI only"})
            if not is_json(req):
                return json_reply(415, {"error": "send JSON"})
            return await test_route(req)
        if route == "POST /api/measure":
            if not local_ok(req):
                return json_reply(403, {"error": "measures are asked for by the Geumul CLI only"})
            if not is_json(req):
                return json_reply(415, {"error": "send JSON"})
            return await measure_route(req)
        if route == "POST /api/layout":
            if not local_ok(req):
                return json_reply(403, {"error": "layouts are tried for the Geumul CLI only"})
            if not is_json(req):
                return json_reply(415, {"error": "send JSON"})
            return await layout_route(req)
        if route == "POST /api/render":
            if not local_ok(req):
                return json_reply(403, {"error": "renders are asked for by the Geumul CLI only"})
            if not is_json(req):
                return json_reply(415, {"error": "send JSON"})
            return await render_route(req)
        if m := _SCENE.match(pathname):
            r = await scene_route(req, m)
            if r is not None:
                return r
        if (m := _UNDO.match(pathname)) and req.method == "POST":
            return await undo_route(req, m)
        if (m := _ACTIVITY.match(pathname)) and req.method in ("GET", "HEAD"):
            try:
                slug = decode_uri_component(m.group(1))
            except URIError:
                return send(400)
            return await project_activity(req, slug, search)
        r2 = await assets.handle(req, pathname, search)
        if r2 is not None:
            return r2
        if (m := _FILE.match(pathname)) and req.method in ("GET", "HEAD"):
            return await serve_project_file(req, m.group(1), m.group(2))
        return json_reply(404, {"error": f"no route {route}"})

    agents = AgentRoutes(
        assets=assets,
        render=lambda project, target, cwd, options: run_render(project, target, cwd, options),
        version=version,
        cameras=cameras,
    )

    async def project_activity(_req: web.BaseRequest, slug: str, search: str) -> Reply:
        store = assets.store_for(slug)
        if not store:
            return json_reply(404, {"error": f'no project "{slug}"'})
        return json_reply(200, activity(store, slug, search))

    async def mycelium_route(req: web.BaseRequest, route: str, search: str) -> Reply:
        """The rooms window and the composer: the app's own page only, as it posts as the person."""
        rooms = _ROOM_THREADS.match(route.split(" ", 1)[1]) if route.startswith("GET ") else None
        # one room's members, for the "is working" line to poll: the room list asks every room's
        members = _ROOM_MEMBERS.match(route.split(" ", 1)[1]) if route.startswith("GET ") else None
        if (
            not rooms
            and not members
            and route
            not in (
                "GET /api/mycelium/rooms",
                "GET /api/mycelium/me",
                "GET /api/mycelium/threads",
                "POST /api/mycelium/post",
                "POST /api/mycelium/tasks",
                "POST /api/mycelium/interrupt",
            )
        ):
            return json_reply(404, {"error": f"no route {route}"})
        if not page_ok(req):
            return json_reply(403, {"error": "Mycelium is reached from the geumul app only"})
        try:
            if members:
                try:
                    room = decode_uri_component(members.group(1))
                except URIError:
                    return json_reply(400, {"error": "the room isn't a valid name"})
                return json_reply(200, await relay.room_members(room))
            if rooms:
                try:
                    room = decode_uri_component(rooms.group(1))
                    thread = decode_uri_component(rooms.group(2)) if rooms.group(2) else None
                except URIError:
                    return json_reply(400, {"error": "the room or thread isn't a valid name"})
                if thread is None:
                    return json_reply(200, await relay.room_threads(room, search))
                return json_reply(200, await relay.thread_messages(room, thread, search))
            if route == "GET /api/mycelium/rooms":
                return json_reply(200, await relay.rooms())
            if route == "GET /api/mycelium/me":
                return json_reply(200, await relay.me())
            if route == "GET /api/mycelium/threads":
                ref = parse_qs(search[1:]).get("ref", [""])[0]
                return json_reply(200, await relay.threads(ref))
            if not is_json(req):
                return json_reply(415, {"error": "send JSON"})
            try:
                body = json.loads(await read_body(req, POST_LIMIT))
            except BadRequest as e:
                return json_reply(400, {"error": str(e)})
            except ValueError:
                return json_reply(400, {"error": "the body isn't JSON"})
            # the page's address, for the app's link to where the message was sent from
            app = req.headers.get("origin") if origin_ok(req) else None
            if route == "POST /api/mycelium/tasks":
                return json_reply(200, await relay.new_task(body, app))
            if route == "POST /api/mycelium/interrupt":
                return json_reply(200, await relay.interrupt(body))
            return json_reply(200, await relay.post(body, app))
        except RelayError as e:
            return json_reply(e.status, {"error": str(e)})

    async def scene_route(req: web.BaseRequest, m: re.Match[str]) -> Reply | None:
        try:
            slug, name = decode_uri_component(m.group(1)), decode_uri_component(m.group(2))
        except URIError as e:
            return json_reply(500, {"error": str(e)})
        try:
            if not m.group(3) and req.method == "GET":
                if "v" in req.query:
                    # the scene as it was after a version, for a page to show, not edit
                    v = req.query["v"].removeprefix("v")
                    if not v.isdigit() or int(v) < 1:
                        return json_reply(400, {"error": "v is a version: 3 or v3"})
                    try:
                        return json_reply(200, hub.at(slug, name, int(v)))
                    except ValueError as e:
                        return json_reply(422, {"error": str(e)})
                return json_reply(200, hub.snapshot(slug, name))
            if m.group(3) == "/versions" and req.method == "GET":
                return json_reply(200, hub.versions(slug, name))
            if m.group(3) == "/thumb" and req.method == "GET":
                return json_reply(200, await scene_thumb(slug, name))
            if m.group(3) and req.method == "POST":
                # The studio (the person) or the CLI (an agent's `geumul set`): never another site.
                if not local_ok(req):
                    return json_reply(403, {"error": "writes come from the geumul app or CLI only"})
                if not is_json(req):
                    return json_reply(415, {"error": "send JSON"})
                body = await read_body(req)
                edits = parse_edits(body)
                thread = thread_of(json_parse(body).get("thread")) if cli_ok(req) else None
                said = scene_versions.said_of(json_parse(body))
                try:
                    return json_reply(
                        200,
                        hub.write(
                            slug,
                            name,
                            edits,
                            # the studio's edits are the person's, by their name (user.name)
                            signed_by(req) if cli_ok(req) else None,
                            thread,
                            said,
                        ),
                    )
                except (SceneError, SceneNotFound):
                    raise
                except Exception as e:  # noqa: BLE001 - the writer couldn't place an edit
                    return json_reply(422, {"errors": [str(e)]})
        except SceneNotFound as e:
            return json_reply(404, {"error": str(e)})
        except SceneError as e:
            return json_reply(422, {"errors": str(e).split("\n")})
        except NoBrowserError as e:
            return json_reply(503, {"error": str(e)})
        except BadRequest as e:
            return json_reply(400, {"error": str(e)})
        except Exception as e:  # noqa: BLE001
            return json_reply(500, {"error": str(e)})
        return None

    def undo_move(req: web.BaseRequest, slug: str, b: dict[str, Any]) -> Reply:
        """{ kind: "move", id }: the move run backwards, as `geumul mv --undo <id>`."""
        mid = b.get("id")
        if not isinstance(mid, str) or not re.fullmatch(r"m_[0-9a-f]{10}", mid):
            return json_reply(400, {"error": 'send { kind: "move", id }, the move\'s id (m_…)'})
        store = assets.store_for(slug)
        if not store:
            return json_reply(404, {"error": f'no project "{slug}"'})
        try:
            out = store.undo_move(assets._who(req, b.get("by"), store.root), mid)
        except AssetError as e:
            # no such move: 404; anything moved, taken or changed since, or undone already: 409
            return json_reply(404 if str(e).startswith("no move") else 409, {"error": str(e)})
        except LockedError as e:
            return json_reply(409, {"error": str(e)})
        assets.push(slug, [a["id"] for a in out.get("assets", [out] if "id" in out else [])])
        return json_reply(200, {**out, "undid": mid})

    async def undo_route(req: web.BaseRequest, m: re.Match[str]) -> Reply:
        """POST …/undo: an Activity row taken back by a new entry that reverses it, refused
        (409) when something changed since. { kind: "scene", scene, v }, { kind: "asset", id, v }
        or { kind: "move", id } (a move's id, m_…: assets/moving.undo runs it backwards)."""
        from geumul.scene.versions import Refused

        if not local_ok(req):
            return json_reply(403, {"error": "writes come from the geumul app or CLI only"})
        if not is_json(req):
            return json_reply(415, {"error": "send JSON"})
        try:
            slug = decode_uri_component(m.group(1))
            b = json_parse(await read_body(req))
        except (URIError, BadRequest) as e:
            return json_reply(400, {"error": str(e)})
        if not isinstance(b, dict):
            return json_reply(400, {"error": "send a JSON object"})
        kind, v = b.get("kind"), b.get("v")
        if kind == "move":
            return undo_move(req, slug, b)
        if isinstance(v, str) and re.fullmatch(r"v[1-9][0-9]*", v):
            v = int(v[1:])
        if isinstance(v, bool) or not isinstance(v, int) or v < 1:
            return json_reply(400, {"error": 'send v, the version to undo: 3 or "v3"'})
        cli = cli_ok(req)
        thread = thread_of(b.get("thread")) if cli else None
        try:
            if kind == "scene" and isinstance(b.get("scene"), str):
                # as a scene's save is signed (#188): the CLI's agent, or (None) the person by name
                who = signed_by(req) if cli else None
                return json_reply(
                    200, {"scene": b["scene"], **hub.undo(slug, b["scene"], v, who, thread)}
                )
            if kind == "asset" and isinstance(b.get("id"), str):
                store = assets.store_for(slug)
                if not store:
                    return json_reply(404, {"error": f'no project "{slug}"'})
                out = store.undo(
                    b["id"], v, by=assets._who(req, b.get("by"), store.root), thread=thread
                )
                assets.push(slug, [out["id"]])
                return json_reply(200, out)
            return json_reply(
                400,
                {
                    "error": 'send { kind: "scene", scene, v }, { kind: "asset", id, v } or { kind: "move", id }'
                },
            )
        except Refused as e:
            return json_reply(409, {"error": str(e)})
        except (SceneNotFound, LookupError) as e:
            return json_reply(404, {"error": str(e).strip("'\"")})
        except AssetError as e:  # no such asset
            return json_reply(404, {"error": str(e)})
        except LockedError as e:
            return json_reply(409, {"error": str(e)})

    scene_thumbs: dict[str, asyncio.Future[list[float] | None]] = {}

    async def scene_thumb(slug: str, name: str) -> dict[str, Any]:
        """``{ src, size }``. The key is the scene's text and its files' change
        times, so an edit anywhere is a new picture, and an unchanged scene is
        never drawn twice, by this server or the next."""
        project = next((p for p in read_registry() if p["slug"] == slug), None)
        if not project:
            raise SceneNotFound(f'no project "{slug}"')
        proot = Path(project["path"])
        ref = resolve_scene(proot, name, proot)
        if not ref:
            raise SceneNotFound(f'no scene "{name}" in {slug}')
        loaded = load_scene(proot, ref)
        if not loaded.scene:
            raise SceneError(ref, [p for p in loaded.problems if p["level"] == "error"])
        key = scene_thumb_key(loaded.text, loaded.files)
        src = f"/api/projects/{encode_uri_component(slug)}/thumbs/scene-{key}.webp"
        meta = scene_thumb_meta_path(proot, key)
        try:
            size = json.loads(meta.read_text(encoding="utf-8"))["size"]
            if scene_thumb_path(proot, key).exists():
                return {"src": src, "size": size}
        except (OSError, ValueError, KeyError, TypeError):
            pass
        fut = scene_thumbs.get(f"{slug}/{key}")
        if fut is None:

            async def draw() -> list[float] | None:
                webp, size = await render_scene_thumb(
                    engine(), Target("scene", proot, slug, ref=ref), size=SCENE_THUMB_SIZE
                )
                write_derived(scene_thumb_path(proot, key), webp)
                # The size last: with it there, the picture is there too.
                write_derived(meta, json.dumps({"size": size}))
                return size

            fut = asyncio.ensure_future(draw())
            scene_thumbs[f"{slug}/{key}"] = fut
            fut.add_done_callback(lambda _f, k=f"{slug}/{key}": scene_thumbs.pop(k, None))
        # Shielded: a visitor who leaves mid-draw cancels their request, not the
        # draw that others may be waiting on; it finishes and is kept either way.
        return {"src": src, "size": await asyncio.shield(fut)}

    async def render_route(req: web.BaseRequest) -> Reply | web.StreamResponse:
        """``{ root, target, cwd, options }``: the project's folder, the scene or
        model to render, the folder `geumul render` ran in, and its flags; or
        ``{ project, target, options }`` from the app, by the project's slug.
        With ``progress: true``, NDJSON: a line a frame of a shot's video,
        ``{ frame, of, ms }``, then ``{ status, body }``, the answer."""
        try:
            body = json.loads(await read_body(req))
        except BadRequest as e:
            return json_reply(400, {"error": str(e)})
        except ValueError:
            return json_reply(400, {"error": "the body isn't JSON"})
        b = body if isinstance(body, dict) else {}
        root_, target, cwd, options = b.get("root"), b.get("target"), b.get("cwd"), b.get("options")
        if isinstance(b.get("project"), str) and root_ is None and cwd is None:
            # the app's Render button: the project by its slug, a scene by its name
            known = next((p for p in read_registry() if p["slug"] == b["project"]), None)
            if not known:
                return json_reply(404, {"error": f'no project "{b["project"]}"'})
            root_ = cwd = known["path"]
        if (
            not isinstance(root_, str)
            or not isinstance(target, str)
            or not isinstance(cwd, str)
            or not _truthy(options)
        ):
            return json_reply(400, {"error": "send { root, target, cwd, options }"})
        project = unlisted_project(root_)
        if not project:
            return json_reply(
                422, {"error": f"{root_} isn't in a project (no git repository above it)"}
            )
        if isinstance(options, dict) and (options.get("video") or options.get("gif")):
            # a shot's video is added as a version: by whoever asked (the CLI says; the app is the person)
            options = {**options, "by": assets.who(req, options.get("by"), Path(project["path"]))}
        if b.get("progress") is not True:
            return await run_render(project, target, cwd, options)
        out = web.StreamResponse(
            status=200,
            headers={
                "Content-Type": "application/x-ndjson; charset=utf-8",
                "Cache-Control": "no-store",
            },
        )
        out.enable_chunked_encoding()
        await out.prepare(req)
        lines: asyncio.Queue[bytes | None] = asyncio.Queue()

        def heard(i: int, n: int, ms: float) -> None:
            lines.put_nowait(stringify({"frame": i, "of": n, "ms": js_round(ms)}).encode() + b"\n")

        async def rendered() -> None:
            try:
                r = await run_render(project, target, cwd, options, heard)
                lines.put_nowait(
                    stringify({"status": r.status, "body": json.loads(r.body or b"{}")}).encode()
                    + b"\n"
                )
            finally:
                lines.put_nowait(None)

        task = asyncio.create_task(rendered())
        try:
            while (line := await lines.get()) is not None:
                await out.write(line)
        finally:
            await task
        await out.write_eof()
        return out

    async def run_render(
        project: dict[str, Any],
        target: str,
        cwd: str,
        options: Any,
        progress: Any = None,
    ) -> Reply:
        """Renders ``target`` (a scene's name or file, or a model) in ``project``, for `geumul render`, here or over a link."""
        proot = Path(project["path"])
        said: list[str] = []
        if target.startswith("geumul:"):
            # a message's link (`render "<line>"`): the scene, or the model at that version
            try:
                target, said = await asyncio.to_thread(render_target, proot, target)
            except GeumulError as e:
                return json_reply(422, {"error": str(e)})
            cwd = str(proot)
        if (MODEL.search(target) and not is_scene_file(target)) or ROBOT.search(target):
            file = Path(os.path.abspath(os.path.join(cwd, target)))
            if not inside(proot, file):
                return json_reply(
                    422, {"error": f"{target} is outside the project; copy it in first"}
                )
            if not file.exists():
                return json_reply(422, {"error": f"no such file {target}"})
            shown = None
            if CONVERTED.search(target):
                try:
                    shown = await asyncio.to_thread(display_file, proot, file)
                except (NoBlender, CantShow) as e:
                    return json_reply(422, {"error": str(e)})
            lighting = None
            if not (isinstance(options, dict) and options.get("lighting") == "default"):
                lighting, bad = await asyncio.to_thread(file_lighting, proot, file)
                if bad:
                    return json_reply(
                        422, {"error": f"{bad}; fix it, or render with --lighting default"}
                    )
            what = Target(
                "model", proot, project["slug"], file=file, shown=shown, lighting=lighting
            )
        else:
            if isinstance(options, dict) and options.get("lighting"):
                return json_reply(
                    422, {"error": "--lighting is for a model; a scene is lit by its own lights"}
                )
            at_v = re.fullmatch(r"(.+)@v(\d+)", target)
            if at_v:
                target = at_v[1]
            ref = resolve_scene(proot, target, Path(cwd))
            if not ref:
                return json_reply(422, {"error": f'no scene "{target}" in {project["slug"]}'})
            if at_v:
                # kitchen@v6: the scene as it was after its sixth save (scene/versions.py)
                await asyncio.to_thread(log_outside, proot, ref)
                lines = await asyncio.to_thread(read_lines, proot, ref)
                seen = scene_versions.through(lines, int(at_v[2]))
                if seen is None:
                    have = len(scene_versions.groups(lines))
                    return json_reply(
                        422,
                        {
                            "error": f"{ref.name} has no v{at_v[2]}; it has {have} {'version' if have == 1 else 'versions'}"
                        },
                    )
                options = {
                    **(options if isinstance(options, dict) else {}),
                    "seen": seen,
                    "version": int(at_v[2]),
                }
            what = Target("scene", proot, project["slug"], ref=ref)
        t0 = time.perf_counter()
        try:
            studio = cameras.get(f"{project['slug']}/{what.ref.name}") if what.ref else None
            done = await render_jobs(
                engine(), what, options if isinstance(options, dict) else {}, studio, progress
            )
            if made := done.pop("asset", None):
                done["added"] = await add_render(project["slug"], made, options)
        except SceneError as e:
            return json_reply(422, {"errors": str(e).split("\n")})
        except (AssetError, BadOp) as e:
            return json_reply(422, {"error": f"rendered, but not added as a version: {e}"})
        except LockedError as e:
            return json_reply(409, {"error": f"rendered, but not added as a version: {e}"})
        except RenderInputError as e:
            return json_reply(422, {"error": str(e)})
        except NoBrowserError as e:
            return json_reply(503, {"error": str(e)})
        except Exception as e:  # noqa: BLE001
            return json_reply(
                500,
                {
                    "error": f"the renderer failed: {str(e).splitlines()[0] if str(e) else type(e).__name__}"
                },
            )
        ms = js_round((time.perf_counter() - t0) * 1000)
        if said:
            done = {**done, "warnings": [*said, *(done.get("warnings") or [])]}
        return json_reply(200, {**done, "ms": ms, "browser": engine().which})

    async def measure_route(req: web.BaseRequest) -> Reply:
        """``{ root, target, cwd, a, b? }``: things in a scene measured (render/jobs.py's
        measure_scene), as ``geumul measure`` gives them."""
        try:
            body = json.loads(await read_body(req))
        except BadRequest as e:
            return json_reply(400, {"error": str(e)})
        except ValueError:
            return json_reply(400, {"error": "the body isn't JSON"})
        b = body if isinstance(body, dict) else {}
        root_, target, cwd, a, other = (
            b.get("root"),
            b.get("target"),
            b.get("cwd"),
            b.get("a"),
            b.get("b"),
        )
        if (
            not isinstance(root_, str)
            or not isinstance(target, str)
            or not isinstance(cwd, str)
            or not isinstance(a, str)
            or not (other is None or isinstance(other, str))
        ):
            return json_reply(400, {"error": "send { root, target, cwd, a, b? }"})
        project = unlisted_project(root_)
        if not project:
            return json_reply(
                422, {"error": f"{root_} isn't in a project (no git repository above it)"}
            )
        proot = Path(project["path"])
        ref = resolve_scene(proot, target, Path(cwd))
        if not ref:
            return json_reply(422, {"error": f'no scene "{target}" in {project["slug"]}'})
        t0 = time.perf_counter()
        try:
            done = await measure_scene(
                engine(), Target("scene", proot, project["slug"], ref=ref), a, other
            )
        except SceneError as e:
            return json_reply(422, {"errors": str(e).split("\n")})
        except RenderInputError as e:
            return json_reply(422, {"error": str(e)})
        except NoBrowserError as e:
            return json_reply(503, {"error": str(e)})
        except Exception as e:  # noqa: BLE001
            return json_reply(500, {"error": f"the measure failed: {str(e).splitlines()[0] if str(e) else type(e).__name__}"})  # fmt: skip
        return json_reply(
            200,
            {
                "scene": ref.name,
                "file": ref.rel,
                **done,
                "ms": js_round((time.perf_counter() - t0) * 1000),
                "browser": engine().which,
            },
        )

    async def layout_route(req: web.BaseRequest) -> Reply:
        """``{ root, target, cwd, layout }``: which of a layout's copies fit (render/jobs.py's
        fit_layout), for ``geumul layout``."""
        try:
            body = json.loads(await read_body(req))
        except BadRequest as e:
            return json_reply(400, {"error": str(e)})
        except ValueError:
            return json_reply(400, {"error": "the body isn't JSON"})
        b = body if isinstance(body, dict) else {}
        root_, target, cwd, name = b.get("root"), b.get("target"), b.get("cwd"), b.get("layout")
        if (
            not isinstance(root_, str)
            or not isinstance(target, str)
            or not isinstance(cwd, str)
            or not isinstance(name, str)
        ):
            return json_reply(400, {"error": "send { root, target, cwd, layout }"})
        project = unlisted_project(root_)
        if not project:
            return json_reply(
                422, {"error": f"{root_} isn't in a project (no git repository above it)"}
            )
        proot = Path(project["path"])
        ref = resolve_scene(proot, target, Path(cwd))
        if not ref:
            return json_reply(422, {"error": f'no scene "{target}" in {project["slug"]}'})
        t0 = time.perf_counter()
        try:
            done = await fit_layout(
                engine(), Target("scene", proot, project["slug"], ref=ref), name
            )
        except SceneError as e:
            return json_reply(422, {"errors": str(e).split("\n")})
        except RenderInputError as e:
            return json_reply(422, {"error": str(e)})
        except NoBrowserError as e:
            return json_reply(503, {"error": str(e)})
        except Exception as e:  # noqa: BLE001
            first = str(e).splitlines()[0] if str(e) else type(e).__name__
            return json_reply(500, {"error": f"trying the layout failed: {first}"})
        ms = js_round((time.perf_counter() - t0) * 1000)
        return json_reply(200, {**done, "ms": ms, "browser": engine().which})

    async def test_route(req: web.BaseRequest) -> Reply:
        """``{ root, target, cwd, check?, fresh? }``: a scene's checks (render/jobs.py's
        test_scene), as ``geumul test --json`` prints them."""
        try:
            body = json.loads(await read_body(req))
        except BadRequest as e:
            return json_reply(400, {"error": str(e)})
        except ValueError:
            return json_reply(400, {"error": "the body isn't JSON"})
        b = body if isinstance(body, dict) else {}
        root_, target, cwd = b.get("root"), b.get("target"), b.get("cwd")
        only, fresh = b.get("check"), b.get("fresh", False)
        if not isinstance(root_, str) or not isinstance(target, str) or not isinstance(cwd, str):
            return json_reply(400, {"error": "send { root, target, cwd, check?, fresh? }"})
        if only is not None and not isinstance(only, str):
            return json_reply(400, {"error": "check is a check's name"})
        project = unlisted_project(root_)
        if not project:
            return json_reply(
                422, {"error": f"{root_} isn't in a project (no git repository above it)"}
            )
        proot = Path(project["path"])
        ref = resolve_scene(proot, target, Path(cwd))
        if not ref:
            return json_reply(422, {"error": f'no scene "{target}" in {project["slug"]}'})
        t0 = time.perf_counter()
        try:
            done = await test_scene(
                engine(),
                Target("scene", proot, project["slug"], ref=ref),
                only=only,
                fresh=fresh is True,
            )
        except SceneError as e:
            return json_reply(422, {"errors": str(e).split("\n")})
        except RenderInputError as e:
            return json_reply(422, {"error": str(e)})
        except NoBrowserError as e:
            return json_reply(503, {"error": str(e)})
        except Exception as e:  # noqa: BLE001
            return json_reply(
                500,
                {
                    "error": f"the test failed: {str(e).splitlines()[0] if str(e) else type(e).__name__}"
                },
            )
        return json_reply(
            200,
            {
                "scene": ref.name,
                "file": ref.rel,
                **done,
                "ms": js_round((time.perf_counter() - t0) * 1000),
                "browser": engine().which,
            },
        )

    async def export_scene_route(req: web.BaseRequest) -> Reply:
        """``{ root, target, cwd, variant? }``: a scene as one GLB, from the studio's own scene
        in the render page (render/jobs.py's export_scene_glb): { glb (base64), leftOut, … }."""
        try:
            body = json.loads(await read_body(req))
        except BadRequest as e:
            return json_reply(400, {"error": str(e)})
        except ValueError:
            return json_reply(400, {"error": "the body isn't JSON"})
        b = body if isinstance(body, dict) else {}
        root_, target, cwd, variant = b.get("root"), b.get("target"), b.get("cwd"), b.get("variant")
        if not isinstance(root_, str) or not isinstance(target, str) or not isinstance(cwd, str):
            return json_reply(400, {"error": "send { root, target, cwd, variant? }"})
        if variant is not None and not isinstance(variant, str):
            return json_reply(400, {"error": "variant is a variant's name"})
        project = unlisted_project(root_)
        if not project:
            return json_reply(
                422, {"error": f"{root_} isn't in a project (no git repository above it)"}
            )
        proot = Path(project["path"])
        ref = resolve_scene(proot, target, Path(cwd))
        if not ref:
            return json_reply(422, {"error": f'no scene "{target}" in {project["slug"]}'})
        t0 = time.perf_counter()
        try:
            done = await export_scene_glb(
                engine(), Target("scene", proot, project["slug"], ref=ref), variant
            )
        except SceneError as e:
            return json_reply(422, {"errors": str(e).split("\n")})
        except RenderInputError as e:
            return json_reply(422, {"error": str(e)})
        except NoBrowserError as e:
            return json_reply(503, {"error": str(e)})
        except Exception as e:  # noqa: BLE001
            return json_reply(
                500,
                {
                    "error": f"the export failed: {str(e).splitlines()[0] if str(e) else type(e).__name__}"
                },
            )
        glb = done.pop("glb")
        return json_reply(
            200,
            {
                **done,
                "glb": base64.b64encode(glb).decode("ascii"),
                "file": ref.rel,
                "ms": js_round((time.perf_counter() - t0) * 1000),
                "browser": engine().which,
            },
        )

    async def add_render(
        slug: str, made: dict[str, Any], options: dict[str, Any]
    ) -> dict[str, Any]:
        """A shot's video, added as the next version of its asset (renders/<scene>/<shot>.mp4),
        as toolkit adds its results: the note says the change it was made at; the thread, if
        it was made from one. The library hears of it at once."""
        store = assets.store_for(slug)
        if store is None:
            raise AssetError(f'no project "{slug}"')
        body: dict[str, Any] = {
            "files": [made["file"]],
            "note": options.get("note") or made["note"],
            "tags": [],
        }
        if isinstance(options.get("thread"), dict):
            body["thread"] = options["thread"]
        result, ids = await asyncio.to_thread(perform, store, "add", body, options["by"])
        if ids:
            assets.push(slug, ids)
        a = result["assets"][0]
        return {
            "id": a["id"],
            "path": a["path"],
            "v": a["v"],
            "result": a["result"],
            "note": body["note"],
        }

    async def serve_project_file(
        req: web.BaseRequest, slug_part: str, rel_part: str
    ) -> web.StreamResponse | Reply:
        try:
            slug, rel = decode_uri_component(slug_part), decode_uri_component(rel_part)
        except URIError:
            return send(400)
        project = find_project(slug)
        if not project:
            return json_reply(404, {"error": f'no project "{slug}"'})
        segments = rel.split("/")
        # Hidden folders (.git, .env) stay hidden; .geumul is where builds land.
        if any(s in ("", ".", "..") or (s.startswith(".") and s != ".geumul") for s in segments):
            return send(403)
        proot = Path(project["path"])
        target = Path(os.path.normpath(os.path.join(proot, *segments)))
        if (
            target.name.lower().endswith(USD_KINDS)
            and inside(proot, target)
            and req.query.get("as") == "usdz"
        ):
            # a USD file, flattened into one USDZ for three.js's USDLoader (assets/display.py)
            if not target.is_file():
                return send(404)
            try:
                target = await asyncio.to_thread(usd_display, proot, target)
            except CantShow as e:
                return json_reply(422, {"error": str(e)})
        if CONVERTED.search(target.name) and inside(proot, target) and req.query.get("as") == "glb":
            # an FBX or USD that no version holds yet, opened in the viewer: its GLB, by its bytes
            if not target.is_file():
                return send(404)
            try:
                target = await asyncio.to_thread(display_file, proot, target)
            except NoBlender as e:
                return json_reply(503, {"error": str(e)})
            except CantShow as e:
                return json_reply(422, {"error": str(e)})
        if is_robot(target.name) and inside(proot, target) and req.query.get("as") == "robot":
            # a robot in the viewer: where the page fetches it, and its meshes' URLs, as a
            # scene's files give them (scene/files.py), since its meshes are files beside it
            if not target.is_file():
                return send(404)
            rel_path = os.path.relpath(target, proot)
            try:
                await asyncio.to_thread(read_robot, target)
            except RobotError as e:
                return json_reply(422, {"error": f"couldn't read it as a robot: {e}"})
            entry = await asyncio.to_thread(file_entry, proot, rel_path, target)
            return json_reply(200, pushed_file(slug, proot, entry))
        if (
            target.name.lower().endswith(".xml")
            and inside(proot, target)
            and req.query.get("as") == "urdf"
        ):
            # a MuJoCo model, for the studio: the URDF of it (scene/mjcf.py), which urdf-loader draws
            if not target.is_file():
                return send(404)
            try:
                text = to_urdf(await asyncio.to_thread(read_robot, target))
            except RobotError as e:
                return json_reply(422, {"error": f"couldn't read it as a robot: {e}"})
            return Reply(
                200,
                {"Content-Type": "application/xml; charset=utf-8", "Cache-Control": "no-cache"},
                text.encode(),
            )
        if os.path.splitext(target)[1].lower() not in PROJECT_FILE_TYPES or not inside(
            proot, target
        ):
            return send(403)
        # The page asks with ?v=<mtime>, so a changed file is a new URL.
        return await send_file(req, target, {"Cache-Control": "no-cache"})

    async def serve_static(req: web.BaseRequest, pathname: str) -> web.StreamResponse | Reply:
        if req.method not in ("GET", "HEAD"):
            return Reply(405, {"Allow": "GET, HEAD"})
        try:
            rel = decode_uri_component(pathname)
        except URIError:
            return send(400)
        file = Path(os.path.normpath(str(root) + os.sep + rel.lstrip("/")))
        # Never serve anything outside the web app's folder.
        if file != root and not str(file).startswith(str(root) + os.sep):
            return send(403)
        # A path with no extension is a page in the app: hand it the app, and let
        # the router decide. A missing file with an extension is a real 404.
        target = index if os.path.splitext(file)[1] == "" else file
        # Vite fingerprints everything under assets/; the page itself must not stick.
        cache = "public, max-age=31536000, immutable" if rel.startswith("/assets/") else "no-cache"
        return await send_file(req, target, {"Cache-Control": cache})

    # The live socket: hello, then what the page asks to watch.
    async def live(req: web.BaseRequest) -> web.StreamResponse:
        ws = web.WebSocketResponse(heartbeat=ping_s, autoping=True)
        await ws.prepare(req)
        sockets.add(ws)
        touch()
        unwatch: list[Callable[[], None] | None] = [None, None, None]  # scene, assets, room
        # Pushes come from plain calls (the hub, the asset poll): queued, and sent in order.
        outbox: asyncio.Queue[str] = asyncio.Queue()

        async def writer() -> None:
            while True:
                text = await outbox.get()
                with contextlib.suppress(Exception):
                    await ws.send_str(text)

        sender = asyncio.get_running_loop().create_task(writer())

        def send_json(m: dict[str, Any]) -> None:
            if not ws.closed:
                outbox.put_nowait(stringify(m))

        def drop(i: int) -> None:
            off, unwatch[i] = unwatch[i], None
            if off:
                off()

        send_json({"type": "hello", "version": version})
        # Every page hears when the project list changes: a command run anywhere adds to it.
        unlist = project_list.watch(send_json)
        try:
            async for msg in ws:
                if msg.type != WSMsgType.TEXT:
                    continue
                try:
                    m = json.loads(msg.data)
                except ValueError:
                    continue
                if not isinstance(m, dict):
                    continue
                kind, project, scene = m.get("type"), m.get("project"), m.get("scene")
                if kind == "watch" and isinstance(project, str) and isinstance(scene, str):
                    drop(0)  # one scene per page: a new watch replaces the last
                    try:
                        unwatch[0] = hub.subscribe(project, scene, send_json)
                    except Exception as e:  # noqa: BLE001
                        send_json(
                            {
                                "type": "scene-missing",
                                "project": project,
                                "scene": scene,
                                "error": str(e),
                            }
                        )
                elif kind == "camera" and isinstance(project, str) and isinstance(scene, str):
                    if cam := parse_camera(m):
                        cameras[f"{project}/{scene}"] = cam
                elif kind == "unwatch":
                    drop(0)
                elif kind == "watch-assets" and (
                    isinstance(project, str)
                    or m.get("projects") == "*"
                    or isinstance(m.get("projects"), list)
                ):
                    drop(1)
                    projects = m.get("projects")
                    asked = (
                        ["*"]
                        if projects == "*"
                        else projects
                        if isinstance(projects, list)
                        else [project]
                    )
                    offs = [assets.watch(s, send_json) for s in asked if isinstance(s, str)]

                    def off_all(offs: list[Callable[[], None]] = offs) -> None:
                        for off in offs:
                            off()

                    unwatch[1] = off_all
                elif kind == "unwatch-assets":
                    drop(1)
                elif kind == "watch-room" and isinstance(m.get("room"), str) and m["room"]:
                    # who is working there: one room per page, as the thread panel shows one
                    drop(2)
                    unwatch[2] = working.watch(m["room"], send_json)
                elif kind == "unwatch-room":
                    drop(2)
        finally:
            unlist()
            drop(0)
            drop(1)
            drop(2)
            sockets.discard(ws)
            sender.cancel()
        return ws

    server = web.Server(handler, handler_cancellation=True)
    runner = web.ServerRunner(server, handle_signals=False)
    await runner.setup()
    # SO_REUSEADDR, as Node sets it: a server stopped a moment ago leaves its
    # connections in TIME_WAIT, which would refuse the next one this port for a
    # minute. Not SO_REUSEPORT, which would let two servers share the port.
    site = web.TCPSite(runner, HOST, port, reuse_address=True, reuse_port=False)
    await site.start()
    bound["port"] = runner.addresses[0][1]
    assets.start()
    project_list.start()
    touch()

    async def close_sockets() -> None:
        for ws in list(sockets):
            with contextlib.suppress(Exception):
                await ws.close()

    async def close_engine() -> None:
        if "engine" in held:
            await held["engine"].close()

    def stop_timers() -> None:
        if idle["timer"]:
            idle["timer"].cancel()
        feeds.close()
        hub.close()
        assets.close()
        project_list.close()

    return AppServer(
        f"http://{HOST}:{bound['port']}/",
        bound["port"],
        runner,
        [stop_timers, close_sockets, working.close],
    )
