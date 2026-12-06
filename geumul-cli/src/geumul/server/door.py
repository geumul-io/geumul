# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""The shared door: a second listener ``geumul share`` opens on a private
address, so agents on other machines can work on this person's projects, live
in their studio. app.py runs it; share.py has its keys and addresses.

Every request needs ``Authorization: Bearer <key>``, and the key's name is who
the change log says made the change (``agent:<name>``): the caller can't claim
another. It is never a browser's: a request with an Origin or a Sec-Fetch-Site
is refused, the Host must be the door's own address, and there is no web app
here, only these routes, and only for the shared projects:

  GET  /api/share/hello                                { name, version, by, projects: [{ slug, name, scenes }] }
  GET  /api/projects/:slug/scenes/:scene/file          the scene file's text, by name only
  GET  /api/projects/:slug/scenes/:scene/changes       { path, changes }: its change log
  POST /api/projects/:slug/scenes/:scene/set           { edits }, as for the studio and the CLI
  POST /api/projects/:slug/scenes                      { name, from? }: a new scene, from a model in the project
  POST /api/projects/:slug/upload?path=&note=&tag=     a file's bytes, written at path and added as an asset
  POST /api/projects/:slug/render                      { target, options }: renders here; the PNGs come back by …/files
  GET  /api/projects/:slug/files/<path>                a GLB, picture or render from the project
  GET  …/assets, …/objects, …/thumbs, …/activity        reads, as the studio has them

Installing, settings, the project list, Mycelium, the folder picker and every
other route stay local: only the routes in ALLOWED answer here, and any other is
a 404, so a route added to the local server never comes through by default.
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

from geumul.assets.ops import BadOp, perform
from geumul.assets.store import AssetError, AssetStore
from geumul.exceptions import UsageError
from geumul.home import read_registry
from geumul.lock import LockedError
from geumul.scene.files import SceneError, inside, read_log, resolve_scene
from geumul.server.base import URIError, decode_uri_component
from geumul.server.http import TYPES, BadRequest, Reply, is_json, json_reply, read_body, send
from geumul.share import Fails, ShareFileError, key_name

#: The most one upload may be, unless GEUMUL_SHARE_MAX_UPLOAD (bytes) says otherwise.
MAX_UPLOAD = 500 * 1024 * 1024
#: What an upload may be: an asset file, as `geumul add` takes from a folder.
UPLOAD_FILE = re.compile(
    r"\.(glb|gltf|bin|obj|mtl|fbx|stl|usdz|usd|usda|usdc|blend|png|jpe?g|webp|avif|gif|exr|hdr|tga|tiff?|ktx2|dds|mp4|mov|webm|m4v)$",
    re.I,
)

#: Every route the door answers, and nothing else: any other is a 404 here, whatever
#: the local server has. A route added to the local server never comes through by
#: default (tests/test_share.py walks them all).
ALLOWED: tuple[tuple[str, re.Pattern[str]], ...] = tuple(
    (method, re.compile(pattern))
    for method, pattern in (
        ("GET", r"^/api/share/hello$"),
        ("GET", r"^/api/projects/[^/]+/scenes/[^/]+/(file|changes)$"),
        ("POST", r"^/api/projects/[^/]+/scenes/[^/]+/set$"),
        ("POST", r"^/api/projects/[^/]+/scenes$"),
        ("POST", r"^/api/projects/[^/]+/upload$"),
        ("POST", r"^/api/projects/[^/]+/render$"),
        ("GET", r"^/api/projects/[^/]+/files/.+$"),
        ("GET", r"^/api/projects/[^/]+/assets$"),
        ("GET", r"^/api/projects/[^/]+/assets/[^/]+/versions$"),
        ("GET", r"^/api/projects/[^/]+/assets/[^/]+/v/\d+$"),
        ("GET", r"^/api/projects/[^/]+/objects/[^/]+$"),
        ("GET", r"^/api/projects/[^/]+/thumbs/[^/]+$"),
        ("GET", r"^/api/projects/[^/]+/activity$"),
    )
)
NOT_HERE = "no such route through a shared door"


def allowed(method: str, pathname: str) -> bool:
    m = "GET" if method == "HEAD" else method
    return any(m == am and rx.match(pathname) for am, rx in ALLOWED)


_PROJECT = re.compile(r"^/api/projects/([^/]+)(/.*)?$")
_SCENE = re.compile(r"^/scenes/([^/]+)/(file|changes|set)$")
_READS = re.compile(r"^/(assets|objects|thumbs)(/.*)?$|^/activity$")

Render = Callable[[dict[str, Any], str, str, Any], Awaitable[Reply]]
FileServe = Callable[[web.BaseRequest, str, str], Awaitable[web.StreamResponse | Reply]]
Route = Callable[[web.BaseRequest, str, str], Awaitable[web.StreamResponse | Reply]]


def max_upload() -> int:
    env = os.environ.get("GEUMUL_SHARE_MAX_UPLOAD", "")
    return int(env) if env.isdigit() else MAX_UPLOAD


