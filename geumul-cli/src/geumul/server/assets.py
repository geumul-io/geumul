# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""The asset routes, as src/server/asset-routes.ts serves them. The server is
the one writer of each project's .geumul/assets.jsonl and objects/: the CLI
sends its writes here.

  GET  /api/projects/:slug/assets?q=&tag=&format=&animated=1|0   { assets, offset }
  GET  /api/projects/:slug/assets/:id/versions                  { asset, versions }
  GET  /api/projects/:slug/assets/:id/v/:v                      that version's bytes
  GET  /api/projects/:slug/assets/:id/v/:v?as=glb               an FBX or USD version as a GLB, made in Blender
  GET  /api/projects/:slug/assets/:id/v/:v?as=usdz              a USD version flattened into one USDZ by usd-core
  GET  /api/projects/:slug/objects/:hash                        an object a version names
  GET  /api/projects/:slug/thumbs/:hash.webp, :hash.strip.webp  a model's thumbnail and hover strip
       (:hash.l<fp>.webp, :hash.l<fp>.strip.webp: lit by a model's own lighting, fingerprint fp)
  GET  /api/projects/:slug/thumbs/scene-:key.webp                a scene's picture (app.py's …/scenes/:scene/thumb names it)
  GET  /api/projects/:slug/assets/folders                       { folders: [{ path, empty }] }, for the Library
  POST /api/projects/:slug/assets/<op>                          add, restore, tag, untag, mv, mkdir, rmdir, rm, gc
                                                                 (restore { scene, v }: a scene's version, server/hub.py)
  WS   { type: "watch-assets", project | projects } → { type: "assets", project, ids }

Each project's log is folded when the server starts (or when first asked for),
then read again from where it stopped every GEUMUL_ASSETS_POLL_MS, so an append
from outside (git pull, another worktree's server, a hand edit) is seen.
"""

from __future__ import annotations

import asyncio
import contextlib
import json
import os
import posixpath
import re
from collections.abc import Awaitable, Callable
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs

from aiohttp import web

from geumul.assets.derived import (
    CONVERTED,
    MODEL,
    ROBOT,
    has_stats,
    model_stats,
    scene_thumb_path,
    strip_clip,
    strip_path,
    strip_url,
    thumb_path,
    thumb_url,
)
from geumul.assets.display import CantShow, can_show, display_glb, usd_display_version
from geumul.assets.history import missing_note
from geumul.assets.lighting import fingerprint, lighting_dir, lit_by, read_lighting
from geumul.assets.log import Asset, log_path
from geumul.assets.objects import HASH, has_object, object_path
from geumul.assets.ops import BadOp, perform
from geumul.assets.ref import BODY
from geumul.assets.store import AssetError, AssetStore
from geumul.config import GeumulConfig
from geumul.exceptions import UsageError
from geumul.home import find_project, read_registry
from geumul.lock import LockedError
from geumul.scene.validate import USD_KINDS
from geumul.server.base import URIError, decode_uri_component, encode_uri_component
from geumul.server.http import (
    TYPES,
    BadRequest,
    Reply,
    is_json,
    json_reply,
    read_body,
    send,
    send_file,
)
from geumul.setup.browser import NoBrowserError
from geumul.toolkit import NoBlender

#: Asset writes carry file lists: bigger than a scene edit.
MAX_BODY = 8 * 1024 * 1024
#: With a page watching "*", look for projects with a new log every this many polls.
DISCOVER_EVERY = 5
STRIP_FRAMES = 24
#: The pause between two files the stats warm-up reads: it yields to requests.
WARM_STEP_S = 0.01

IMAGE = re.compile(r"\.(png|jpe?g|webp|gif|avif)$", re.I)
WHO = re.compile(r"^(agent:)?[a-z0-9][a-z0-9._-]{0,39}$")
ID_SOURCE = f"a_{BODY}"
_ROUTE = re.compile(r"^/api/projects/([^/]+)/(assets|objects|thumbs)(?:/(.*))?$")
_VERSIONS = re.compile(f"^({ID_SOURCE})/versions$")
_BYTES = re.compile(f"^({ID_SOURCE})/v/(\\d+)$")
_THUMB = re.compile(r"^([0-9a-f]{64})(?:\.l([0-9a-f]{12}))?\.webp$")
_STRIP = re.compile(r"^([0-9a-f]{64})(?:\.l([0-9a-f]{12}))?\.strip\.webp$")
#: A scene's picture: made by GET …/scenes/:scene/thumb, which says this name; only served here.
_SCENE_THUMB = re.compile(r"^scene-([0-9a-f]{64})\.webp$")

Push = Callable[[dict[str, Any]], None]
#: Renders a model version's thumbnail or strip: (slug, store, hash, rel, strip, lighting,
#: its fingerprint) → whether there is one now. No lighting: the default.
Renderer = Callable[
    [str, AssetStore, str, str, bool, dict[str, Any] | None, str | None], Awaitable[bool]
]
#: A model's own lighting as a row says it: (the setup, its fingerprint, what's wrong with the file).
Lit = tuple[dict[str, Any] | None, str | None, str | None]


def poll_s() -> float:
    return float(os.environ.get("GEUMUL_ASSETS_POLL_MS", "1000")) / 1000


def person(root: Path) -> str:
    """The person at this machine, as the project's config (or the user's) names them."""
    return str(GeumulConfig.load(root).get("user.name").value)


class NoRenderer(Exception):
    """Thumbnails need the renderer (the server's render step): 503 until then."""


class AssetRoutes:
    def __init__(
        self, cli_ok: Callable[[web.BaseRequest], bool], local_ok: Callable[[web.BaseRequest], bool]
    ) -> None:
        self.cli_ok = cli_ok
        self.local_ok = local_ok
        self.stores: dict[str, AssetStore] = {}
        self.watchers: dict[str, list[Push]] = {}
        self.renderer: Renderer | None = None
        #: The scene hub (server/hub.py), for a scene's restore: { scene, v } to …/assets/restore.
        self.scenes: Any = None
        self._thumbs: dict[str, asyncio.Future[bool]] = {}
        #: Each robot's picture key (robot_look), as the asset list named it: the robot file's path and its asset.
        self._robots: dict[str, tuple[str, str]] = {}
        self._displays: dict[str, asyncio.Future[Path]] = {}
        self._warm: list[tuple[AssetStore, str, str]] = []
        self._tasks: list[asyncio.Task[None]] = []
        self._warm_task: asyncio.Task[None] | None = None
        #: Each project's lighting files and their change times, to see a change (by the CLI, git, a hand).
        self._lit_seen: dict[str, dict[str, int]] = {}

    # ── lifecycle ────────────────────────────────────────────────────────────

    def start(self) -> None:
        """Folds every project that has a log now, rather than on the first request, and starts polling."""
        for p in read_registry():
            if log_path(Path(p["path"])).exists():
                self.store_for(p["slug"])
        self._tasks.append(asyncio.get_running_loop().create_task(self._poll()))

    def close(self) -> None:
        for t in [*self._tasks, *([self._warm_task] if self._warm_task else [])]:
            t.cancel()
        self._tasks.clear()
        self._warm_task = None

    def project_path(self, slug: str) -> Path | None:
        p = find_project(slug)
        return Path(p["path"]) if p else None

    def store_for(self, slug: str) -> AssetStore | None:
        root = self.project_path(slug)
        if not root or not root.exists():
            return None
        store = self.stores.get(slug)
        if not store or store.root != root:
            store = AssetStore(root)  # folds the whole log
            self.stores[slug] = store
            self.warm(store, store.log.in_use())
        return store

    def push(self, slug: str, ids: list[str] | None) -> None:
        for fn in [*self.watchers.get(slug, []), *self.watchers.get("*", [])]:
            with contextlib.suppress(Exception):
                fn({"type": "assets", "project": slug, "ids": ids})

    def watch(self, slug: str, fn: Push) -> Callable[[], None]:
        """Pushes a project's changes to ``fn``; "*" for every project's."""
        if slug != "*":
            self.store_for(slug)
        fns = self.watchers.setdefault(slug, [])
        fns.append(fn)

        def off() -> None:
            if fn in fns:
                fns.remove(fn)

        return off

    # Stats warm-up: after a fold, and for each new version, every model's stats
    # are read in the background, one file per tick, so the first Library list
    # isn't the one that reads them all.
    def warm(self, store: AssetStore, assets: list[Asset]) -> None:
        for a in assets:
            if a.removed or not MODEL.search(a.path) or has_stats(store.root, a.head["hash"]):
                continue
            self._warm.append((store, a.head["hash"], a.path))
        if self._warm and self._warm_task is None:
            with contextlib.suppress(RuntimeError):  # no loop: nothing to warm in the background
                self._warm_task = asyncio.get_running_loop().create_task(self._pump())

    async def _pump(self) -> None:
        try:
            while self._warm:
                await asyncio.sleep(WARM_STEP_S)
                store, h, rel = self._warm.pop(0)
                with contextlib.suppress(Exception):  # a cache: tried again when a list asks
                    model_stats(store.root, h, rel)
        finally:
            self._warm_task = None

    async def _poll(self) -> None:
        ticks = 0
        while True:
            await asyncio.sleep(poll_s())
            if self.watchers.get("*"):
                ticks += 1
                if ticks % DISCOVER_EVERY == 0:
                    for p in read_registry():
                        if (
                            p["slug"] not in self.stores
                            and log_path(Path(p["path"])).exists()
                            and self.store_for(p["slug"])
                        ):
                            self.push(p["slug"], None)
            for slug, store in list(self.stores.items()):
                try:
                    if store.log.refresh():
                        touched = store.log.touched
                        self.push(slug, sorted(touched) if touched is not None else None)
                        self.warm(
                            store,
                            [a for a in (store.log.get(i) for i in touched) if a and not a.removed]
                            if touched is not None
                            else store.log.in_use(),
                        )
                except Exception:  # noqa: BLE001 - a log being replaced (a checkout): read afresh next time
                    pass
                self._lit_changed(slug, store)

    def _lit_changed(self, slug: str, store: AssetStore) -> None:
        """Pushes the models whose lighting file changed since the last look: new lighting, new pictures."""
        key = str(store.root)
        now = self._lit_stamp(store.root)
        was = self._lit_seen.get(key)
        self._lit_seen[key] = now
        if was is not None and now != was:
            self.push(slug, sorted(i for i in set(now) | set(was) if now.get(i) != was.get(i)))

    # ── routes ───────────────────────────────────────────────────────────────

    def who(self, req: web.BaseRequest, by: Any, root: Path) -> str:
        return self._who(req, by, root)

    def _who(self, req: web.BaseRequest, by: Any, root: Path) -> str:
        """Who a write is by: the CLI says (an agent, or the person at the machine); the app is the person."""
        if self.cli_ok(req) and isinstance(by, str) and WHO.match(by):
            return by
        return person(root)

    def _restore_scene(self, req: web.BaseRequest, slug: str, b: dict[str, Any]) -> Reply:
        """{ scene, v, note? }: the scene as it was after version v, written as a new version
        through the scene hub, which pushes it to open pages (scene/versions.py)."""
        from geumul.assets.log import thread_of
        from geumul.server.agent_routes import signed_by
        from geumul.server.hub import SceneNotFound

        name, v = b.get("scene"), b.get("v")
        if isinstance(v, str) and re.fullmatch(r"v[1-9][0-9]*", v):
            v = int(v[1:])
        if (
            not isinstance(name, str)
            or not name
            or isinstance(v, bool)
            or not isinstance(v, int)
            or v < 1
        ):
            raise BadOp('send { scene, v }, v as 3 or "v3"')
        note = b.get("note") if isinstance(b.get("note"), str) else None
        cli = self.cli_ok(req)
        try:
            out = self.scenes.restore(
                slug,
                name,
                v,
                # as a scene's save is signed (server/app.py): the CLI's agent; the page is the
                # person, by their user.name (None: hub.write looks it up)
                signed_by(req) if cli else None,
                thread_of(b.get("thread")) if cli else None,
                note,
            )
        except SceneNotFound as e:
            return json_reply(404, {"error": str(e)})
        except ValueError as e:
            return json_reply(422, {"error": f"{name}: {e}"})
        return json_reply(200, {"scene": name, **out})

    async def _write(self, req: web.BaseRequest, slug: str, op: str) -> web.StreamResponse | Reply:
        if not self.local_ok(req):
            return json_reply(403, {"error": "writes come from the geumul app or CLI only"})
        if not is_json(req):
            return json_reply(415, {"error": "send JSON"})
        store = self.store_for(slug)
        if not store:
            return json_reply(404, {"error": f'no project "{slug}"'})
        try:
            b = json.loads(await read_body(req, MAX_BODY))
            if not isinstance(b, dict):
                raise BadRequest("send a JSON object")
        except BadRequest as e:
            return json_reply(400, {"error": str(e)})
        except ValueError:
            return json_reply(400, {"error": "the body isn't JSON"})
        try:
            if op == "restore" and "scene" in b and self.scenes is not None:
                return self._restore_scene(req, slug, b)
            if op == "export":
                # Blender takes seconds to minutes: off the loop, after the quick part on it
                from geumul.toolkit import export

                result, ids = await asyncio.to_thread(export.write, export.plan(store, b)), []
            else:
                result, ids = perform(store, op, b, self._who(req, b.get("by"), store.root))
        except BadOp as e:
            return json_reply(
                404 if str(e).startswith("no asset operation") else 400, {"error": str(e)}
            )
        except AssetError as e:
            return json_reply(422, {"error": str(e)})
        except LockedError as e:
            return json_reply(409, {"error": str(e)})
        except UsageError as e:  # an export that can't be made as asked (no Blender, say)
            return json_reply(422, {"error": str(e)})
        except Exception as e:  # noqa: BLE001 - the route answers, whatever broke
            return json_reply(500, {"error": str(e)})
        if ids:
            self.push(slug, ids)
            self.warm(store, [a for a in (store.log.get(i) for i in ids) if a and not a.removed])
        return json_reply(200, result)

    async def _derived(
        self,
        slug: str,
        store: AssetStore,
        h: str,
        rel: str,
        strip: bool,
        lighting: dict[str, Any] | None = None,
        fp: str | None = None,
    ) -> bool:
        """Renders a thumbnail or strip once, however many ask at the same time; False for a strip of a model with no clips."""
        if strip and not strip_clip((model_stats(store.root, h, rel) or {}).get("clips") or []):
            return False
        if self.renderer is None:
            raise NoRenderer("thumbnails need the renderer, which this server doesn't have yet")
        key = f"{slug}/{h}{'.strip' if strip else ''}{f'.l{fp}' if fp else ''}"
        fut = self._thumbs.get(key)
        if fut is None:
            fut = asyncio.ensure_future(self.renderer(slug, store, h, rel, strip, lighting, fp))
            self._thumbs[key] = fut
            fut.add_done_callback(lambda _f, k=key: self._thumbs.pop(k, None))
        return await fut

    async def display(self, store: AssetStore, h: str, rel: str) -> Path:
        """The GLB an FBX or USD version is shown by, made once in Blender however many ask at the
        same time (assets/display.py). Raises NoBlender or CantShow."""
        key = f"{store.root}/{h}"
        fut = self._displays.get(key)
        if fut is None:
            ext = os.path.splitext(rel)[1]
            fut = asyncio.ensure_future(
                asyncio.to_thread(display_glb, store.root, h, object_path(store.root, h), ext)
            )
            self._displays[key] = fut
            fut.add_done_callback(lambda _f, k=key: self._displays.pop(k, None))
        return await fut

    async def handle(
        self, req: web.BaseRequest, pathname: str, search: str
    ) -> web.StreamResponse | Reply | None:
        """Answers an asset route; None when the URL isn't one."""
        m = _ROUTE.match(pathname)
        if not m:
            return None
        try:
            slug = decode_uri_component(m.group(1))
            rest = decode_uri_component(m.group(3) or "")
        except URIError:
            return send(400)
        kind = m.group(2)
        if kind == "assets" and req.method == "POST" and re.fullmatch(r"[a-z]+", rest):
            return await self._write(req, slug, rest)
        if req.method not in ("GET", "HEAD"):
            return json_reply(405, {"error": f"{req.method} isn't allowed here"})
        store = self.store_for(slug)
        if not store:
            return json_reply(404, {"error": f'no project "{slug}"'})
        if kind == "assets" and rest == "folders":
            from geumul.assets.moving import folders

            return json_reply(200, {"folders": await asyncio.to_thread(folders, store)})
        base = f"/api/projects/{encode_uri_component(slug)}"
        try:
            return await self._read(req, store, slug, kind, rest, base, pathname, search)
        except AssetError as e:
            return json_reply(404, {"error": str(e)})
        except (NoRenderer, NoBrowserError, NoBlender) as e:
            return json_reply(503, {"error": str(e)})
        except CantShow as e:
            return json_reply(422, {"error": str(e)})
        except Exception as e:  # noqa: BLE001
            return json_reply(500, {"error": str(e).split("\n")[0]})

    async def _read(
        self,
        req: web.BaseRequest,
        store: AssetStore,
        slug: str,
        kind: str,
        rest: str,
        base: str,
        pathname: str,
        search: str,
    ) -> web.StreamResponse | Reply:
        if kind == "assets" and rest == "":
            params = parse_qs(search[1:], keep_blank_values=True)
            anim = params.get("animated", [None])[0]
            if anim is not None and anim not in ("1", "0", "true", "false"):
                return json_reply(400, {"error": "animated is 1 or 0"})
            rows = store.listing(
                query=params.get("q", [None])[0] or None,
                tags=params.get("tag", []),
                format=params.get("format", [None])[0] or None,
                animated=None if anim is None else anim in ("1", "true"),
            )
            lit = self._lit(store)
            return json_reply(
                200,
                {
                    "assets": [self._row(store, r, base, lit.get(r["id"])) for r in rows],
                    "offset": store.log.size,
                },
            )
        if kind == "assets" and (v := _VERSIONS.match(rest)):
            a, versions = store.versions(v.group(1))
            asset = a.as_json()
            return json_reply(200, {
                "asset": asset,
                "versions": [
                    {
                        **x,
                        "url": f"{base}/assets/{asset['id']}/v/{x['v']}" if x["present"] else None,
                        "stats": model_stats(store.root, x["hash"], asset["path"])
                        if x["present"] and MODEL.search(asset["path"])
                        else None,
                    }
                    for x in versions
                ],
            })  # fmt: skip
        if kind == "assets" and (b := _BYTES.match(rest)):
            a, versions = store.versions(b.group(1))
            asset = a.as_json()
            want = int(b.group(2))
            ver = next((x for x in versions if x["v"] == want), None)
            if not ver:
                return json_reply(404, {"error": f"{asset['path']} has no v{b.group(2)}"})
            if not ver["present"]:
                return json_reply(404, {"error": missing_note(store.root, asset["path"], ver["v"])})
            name = posixpath.basename(asset["path"])
            as_ = parse_qs(search[1:]).get("as", [None])[0]
            if as_ == "usdz" and name.lower().endswith(USD_KINDS):
                try:
                    shown = await asyncio.to_thread(
                        usd_display_version,
                        store.root,
                        object_path(store.root, ver["hash"]),
                        posixpath.splitext(name)[1],
                    )
                except CantShow as e:
                    return json_reply(422, {"error": str(e)})
                return await send_file(req, shown, {
                    "Content-Type": TYPES[".usdz"],
                    "Cache-Control": "private, max-age=31536000, immutable",
                })  # fmt: skip
            if as_ is not None:
                if as_ != "glb" or not CONVERTED.search(name):
                    return json_reply(400, {"error": "as=glb is for an FBX or USD version"})
                shown = await self.display(store, ver["hash"], asset["path"])
                return await send_file(req, shown, {
                    "Content-Type": TYPES[".glb"],
                    "Cache-Control": "private, max-age=31536000, immutable",
                })  # fmt: skip
            return await send_file(req, object_path(store.root, ver["hash"]), {
                "Content-Type": TYPES.get(os.path.splitext(name)[1].lower(), "application/octet-stream"),
                "Content-Disposition": f"inline; filename*=UTF-8''{encode_uri_component(name)}",
                "Cache-Control": "private, max-age=31536000, immutable",
            })  # fmt: skip
        if kind == "objects" and HASH.match(rest):
            if rest not in store.log.referenced():
                return json_reply(404, {"error": "no version names that object"})
            return await send_file(
                req,
                object_path(store.root, rest),
                {"Cache-Control": "private, max-age=31536000, immutable"},
            )
        if kind == "thumbs" and (s := _STRIP.match(rest)):
            h, fp = s.group(1), s.group(2)
            file = strip_path(store.root, h, fp)
            if not file.exists():
                lit = self._lit_by(store, fp)
                if lit is None:
                    return json_reply(404, {"error": "no model here is lit that way"})
                a = next(
                    (
                        x
                        for x in store.log.in_use()
                        if x.head["hash"] == h and (not fp or x.id in lit)
                    ),
                    None,
                )
                if (
                    h not in store.log.referenced()
                    or not has_object(store.root, h)
                    or not a
                    or not MODEL.search(a.path)
                    or not can_show(store.root, h, a.path)
                ):
                    return json_reply(404, {"error": "no model version with that hash here"})
                if not await self._derived(slug, store, h, a.path, True, lit.get(a.id), fp):
                    return json_reply(404, {"error": f"{a.path} has no clips"})
            return await send_file(
                req, file, {"Cache-Control": "private, max-age=31536000, immutable"}
            )
        if kind == "thumbs" and (t := _SCENE_THUMB.match(rest)):
            file = scene_thumb_path(store.root, t.group(1))
            if not file.exists():
                return json_reply(404, {"error": "no scene picture with that key here"})
            return await send_file(
                req, file, {"Cache-Control": "private, max-age=31536000, immutable"}
            )
        if kind == "thumbs" and (t := _THUMB.match(rest)):
            h, fp = t.group(1), t.group(2)
            file = thumb_path(store.root, h, fp)
            if not file.exists() and h in self._robots:
                # a robot, by its picture key (robot_look), lit as that robot is
                path, aid = self._robots[h]
                own, now = lit_by(store.root, aid)
                if now != fp:
                    return json_reply(404, {"error": f"{path} isn't lit that way"})
                await self._derived(slug, store, h, path, False, own if fp else None, fp)
            elif not file.exists():
                if h not in store.log.referenced() or not has_object(store.root, h):
                    return json_reply(404, {"error": "no version with that hash here"})
                lit = self._lit_by(store, fp)
                if lit is None:
                    return json_reply(404, {"error": "no model here is lit that way"})
                a = next(
                    (
                        x
                        for x in store.log.in_use()
                        if x.head["hash"] == h and (not fp or x.id in lit)
                    ),
                    None,
                )
                if fp and not a:
                    # an older version of a model lit that way
                    a = next(
                        (
                            store.log.get(i)
                            for i in lit
                            if any(v["hash"] == h for v in store.log.versions(i))
                        ),
                        None,
                    )
                    if not a:
                        return json_reply(404, {"error": "no model lit that way has that version"})
                if a and not can_show(store.root, h, a.path):
                    return json_reply(404, {"error": f"{a.path} can't be shown here"})
                await self._derived(
                    slug, store, h, a.path if a else "", False, lit.get(a.id) if a else None, fp
                )
            return await send_file(
                req, file, {"Cache-Control": "private, max-age=31536000, immutable"}
            )
        return json_reply(404, {"error": f"no route {req.method} {pathname}"})

    def _row(
        self, store: AssetStore, r: dict[str, Any], base: str, lit: Lit | None = None
    ) -> dict[str, Any]:
        h = r["head"]["hash"]
        own, fp, bad = lit or (None, None, None)
        present = has_object(store.root, h)
        shown = present and MODEL.search(r["path"]) and can_show(store.root, h, r["path"])
        clip = strip_clip((r.get("stats") or {}).get("clips") or []) if shown else None
        thumb = None
        look = robot_look(store.root, r) if present and ROBOT.search(r["path"]) else None
        if look:
            self._robots[look] = (r["path"], r["id"])
            thumb = thumb_url(base, look, fp)
        elif shown:
            thumb = thumb_url(base, h, fp)
        elif present and IMAGE.search(r["path"]):
            thumb = f"{base}/assets/{r['id']}/v/{r['head']['v']}"
        return {
            **r,
            "url": f"{base}/assets/{r['id']}/v/{r['head']['v']}",
            "strip": {
                "src": strip_url(base, h, fp),
                "frames": STRIP_FRAMES,
                "clip": clip["name"],
                "duration": clip["duration"],
            }
            if clip
            else None,
            "thumb": thumb,
            **({"lighting": own} if own is not None else {}),
            **({"lightingError": bad} if bad else {}),
        }

    # ── lighting (assets/lighting.py) ───────────────────────────────────────

    def _lit(self, store: AssetStore) -> dict[str, Lit]:
        """Every model in the project with a lighting file: its setup, fingerprint, and what's wrong with it."""
        out: dict[str, Lit] = {}
        d = lighting_dir(store.root)
        if not d.is_dir():
            return out
        for f in sorted(d.glob("*.json")):
            own, bad = read_lighting(store.root, f.stem)
            out[f.stem] = (own, fingerprint(own) if own is not None else None, bad)
        return out

    def _lit_by(self, store: AssetStore, fp: str | None) -> dict[str, dict[str, Any] | None] | None:
        """The models lit by the lighting with fingerprint ``fp``, each with that setup; {} for the
        default (anyone's); None when no model here is lit that way."""
        if not fp:
            return {}
        found = {i: own for i, (own, f, _bad) in self._lit(store).items() if f == fp}
        return found or None

    def _lit_stamp(self, root: Path) -> dict[str, int]:
        d = lighting_dir(root)
        out: dict[str, int] = {}
        if d.is_dir():
            for f in d.glob("*.json"):
                with contextlib.suppress(OSError):
                    out[f.stem] = f.stat().st_mtime_ns
        return out


def robot_look(root: Path, r: dict[str, Any]) -> str | None:
    """A robot's picture key: its file's hash and its meshes' sizes and times, so the
    picture is drawn again when a mesh changes, not only the robot file. None when it
    has no picture: its file on disk isn't its newest version (the meshes beside it
    may not be that version's), or it doesn't read as a robot."""
    import hashlib

    from geumul.scene.robot import RobotError, robot_file

    if r.get("disk") in ("changed", "missing"):
        return None
    try:
        rf = robot_file(root, root / r["path"])
    except (RobotError, OSError, ValueError):
        return None
    parts = [r["head"]["hash"]]
    for name, mesh in sorted(rf.meshes.items()):
        try:
            st = mesh.stat()
            parts.append(f"{name}:{st.st_size}:{st.st_mtime_ns}")
        except OSError:
            parts.append(f"{name}:-")
    return hashlib.sha256("\n".join(parts).encode()).hexdigest()
