# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""The Mycelium relay behind the rooms window and the composer: the app asks
the server, and the server asks the ``mycelium`` CLI on this machine, as
whoever that CLI is (the person, on their own machine). geumul keeps no
Mycelium state of its own and holds no token.

  GET  /api/mycelium/rooms            the rooms, most recently active first, with their members
  GET  /api/mycelium/threads?ref=     where an asset or a scene is discussed: each room's channel,
                                      then each thread with a message naming it (any version), newest first
  POST /api/mycelium/post             { room, thread?, text, context, snapshot? }: posts as the person

Shapes are schema/openapi.json's MyceliumRoom, MyceliumThread and
MyceliumPosted. The CLI is ``[mycelium] cli`` (default ``mycelium``);
``[mycelium] enabled = false`` turns the relay off. Either way, no Mycelium
here is a 503 the rooms window explains.

What was on screen goes into the message itself, as a line under the text
(geumul/context_line.py; docs/mycelium-wakes.md says why): the reference first,
so `mycelium room search --ref` finds it, then the scene's change number, the
selection and the numbers; and the snapshot, uploaded to the room, as its
[[uploads/…]] link.
"""

from __future__ import annotations

import asyncio
import base64
import binascii
import contextlib
import json
import re
import shlex
import tempfile
import time
from pathlib import Path
from typing import Any
from urllib.parse import quote

from geumul.config import GeumulConfig
from geumul.context_line import context_line, parse_token
from geumul.home import read_registry
from geumul.scene.files import read_log, resolve_scene

#: How long one CLI call may take before the relay gives up on it.
TIMEOUT_S = 15.0
#: A snapshot is a viewport PNG; anything bigger than this isn't one.
MAX_SNAPSHOT = 8 * 1024 * 1024
#: How long the room list is kept: long enough to serve a window's few requests, short enough to stay fresh.
LIST_S = 10.0
#: How long an asset's threads are kept. Finding them is a search per room, a few
#: seconds through the CLI; a post from the app drops them at once.
THREADS_S = 30.0
#: How many search pages (of LIMIT) to read per room for /threads.
PAGES = 5
LIMIT = 200

_UPLOAD = re.compile(r"\[\[uploads/[^\]\s]+\]\]")
_DATA_PNG = re.compile(r"^data:image/png;base64,([A-Za-z0-9+/=\s]+)$")


class RelayError(Exception):
    """An answer for the page: an HTTP status and what went wrong."""

    def __init__(self, status: int, message: str) -> None:
        super().__init__(message)
        self.status = status


def _cli_command() -> list[str] | None:
    """The mycelium command, or None when the relay is off."""
    cfg = GeumulConfig.load()
    if cfg.value("mycelium.enabled") is False and cfg.get("mycelium.enabled").source != "default":
        return None
    return shlex.split(cfg.value("mycelium.cli") or "mycelium") or None


async def _run(argv: list[str], *, timeout: float = TIMEOUT_S) -> tuple[int, str, str]:
    cmd = _cli_command()
    if cmd is None:
        raise RelayError(503, "Mycelium is turned off here ([mycelium] enabled = false)")
    try:
        proc = await asyncio.create_subprocess_exec(
            *cmd,
            *argv,
            stdin=asyncio.subprocess.DEVNULL,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
        )
    except (FileNotFoundError, PermissionError) as e:
        raise RelayError(503, f"there's no Mycelium here ({cmd[0]}: {e.strerror})") from e
    try:
        out, err = await asyncio.wait_for(proc.communicate(), timeout)
    except TimeoutError as e:
        with contextlib.suppress(ProcessLookupError):
            proc.kill()
        await proc.wait()
        raise RelayError(503, f"Mycelium didn't answer in {timeout:g} s") from e
    return proc.returncode or 0, out.decode("utf-8", "replace"), err.decode("utf-8", "replace")


async def _json(*argv: str) -> Any:
    code, out, err = await _run(["--json", *argv])
    if code != 0:
        raise RelayError(503, _said(err) or f"mycelium {argv[0]} failed ({code})")
    try:
        return json.loads(out)
    except ValueError as e:
        raise RelayError(503, f"mycelium {argv[0]} didn't answer in JSON") from e


def _said(err: str) -> str:
    """The CLI's own words, without its box drawing."""
    lines = [re.sub(r"^[\s│╭╰─╮╯|]+|[\s│╭╰─╮╯|]+$", "", line) for line in err.splitlines()]
    return " ".join(x for x in lines if x and x.lower() not in ("error",))[:300]