class Door:
    """What the door is open for, and its request handler."""

    def __init__(
        self,
        *,
        hub: Any,
        assets: Any,
        render: Render,
        serve_file: FileServe,
        activity: Route,
        version: str | None,
        touch: Callable[[], None],
    ) -> None:
        self.hub = hub
        self.assets = assets
        self.render = render
        self.serve_file = serve_file
        self.activity = activity
        self.version = version
        self.touch = touch
        self.address = ""
        self.port = 0
        #: The shared projects' slugs, or "*" for every registered one.
        self.projects: list[str] | str = []
        self.fails = Fails()

    def state(self) -> dict[str, Any]:
        return {"address": self.address, "port": self.port, "projects": self.projects}

    def shared(self) -> list[dict[str, Any]]:
        return [p for p in read_registry() if self.projects == "*" or p["slug"] in self.projects]

    def host_ok(self, req: web.BaseRequest) -> bool:
        a = f"[{self.address}]" if ":" in self.address else self.address
        return req.headers.get("host", "") == f"{a}:{self.port}"

    async def handle(self, req: web.BaseRequest) -> web.StreamResponse:
        self.touch()
        r = await self._handle(req)
        return await r.send(req) if isinstance(r, Reply) else r

    async def _handle(self, req: web.BaseRequest) -> web.StreamResponse | Reply:
        # Never a browser's: no page, anywhere, may reach this door. Every browser sends
        # Sec-Fetch-Site (and Origin on a write); Node's fetch sends only Sec-Fetch-Mode,
        # so that one alone isn't a browser.
        if any(h in req.headers for h in ("origin", "sec-fetch-site")):
            return json_reply(403, {"error": "the shared door takes no requests from browsers"})
        if req.headers.get("upgrade"):
            return json_reply(403, {"error": "the shared door has no live socket"})
        if not self.host_ok(req):
            return send(421, "wrong host\n")
        peer = req.remote or "?"
        if self.fails.blocked(peer):
            return json_reply(429, {"error": "too many wrong keys; wait a minute"})
        auth = req.headers.get("authorization", "")
        try:
            who = key_name(auth[7:].strip()) if auth[:7].lower() == "bearer " else None
        except ShareFileError as e:
            # Keys anyone on the machine could read are no keys at all: nobody comes in.
            return json_reply(503, {"error": f"the person's geumul can't use its keys: {e}"})
        if who is None:
            self.fails.fail(peer)
            return Reply(
                401,
                {"Content-Type": TYPES[".json"], "WWW-Authenticate": 'Bearer realm="geumul"'},
                b'{"error":"this needs a key from `geumul share --key <name>`"}',
            )
        from geumul.server.http import url_parts

        pathname, search = url_parts(req.raw_path)
        if not allowed(req.method, pathname):
            return json_reply(404, {"error": NOT_HERE})
        try:
            return await self.route(req, pathname, search, f"agent:{who}", who)
        except BadRequest as e:
            return json_reply(400, {"error": str(e)})

    async def route(
        self, req: web.BaseRequest, pathname: str, search: str, by: str, who: str
    ) -> web.StreamResponse | Reply:
        get = req.method in ("GET", "HEAD")
        if pathname == "/api/share/hello" and get:
            from geumul.scene.files import find_scenes

            return json_reply(
                200,
                {
                    "name": "geumul",
                    "version": self.version,
                    "by": who,
                    "projects": [
                        {
                            "slug": p["slug"],
                            "name": p["name"],
                            "scenes": [s.name for s in find_scenes(Path(p["path"]))]
                            if Path(p["path"]).is_dir()
                            else [],
                        }
                        for p in self.shared()
                    ],
                },
            )
        m = _PROJECT.match(pathname)
        if not m:
            return json_reply(404, {"error": NOT_HERE})
        try:
            slug = decode_uri_component(m.group(1))
        except URIError:
            return send(400)
        rest = m.group(2) or ""
        project = next((p for p in self.shared() if p["slug"] == slug), None)
        if not project:
            return json_reply(403, {"error": f'"{slug}" isn\'t shared'})
        root = Path(project["path"])

        if (s := _SCENE.match(rest)) and (get if s.group(2) != "set" else req.method == "POST"):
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
            if s.group(2) == "changes":
                return json_reply(200, {"path": ref.rel, "changes": read_log(root, ref)})
            return await self.set_scene(req, slug, ref.name, ref.rel, by)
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
            if re.search(r"\.(glb|gltf)$", target, re.I) and not _rel_ok(target):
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
        if get and rest.startswith("/files/"):
            return await self.serve_file(req, m.group(1), rest[len("/files/") :])
        if get and _READS.match(rest):
            if rest == "/activity":
                return await self.activity(req, slug, search)
            r = await self.assets.handle(req, pathname, search)
            if r is not None:
                return r
            return json_reply(404, {"error": NOT_HERE})
        return json_reply(404, {"error": NOT_HERE})

    async def set_scene(
        self, req: web.BaseRequest, slug: str, name: str, rel: str, by: str
    ) -> Reply:
        from geumul.server.app import parse_edits
        from geumul.server.hub import SceneNotFound

        if not is_json(req):
            return json_reply(415, {"error": "send JSON"})
        edits = parse_edits(await read_body(req))
        try:
            return json_reply(200, {**self.hub.write(slug, name, edits, by), "file": rel})
        except SceneNotFound as e:
            return json_reply(404, {"error": str(e)})
        except SceneError as e:
            return json_reply(422, {"errors": str(e).split("\n")})
        except LockedError as e:
            return json_reply(409, {"error": str(e)})
        except Exception as e:  # noqa: BLE001 - the writer couldn't place an edit
            return json_reply(422, {"errors": [str(e)]})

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
                root, name, None if model is None else os.path.join(root, *model.split("/")), model
            )
        except UsageError as e:
            return json_reply(422, {"error": str(e)})
        _ = by  # a new file has no change log yet: its first set says who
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
        try:
            result, ids = perform(
                store, "add", {"files": [str(target)], "note": note, "tags": tags}, by
            )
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
