# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""The routes an agent's CLI works through: on this machine, or from another
machine over a link (an SSH forward that puts this geumul on the agent's
127.0.0.1, with ``geumul --remote <name>``). app.py answers them for the CLI,
and the app's own page only for the two POSTs in PAGE_POSTS (the model page's
Make a scene and Render a sheet); another site never gets here.

  GET  /api/hello                                      { name, version, home, by, projects: [{ slug, name, scenes }] }
  GET  /api/projects/:slug/scenes/:scene/file          the scene file's text, by name only
  GET  /api/projects/:slug/scenes/:scene/changes       { path, changes }: its change log
  GET  /api/projects/:slug/scenes/:scene/camera        { camera: { position, target, fov } }: the studio's, while it shows the scene
  POST /api/projects/:slug/scenes/:scene/set           { edits }, as the studio sends them
  POST /api/projects/:slug/scenes                      { name, from? }: a new scene, from a model in the project
  POST /api/projects/:slug/upload?path=&note=&tag=     a file's bytes, written at path and added as an asset
  POST /api/projects/:slug/render                      { target, options }: renders here; the PNGs come back by …/files

The agent says who it is in X-Geumul-Agent (GEUMUL_AGENT, or its Mycelium
handle), and its changes are signed ``agent:<name>``. Nothing checks the name:
whoever can reach this geumul is someone the person linked, the same trust they
give them for Mycelium. Every path stays inside its project: names, not paths,
for scenes; no ``..``, no hidden folders such as .git, and no write that a
linked folder would take outside.
"""

from __future__ import annotations

import json
import os
import re
from collections.abc import Awaitable, Callable
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs

from aiohttp import web

from geumul.assets.derived import MODEL, ROBOT
from geumul.assets.log import thread_of
from geumul.assets.ops import BadOp, perform
from geumul.assets.store import AssetError, AssetStore
from geumul.exceptions import UsageError
from geumul.home import AGENT_HEADER, AGENT_NAME, home_id, read_registry
from geumul.lock import LockedError
from geumul.scene.files import inside, read_log, resolve_scene
from geumul.server.base import URIError, decode_uri_component
from geumul.server.http import TYPES, BadRequest, Reply, is_json, json_reply, read_body, send

#: The most one upload may be, unless GEUMUL_MAX_UPLOAD (bytes) says otherwise.
MAX_UPLOAD = 500 * 1024 * 1024
#: What an upload may be: an asset file, as `geumul add` takes from a folder.
UPLOAD_FILE = re.compile(
    r"\.(glb|gltf|urdf|bin|obj|mtl|fbx|stl|usdz|usd|usda|usdc|blend|png|jpe?g|webp|avif|gif|exr|hdr|tga|tiff?|ktx2|dds|mp4|mov|webm|m4v)$",
    re.I,
)

_PROJECT = re.compile(r"^/api/projects/([^/]+)(/.*)?$")
#: The routes the app's page asks for as well as the CLI (app.py checks it's our own page).
PAGE_POSTS = ("/scenes", "/render")
_SCENE = re.compile(r"^/scenes/([^/]+)/(file|changes|camera)$")
Render = Callable[[dict[str, Any], str, str, Any], Awaitable[Reply]]


def max_upload() -> int:
    env = os.environ.get("GEUMUL_MAX_UPLOAD", "")
    return int(env) if env.isdigit() else MAX_UPLOAD


def signed_by(req: web.BaseRequest) -> str:
    """Who the change log says made a change: ``agent:<name>``, or ``agent``."""
    name = req.headers.get(AGENT_HEADER, "").strip().lower()
    return f"agent:{name}" if AGENT_NAME.fullmatch(name) else "agent"


class AgentRoutes:
    def __init__(
        self,
        *,
        assets: Any,
        render: Render,
        version: str | None,
        cameras: dict[str, dict[str, Any]] | None = None,
    ) -> None:
        self.assets = assets
        #: The studio's camera on each scene it has open, "<slug>/<scene>": in metres.
        self.cameras = cameras if cameras is not None else {}
        self.render = render
        self.version = version

    def for_page(self, req: web.BaseRequest, pathname: str) -> bool:
        """Whether the app's own page may ask this too: a new scene, or a render."""
        m = _PROJECT.match(pathname)
        return req.method == "POST" and bool(m) and (m.group(2) or "") in PAGE_POSTS

    async def route(
        self, req: web.BaseRequest, pathname: str, search: str
    ) -> web.StreamResponse | Reply | None:
        """The answer, or None for a route that isn't one of these."""
        by = signed_by(req)
        get = req.method in ("GET", "HEAD")
        if pathname == "/api/hello" and get:
            return json_reply(200, self.hello(by))
        m = _PROJECT.match(pathname)
        if not m:
            return None
        rest = m.group(2) or ""
        s = _SCENE.match(rest)
        known = (s and get) or (req.method == "POST" and rest in ("/scenes", "/upload", "/render"))
        if not known:
            return None
        try:
            slug = decode_uri_component(m.group(1))
        except URIError:
            return send(400)
        project = next((p for p in read_registry() if p["slug"] == slug), None)
        if not project:
            return json_reply(404, {"error": f'no project "{slug}"'})
        root = Path(project["path"])
        try:
            return await self.project_route(req, s, rest, slug, project, root, search, by)
        except BadRequest as e:
            return json_reply(400, {"error": str(e)})

    def hello(self, by: str) -> dict[str, Any]:
        from geumul.scene.files import find_scenes

        return {
            "name": "geumul",
            "version": self.version,
            "home": home_id(),
            "by": by,
            "projects": [
                {
                    "slug": p["slug"],
                    "name": p["name"],
                    "scenes": [s.name for s in find_scenes(Path(p["path"]))]
                    if Path(p["path"]).is_dir()
                    else [],
                }
                for p in read_registry()
            ],
        }

    async def project_route(
        self,
        req: web.BaseRequest,
        s: re.Match[str] | None,
        rest: str,
        slug: str,
        project: dict[str, Any],
        root: Path,
        search: str,
        by: str,
    ) -> Reply:
        if s:
            try:
                name = decode_uri_component(s.group(1))
            except URIError:
                return send(400)
            ref = resolve_scene(root, name, root)
            # By name only: a path, even one inside the project, isn't a scene's name here.
            if not ref or "/" in name or "\\" in name or name.startswith("."):
                return json_reply(404, {"error": f'no scene "{name}" in {slug}'})
            if s.group(2) == "file":
                try:
                    text = ref.file.read_text(encoding="utf-8")
                except OSError as e:
                    return json_reply(404, {"error": str(e)})
                return Reply(
                    200, {"Content-Type": TYPES[".txt"], "Cache-Control": "no-store"}, text.encode()
                )
            if s.group(2) == "camera":
                cam = self.cameras.get(f"{slug}/{ref.name}")
                if not cam:
                    return json_reply(404, {"error": f"the studio isn't showing {ref.name}; open it there, then ask again"})  # fmt: skip
                return json_reply(200, {"camera": cam})
            return json_reply(200, {"path": ref.rel, "changes": read_log(root, ref)})
        if rest == "/scenes" and req.method == "POST":
            return await self.new_scene(req, root, by)
        if rest == "/upload" and req.method == "POST":
            return await self.upload(req, slug, root, search, by)
        if rest == "/render" and req.method == "POST":
            if not is_json(req):
                return json_reply(415, {"error": "send JSON"})
            body = _json(await read_body(req))
            target, options = body.get("target"), body.get("options")
            if not isinstance(target, str) or not isinstance(options, dict):
                return json_reply(400, {"error": "send { target, options }"})
            if (MODEL.search(target) or ROBOT.search(target)) and not _rel_ok(target):
                return json_reply(422, {"error": f"{target} isn't a path inside the project"})
            done = await self.render(project, target, str(root), options)
            if done.status != 200:
                return done
            # Where the pictures are, from the project's top: the caller downloads them by …/files.
            body = json.loads(done.body)
            body["paths"] = [
                os.path.relpath(p, root).replace(os.sep, "/") for p in body.get("paths") or []
            ]
            return json_reply(200, body)
        return json_reply(404, {"error": f"no route {req.method} {rest}"})

    async def new_scene(self, req: web.BaseRequest, root: Path, by: str) -> Reply:
        from geumul.commands.scenes import create_scene

        if not is_json(req):
            return json_reply(415, {"error": "send JSON"})
        body = _json(await read_body(req))
        name, model = body.get("name"), body.get("from")
        if not isinstance(name, str) or (model is not None and not isinstance(model, str)):
            return json_reply(400, {"error": "send { name, from? }"})
        if model is not None and not _rel_ok(model):
            return json_reply(422, {"error": f"{model} isn't a path inside the project"})
        if not _really_inside(root, root / "scenes" / "x.scene.json"):
            return json_reply(422, {"error": "this project's scenes folder is outside it"})
        try:
            file = create_scene(
                root,
                name,
                None if model is None else os.path.join(root, *model.split("/")),
                model,
                by,
                thread_of(body.get("thread")),
            )
        except UsageError as e:
            return json_reply(422, {"error": str(e)})
        return json_reply(
            200, {"path": os.path.relpath(file, root).replace(os.sep, "/"), "name": name}
        )

    async def upload(
        self, req: web.BaseRequest, slug: str, root: Path, search: str, by: str
    ) -> Reply:
        q = parse_qs(search[1:])
        rel = (q.get("path") or [""])[0]
        if not _rel_ok(rel) or not UPLOAD_FILE.search(rel):
            return json_reply(
                400, {"error": f'"{rel}" isn\'t a model, picture or video path inside the project'}
            )
        target = Path(os.path.normpath(os.path.join(root, *rel.split("/"))))
        if not inside(root, target) or not _really_inside(root, target):
            return json_reply(400, {"error": f"{rel} is outside the project"})
        store = AssetStore(root)
        if target.exists():
            # A new version of an asset is fine; a file the project doesn't keep versions of isn't ours to overwrite.
            try:
                store.resolve(rel)
            except AssetError:
                return json_reply(
                    409, {"error": f"{rel} is there and isn't an asset; upload to another path"}
                )
        limit = max_upload()
        length = req.content_length
        if length is not None and length > limit:
            return json_reply(413, {"error": f"uploads may be {limit // (1024 * 1024)} MB at most"})
        target.parent.mkdir(parents=True, exist_ok=True)
        tmp = target.with_name(f".{target.name}.{os.getpid()}.upload")
        n = 0
        try:
            with open(tmp, "wb") as f:
                async for chunk in req.content.iter_chunked(256 * 1024):
                    n += len(chunk)
                    if n > limit:
                        raise BadRequest(f"uploads may be {limit // (1024 * 1024)} MB at most")
                    f.write(chunk)
            tmp.replace(target)
        except BadRequest as e:
            tmp.unlink(missing_ok=True)
            return json_reply(413, {"error": str(e)})
        except BaseException:
            tmp.unlink(missing_ok=True)
            raise
        note = (q.get("note") or [None])[0]
        tags = q.get("tag") or []
        # meta=key=value (again for more; key= takes it off), and the thread: room=, task=
        meta = {k: v or None for k, _, v in (m.partition("=") for m in q.get("meta") or [])}
        room, task = (q.get("room") or [None])[0], (q.get("task") or [None])[0]
        body: dict[str, Any] = {"files": [str(target)], "note": note, "tags": tags}
        if meta:
            body["meta"] = meta
        if room:
            body["thread"] = {"room": room, **({"task": task} if task else {})}
        try:
            result, ids = perform(store, "add", body, by)
        except (BadOp, AssetError) as e:
            return json_reply(422, {"error": str(e)})
        except LockedError as e:
            return json_reply(409, {"error": str(e)})
        self.assets.push(slug, ids)
        return json_reply(200, result)


def _really_inside(root: Path, target: Path) -> bool:
    """Where a write would really land is inside the project: the nearest folder
    of ``target`` that exists, with links followed, is the project's or under it.
    (A link to a folder outside would take a new file out of the project.)"""
    here = target.parent
    while not here.exists() and here != here.parent:
        here = here.parent
    real, top = os.path.realpath(here), os.path.realpath(root)
    return real == top or real.startswith(top + os.sep)


def _rel_ok(rel: str) -> bool:
    """A path from the project's top, with no way out of it and nothing hidden."""
    if not rel or rel.startswith("/") or "\\" in rel or "\x00" in rel:
        return False
    return all(s not in ("", ".", "..") and not s.startswith(".") for s in rel.split("/"))


def _json(text: str) -> dict[str, Any]:
    try:
        parsed = json.loads(text)
    except ValueError:
        raise BadRequest("the body isn't JSON") from None
    return parsed if isinstance(parsed, dict) else {}