class Relay:
    """One per server: remembers the Mycelium web app's address and thread titles for a minute."""

    def __init__(self) -> None:
        self._ui: tuple[float, str] | None = None
        self._titles: dict[tuple[str, str], tuple[float, str, str]] = {}
        self._listed: tuple[float, list[dict[str, Any]]] | None = None
        self._found: dict[str, tuple[float, list[dict[str, Any]]]] = {}

    async def ui(self) -> str:
        now = time.monotonic()
        if self._ui and now - self._ui[0] < 60:
            return self._ui[1]
        try:
            got = await _json("ui", "status")
            url = str(got.get("url") or "").rstrip("/") if isinstance(got, dict) else ""
        except RelayError:
            url = ""
        url = url or "http://localhost:3000"
        self._ui = (now, url)
        return url

    async def room_url(self, room: str) -> str:
        return f"{await self.ui()}/rooms/{quote(room, safe='')}"

    async def thread_url(self, room: str, thread: str | None) -> str:
        base = await self.room_url(room)
        return f"{base}/board/{quote(thread, safe='')}" if thread else base

    async def _room_names(self, *, fresh: bool = False) -> list[dict[str, Any]]:
        """`mycelium ls`, kept for LIST_S: the rooms window, its threads and a post all start here."""
        now = time.monotonic()
        if not fresh and self._listed and now - self._listed[0] < LIST_S:
            return self._listed[1]
        got = await _json("ls")
        if not isinstance(got, list):
            raise RelayError(503, "mycelium ls didn't list rooms")
        listed = [r for r in got if isinstance(r, dict) and isinstance(r.get("name"), str)]
        self._listed = (now, listed)
        return listed

    async def rooms(self) -> list[dict[str, Any]]:
        listed = await self._room_names()

        async def members(name: str) -> list[dict[str, Any]]:
            try:
                got = await _json("room", "members", "--room", name)
            except RelayError:
                return []
            out = []
            for m in got if isinstance(got, list) else []:
                if not isinstance(m, dict) or not isinstance(m.get("handle"), str):
                    continue
                kind = "person" if m.get("kind") == "person" else "agent"
                out.append(
                    {"handle": m["handle"], "kind": kind, "working": m.get("status") == "working"}
                )
            return out

        all_members = await asyncio.gather(*(members(r["name"]) for r in listed))
        rooms = [
            {
                "room": r["name"],
                "members": ms,
                "last_activity": _iso(r.get("last_activity") or r.get("created_at")),
                "url": await self.room_url(r["name"]),
            }
            for r, ms in zip(listed, all_members, strict=True)
        ]
        rooms.sort(key=lambda r: r["last_activity"], reverse=True)
        return rooms

    async def _thread(self, room: str, thread: str) -> tuple[str, str] | None:
        """A thread's (key, title), or None when the room has no such thread."""
        now = time.monotonic()
        hit = self._titles.get((room, thread))
        if hit and now - hit[0] < 60:
            return hit[1], hit[2]
        code, out, _ = await _run(["--json", "board", "show", thread, "--room", room])
        if code != 0:
            return None
        try:
            got = json.loads(out)
        except ValueError:
            return None
        if not isinstance(got, dict) or not isinstance(got.get("key"), str):
            return None
        key, title = got["key"], str(got.get("title") or got["key"])
        self._titles[(room, thread)] = (now, key, title)
        return key, title

    async def threads(self, ref: str) -> list[dict[str, Any]]:
        named = parse_token(ref)
        if not named:
            raise RelayError(
                400, "send ?ref=geumul:<project>/<id> or geumul:<project>/scene/<name>"
            )
        asset = named.base
        # and as messages from before the project was named say it
        forms = [asset, *([named.older] if named.project else [])]
        now = time.monotonic()
        if (kept := self._found.get(asset)) and now - kept[0] < THREADS_S:
            return kept[1]
        listed = await self._room_names()
        out: dict[tuple[str, str | None], dict[str, Any]] = {}
        for r in listed:
            name = r["name"]
            out[(name, None)] = {
                "room": name,
                "thread_id": None,
                "kind": "channel",
                "title": f"#{name}",
                "last_activity": _iso(r.get("last_activity") or r.get("created_at")),
                "mentions": 0,
                "url": await self.room_url(name),
            }

        async def hits(name: str, form: str) -> list[dict[str, Any]]:
            found: list[dict[str, Any]] = []
            cursor: str | None = None
            for _ in range(PAGES):
                argv = ["room", "search", "--room", name, "--ref", form, "--limit", str(LIMIT)]
                try:
                    got = await _json(*argv, *(["--cursor", cursor] if cursor else []))
                except RelayError:
                    break
                if not isinstance(got, dict):
                    break
                found += [
                    h["message"]
                    for h in got.get("hits") or []
                    if isinstance(h, dict) and isinstance(h.get("message"), dict)
                ]
                cursor = got.get("next_cursor")
                if not cursor:
                    break
            return found

        asks = [(r["name"], form) for r in listed for form in forms]
        found = await asyncio.gather(*(hits(n, form) for n, form in asks))
        messages: list[tuple[str, dict[str, Any]]] = []
        seen: set[tuple[str, str]] = set()
        for (name, _), ms in zip(asks, found, strict=True):
            for m in ms:
                key = (name, str(m.get("id") or id(m)))
                if key not in seen:  # a message naming it both ways counts once
                    seen.add(key)
                    messages.append((name, m))
        if named.scene:
            # a scene's name can begin another's (campus-hq, campus-hq-floor-1): only the scene itself
            exact = re.compile(
                "|".join(re.escape(f) for f in forms) + r"(?:@v\d+)?(?![A-Za-z0-9_/-])"
            )
            messages = [(n, m) for n, m in messages if exact.search(str(m.get("content") or ""))]
        # every thread's title at once: each is a CLI call, and the CLI takes a second to start
        wanted = sorted({(name, t) for name, m in messages if (t := _thread_of(m.get("episode")))})
        titles = dict(
            zip(wanted, await asyncio.gather(*(self._thread(n, t) for n, t in wanted)), strict=True)
        )
        for name, m in messages:
            thread = _thread_of(m.get("episode"))
            at = _iso(m.get("created_at"))
            place: dict[str, Any] | None = out.get((name, thread))
            if place is None:
                known = titles.get((name, thread)) if thread else None
                if thread and not known:
                    continue  # a thread the board no longer has
                key, title = known if known else ("", f"#{name}")
                place = out[(name, thread)] = {
                    "room": name,
                    "thread_id": thread,
                    "kind": "task" if key.startswith("work/") else "board",
                    "title": title,
                    "last_activity": at,
                    "mentions": 0,
                    "url": await self.thread_url(name, thread),
                }
            place["mentions"] = int(place["mentions"]) + 1
            if at > str(place["last_activity"]):
                place["last_activity"] = at
        answer = sorted(out.values(), key=lambda t: t["last_activity"], reverse=True)
        self._found[asset] = (now, answer)
        return answer

    async def post(self, body: Any) -> dict[str, Any]:
        b = body if isinstance(body, dict) else {}
        room, thread, text, context = (
            b.get("room"),
            b.get("thread"),
            b.get("text"),
            b.get("context"),
        )
        if not isinstance(room, str) or not room or not isinstance(text, str) or not text.strip():
            raise RelayError(400, "send { room, text, context: { token } }")
        if not isinstance(context, dict) or not isinstance(context.get("token"), str):
            raise RelayError(400, "send { room, text, context: { token } }")
        if thread is not None and (not isinstance(thread, str) or not thread):
            raise RelayError(400, "thread is a thread's id")
        snapshot = b.get("snapshot")
        if snapshot is not None and not isinstance(snapshot, str):
            raise RelayError(400, "snapshot is a PNG data URL")

        def has(listed: list[dict[str, Any]]) -> bool:
            return room in {r["name"] for r in listed}

        # a room made since the list was kept: ask again before saying there's none
        if not has(await self._room_names()) and not has(await self._room_names(fresh=True)):
            raise RelayError(404, f'no room "{room}"')
        if thread and not await self._thread(room, thread):
            raise RelayError(404, f'no thread "{thread}" in {room}')

        parts = [text.rstrip(), "", context_line(context, scene_change(str(context["token"])))]
        if snapshot:
            parts.append(await self._upload(room, snapshot))
        content = "\n".join(parts)
        argv = (
            ["--json", "board", "send", thread, "--room", room, "--body", content]
            if thread
            else ["--json", "room", "send", "--room", room, "--body", content]
        )
        code, out, err = await _run(argv)
        # what was found may have changed: the next ask searches again
        self._found.clear()
        if code != 0:
            raise RelayError(502, _said(err) or "mycelium couldn't post it")
        try:
            sent = json.loads(out)
            message_id = str(sent["id"])
        except (ValueError, KeyError, TypeError) as e:
            raise RelayError(502, "mycelium posted, but didn't say the message's id") from e
        return {
            "room": room,
            "thread": thread,
            "message_id": message_id,
            "url": f"{await self.thread_url(room, thread)}#{quote(message_id, safe='')}",
        }

    async def _upload(self, room: str, snapshot: str) -> str:
        m = _DATA_PNG.match(snapshot)
        if not m:
            raise RelayError(400, "snapshot is a PNG data URL")
        try:
            png = base64.b64decode(m.group(1), validate=False)
        except (binascii.Error, ValueError) as e:
            raise RelayError(400, "snapshot isn't base64") from e
        if not png.startswith(b"\x89PNG\r\n\x1a\n") or len(png) > MAX_SNAPSHOT:
            raise RelayError(400, "snapshot isn't a PNG (of 8 MB or less)")
        with tempfile.TemporaryDirectory(prefix="geumul-snapshot-") as d:
            file = Path(d) / f"geumul-view-{time.strftime('%Y%m%d-%H%M%S')}.png"
            file.write_bytes(png)
            code, out, err = await _run(["file", "upload", str(file), "--room", room])
        link = _UPLOAD.search(out)
        if code != 0 or not link:
            raise RelayError(502, _said(err) or "mycelium couldn't upload the snapshot")
        return link.group(0)


def _thread_of(episode: Any) -> str | None:
    """A message's thread id: the last part of its episode, None for the room's channel."""
    if not isinstance(episode, str) or not episode:
        return None
    last = episode.rsplit(":", 1)[-1]
    return None if last in ("live", "") else last


def _iso(v: Any) -> str:
    """ISO 8601, as the CLI gives it; a missing time sorts last."""
    return v if isinstance(v, str) and v else "1970-01-01T00:00:00Z"


def scene_change(ref: str) -> int | None:
    """How many changes a scene's log has now, for a reference to a scene in a
    project on this machine's list; None for anything else."""
    named = parse_token(ref)
    if not named or not named.scene or not named.project:
        return None
    try:
        p = next((x for x in read_registry() if x["slug"] == named.project), None)
        if not p:
            return None
        root = Path(p["path"])
        scene = resolve_scene(root, named.scene, root)
        return len(read_log(root, scene)) if scene else None
    except (OSError, ValueError):
        return None
