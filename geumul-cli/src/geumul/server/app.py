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
  GET  /api/projects/:slug/scenes/:scene      the scene as the page gets it (ScenePush)
  GET  /api/projects/:slug/scenes/:scene/thumb  { src, size }: the scene's picture, drawn once per state of
                                               its file and the files it names, and its size in metres
  POST /api/projects/:slug/scenes/:scene/set  { edits: [{ path, value } | { path, remove: true }] }: as the person from the app,
                                              as the agent from the CLI; the server is the one writer
  GET  /api/projects/:slug/files/<path>       a GLB, texture, HDRI or video from the project
  …/assets, …/objects, …/thumbs               see assets.py
  GET  /api/theme                             ~/.mycelium/theme.json, or 204
  GET  /api/projects/:slug/activity           the project's record, newest first (see activity.py)
  POST /api/render                            `geumul render`'s work
  WS   /api/live                              hello; watch / camera / unwatch / watch-assets / unwatch-assets;
                                              projects, to every page, when the list changes (see projects.py)
  GET  /api/mycelium/rooms, /threads?ref=     the rooms window's, asked of the mycelium CLI (see mycelium.py)
  POST /api/mycelium/post                     posts as the person: from the app's own page only
  GET  /api/share                             { open, url, projects, keys }: the shared door (see door.py)
  POST /api/share                             { projects, address, port? }: opens it (the CLI's `geumul share`)
  POST /api/share/stop                        shuts it (the CLI, or the studio's Stop)

Any web page can send requests to 127.0.0.1, so the server checks who is
asking: the Host header must name this server (stops DNS rebinding), a
WebSocket must come from the app's own origin, and a write from that origin or
from none (the CLI: a browser always sends one).
"""

from __future__ import annotations

import asyncio
import contextlib
import json
import math
import os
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
    MODEL,
    model_stats,
    scene_thumb_key,
    scene_thumb_meta_path,
    scene_thumb_path,
    strip_clip,
    strip_path,
    thumb_path,
    write_derived,
)
from geumul.home import (
    FolderRefused,
    add_example,
    add_folder,
    forget_project,
    list_projects,
    read_registry,
    register_project,
)
from geumul.js import js_round, stringify
from geumul.render.engine import RenderEngine
from geumul.render.jobs import (
    RenderInputError,
    Target,
    render_scene_thumb,
    render_strip,
    render_thumb,
)
from geumul.render.jobs import render as render_jobs
from geumul.scene.edit import Edit, json_parse
from geumul.scene.files import SceneError, inside, load_scene, resolve_scene
from geumul.scene.paths import parse_path
from geumul.server.activity import activity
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
from geumul.server.door import Door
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
from geumul.setup.browser import NoBrowserError
from geumul.setup.layout import package_dir, web_dir
from geumul.share import ShareFileError, is_private, read_keys, url_of

#: A post may carry a snapshot: a PNG as a data URL, a third bigger than the PNG.
POST_LIMIT = MAX_SNAPSHOT * 4 // 3 + 64 * 1024

#: What the page may fetch from a project: what a scene can name, and nothing else.
PROJECT_FILE_TYPES = {
    ".glb",
    ".gltf",
    ".bin",
    ".png",
    ".jpg",
    ".jpeg",
    ".webp",
    ".hdr",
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
_SCENE = re.compile(r"^/api/projects/([^/]+)/scenes/([^/]+)(/set|/thumb)?$")
#: A scene's picture on the Scenes page: 4:3, as the page drew them.
SCENE_THUMB_SIZE = (480, 360)
_ACTIVITY = re.compile(r"^/api/projects/([^/]+)/activity$")
_FILE = re.compile(r"^/api/projects/([^/]+)/files/(.+)$")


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
    project_list = ProjectList()
    picker = picker or Picker()
    example = example or package_dir("example")
    cameras: dict[str, dict[str, Any]] = {}
    sockets: set[web.WebSocketResponse] = set()
    bound = {"port": 0}  # known once listening; the request checks read it

    def host_ok(req: web.BaseRequest) -> bool:
        host = req.headers.get("host", "")
        return host in (f"{HOST}:{bound['port']}", f"localhost:{bound['port']}")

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
    relay = Relay()
    held: dict[str, RenderEngine] = {}

    def engine() -> RenderEngine:
        """The render engine, started when a picture is first wanted."""
        if "engine" not in held:
            held["engine"] = RenderEngine(f"http://{HOST}:{bound['port']}/")
        return held["engine"]

    async def make_derived(slug: str, store: Any, h: str, rel: str, strip: bool) -> bool:
        """A model version's thumbnail or hover strip, rendered and kept by hash."""
        url = f"http://{HOST}:{bound['port']}/api/projects/{encode_uri_component(slug)}/objects/{h}"
        clip = (
            strip_clip((model_stats(store.root, h, rel) or {}).get("clips") or [])
            if rel and MODEL.search(rel)
            else None
        )
        if strip:
            if not clip:
                return False
            _v, webp = await render_strip(
                engine(), hash=h, url=url, size=STRIP_PX, clip=clip["name"], frames=STRIP_FRAMES
            )
            write_derived(strip_path(store.root, h), webp)
            return True
        # An animated model's still is its strip's first frame, framed for every pose, so hovering doesn't jump in scale.
        if clip:
            _v, webp = await render_strip(
                engine(),
                hash=h,
                url=url,
                size=THUMB_PX,
                clip=clip["name"],
                frames=STRIP_FRAMES,
                still=True,
            )
        else:
            webp = await render_thumb(engine(), hash=h, url=url, size=THUMB_PX)
        write_derived(thumb_path(store.root, h), webp)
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
            if sockets or opened["runner"]:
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
        if pathname.startswith("/api/mycelium/"):
            return await mycelium_route(req, route, search)
        if pathname in ("/api/share", "/api/share/stop"):
            return await share_route(req, route)
        if route == "POST /api/render":
            if not local_ok(req):
                return json_reply(403, {"error": "renders are asked for by the geumul CLI only"})
            if not is_json(req):
                return json_reply(415, {"error": "send JSON"})
            return await render_route(req)
        if m := _SCENE.match(pathname):
            r = await scene_route(req, m)
            if r is not None:
                return r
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

    door = Door(
        hub=hub,
        assets=assets,
        render=lambda project, target, cwd, options: run_render(project, target, cwd, options),
        serve_file=lambda req, slug, rel: serve_project_file(req, slug, rel),
        activity=lambda req, slug, search: project_activity(req, slug, search),
        version=version,
        touch=lambda: touch(),
    )
    opened: dict[str, web.ServerRunner | None] = {"runner": None}

    def share_state() -> dict[str, Any]:
        try:
            keys = [k["name"] for k in read_keys()]
            problem = None
        except ShareFileError as e:
            keys, problem = [], str(e)
        on = opened["runner"] is not None
        return {
            "open": on,
            "url": url_of(door.address, door.port) if on else None,
            "projects": door.projects if on else [],
            "keys": keys,
            **({"problem": problem} if problem else {}),
        }

    async def close_door() -> None:
        runner, opened["runner"] = opened["runner"], None
        door.projects = []
        if runner:
            await runner.cleanup()

    async def open_door(address: str, door_port: int, projects: list[str] | str) -> None:
        if opened["runner"] and (door.address, door.port) == (address, door_port):
            door.projects = projects  # the same door, for other projects
            return
        await close_door()
        runner = web.ServerRunner(
            web.Server(door.handle, handler_cancellation=True), handle_signals=False
        )
        await runner.setup()
        try:
            await web.TCPSite(
                runner, address, door_port, reuse_address=True, reuse_port=False
            ).start()
        except OSError:
            await runner.cleanup()
            raise
        door.address, door.port = address, runner.addresses[0][1]
        door.projects = projects
        opened["runner"] = runner

    async def share_route(req: web.BaseRequest, route: str) -> Reply:
        """The door's switch: opened by the CLI only (a page can't open it), shut by the CLI or the studio."""
        if route == "GET /api/share":
            # The studio's own GET carries Sec-Fetch-Site: same-origin and no Origin.
            if not (local_ok(req) or page_ok(req)):
                return json_reply(
                    403, {"error": "the shared door is managed from this machine only"}
                )
            return json_reply(200, share_state())
        if route == "POST /api/share/stop":
            if not local_ok(req):
                return json_reply(
                    403, {"error": "the shared door is managed from this machine only"}
                )
            await close_door()
            return json_reply(200, share_state())
        if route != "POST /api/share":
            return json_reply(404, {"error": f"no route {route}"})
        if not cli_ok(req):
            return json_reply(403, {"error": "`geumul share` opens the door, from this machine"})
        if not is_json(req):
            return json_reply(415, {"error": "send JSON"})
        try:
            body = json.loads(await read_body(req))
        except (BadRequest, ValueError):
            return json_reply(400, {"error": "the body isn't JSON"})
        b = body if isinstance(body, dict) else {}
        address, projects, door_port = b.get("address"), b.get("projects"), b.get("port", port)
        if not isinstance(address, str) or not is_private(address):
            return json_reply(400, {"error": "the door opens on a private address only"})
        if not (
            projects == "*"
            or (
                isinstance(projects, list)
                and projects
                and all(isinstance(p, str) for p in projects)
            )
        ):
            return json_reply(400, {"error": 'send { projects: [slugs] | "*", address }'})
        if (
            not isinstance(door_port, int)
            or isinstance(door_port, bool)
            or not 0 <= door_port <= 65535
        ):
            return json_reply(400, {"error": "port must be a number from 0 to 65535"})
        known = {p["slug"] for p in read_registry()}
        if projects != "*" and (missing := [p for p in projects if p not in known]):
            return json_reply(404, {"error": f'no project "{missing[0]}"'})
        try:
            await open_door(address, door_port, projects)
        except OSError as e:
            return json_reply(
                409, {"error": f"can't listen on {url_of(address, door_port)}: {e.strerror or e}"}
            )
        return json_reply(200, share_state())

    async def project_activity(_req: web.BaseRequest, slug: str, search: str) -> Reply:
        store = assets.store_for(slug)
        if not store:
            return json_reply(404, {"error": f'no project "{slug}"'})
        return json_reply(200, activity(store, slug, search))

    async def mycelium_route(req: web.BaseRequest, route: str, search: str) -> Reply:
        """The rooms window and the composer: the app's own page only, as it posts as the person."""
        if route not in (
            "GET /api/mycelium/rooms",
            "GET /api/mycelium/threads",
            "POST /api/mycelium/post",
        ):
            return json_reply(404, {"error": f"no route {route}"})
        if not page_ok(req):
            return json_reply(403, {"error": "Mycelium is reached from the geumul app only"})
        try:
            if route == "GET /api/mycelium/rooms":
                return json_reply(200, await relay.rooms())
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
            return json_reply(200, await relay.post(body))
        except RelayError as e:
            return json_reply(e.status, {"error": str(e)})

    async def scene_route(req: web.BaseRequest, m: re.Match[str]) -> Reply | None:
        try:
            slug, name = decode_uri_component(m.group(1)), decode_uri_component(m.group(2))
        except URIError as e:
            return json_reply(500, {"error": str(e)})
        try:
            if not m.group(3) and req.method == "GET":
                return json_reply(200, hub.snapshot(slug, name))
            if m.group(3) == "/thumb" and req.method == "GET":
                return json_reply(200, await scene_thumb(slug, name))
            if m.group(3) and req.method == "POST":
                # The studio (the person) or the CLI (an agent's `geumul set`): never another site.
                if not local_ok(req):
                    return json_reply(403, {"error": "writes come from the geumul app or CLI only"})
                if not is_json(req):
                    return json_reply(415, {"error": "send JSON"})
                edits = parse_edits(await read_body(req))
                try:
                    return json_reply(
                        200, hub.write(slug, name, edits, "agent" if cli_ok(req) else "julia")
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

    async def render_route(req: web.BaseRequest) -> Reply:
        """``{ root, target, cwd, options }``: the project's folder, the scene or
        model to render, the folder `geumul render` ran in, and its flags."""
        try:
            body = json.loads(await read_body(req))
        except BadRequest as e:
            return json_reply(400, {"error": str(e)})
        except ValueError:
            return json_reply(400, {"error": "the body isn't JSON"})
        b = body if isinstance(body, dict) else {}
        root_, target, cwd, options = b.get("root"), b.get("target"), b.get("cwd"), b.get("options")
        if (
            not isinstance(root_, str)
            or not isinstance(target, str)
            or not isinstance(cwd, str)
            or not _truthy(options)
        ):
            return json_reply(400, {"error": "send { root, target, cwd, options }"})
        project = register_project(root_)
        if not project:
            return json_reply(
                422, {"error": f"{root_} isn't in a project (no git repository above it)"}
            )
        return await run_render(project, target, cwd, options)

    async def run_render(project: dict[str, Any], target: str, cwd: str, options: Any) -> Reply:
        """Renders ``target`` (a scene's name or file, or a model) in ``project``, for `geumul render` or the shared door."""
        proot = Path(project["path"])
        if re.search(r"\.(glb|gltf)$", target, re.I):
            file = Path(os.path.abspath(os.path.join(cwd, target)))
            if not inside(proot, file):
                return json_reply(
                    422, {"error": f"{target} is outside the project; copy it in first"}
                )
            if not file.exists():
                return json_reply(422, {"error": f"no such file {target}"})
            what = Target("model", proot, project["slug"], file=file)
        else:
            ref = resolve_scene(proot, target, Path(cwd))
            if not ref:
                return json_reply(422, {"error": f'no scene "{target}" in {project["slug"]}'})
            what = Target("scene", proot, project["slug"], ref=ref)
        t0 = time.perf_counter()
        try:
            studio = cameras.get(f"{project['slug']}/{what.ref.name}") if what.ref else None
            done = await render_jobs(
                engine(), what, options if isinstance(options, dict) else {}, studio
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
                    "error": f"the renderer failed: {str(e).splitlines()[0] if str(e) else type(e).__name__}"
                },
            )
        ms = js_round((time.perf_counter() - t0) * 1000)
        return json_reply(200, {**done, "ms": ms, "browser": engine().which})

    async def serve_project_file(
        req: web.BaseRequest, slug_part: str, rel_part: str
    ) -> web.StreamResponse | Reply:
        try:
            slug, rel = decode_uri_component(slug_part), decode_uri_component(rel_part)
        except URIError:
            return send(400)
        project = next((p for p in read_registry() if p["slug"] == slug), None)
        if not project:
            return json_reply(404, {"error": f'no project "{slug}"'})
        segments = rel.split("/")
        # Hidden folders (.git, .env) stay hidden; .geumul is where builds land.
        if any(s in ("", ".", "..") or (s.startswith(".") and s != ".geumul") for s in segments):
            return send(403)
        proot = Path(project["path"])
        target = Path(os.path.normpath(os.path.join(proot, *segments)))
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
        unwatch: list[Callable[[], None] | None] = [None, None]  # scene, assets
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
        finally:
            unlist()
            drop(0)
            drop(1)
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

    async def close_shared() -> None:
        await close_door()

    async def close_engine() -> None:
        if "engine" in held:
            await held["engine"].close()

    def stop_timers() -> None:
        if idle["timer"]:
            idle["timer"].cancel()
        hub.close()
        assets.close()
        project_list.close()

    return AppServer(
        f"http://{HOST}:{bound['port']}/",
        bound["port"],
        runner,
        [stop_timers, close_sockets, close_shared],
    )
