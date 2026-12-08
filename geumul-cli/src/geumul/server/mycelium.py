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
  GET  /api/mycelium/rooms/:room/threads?q=&status=open|done&limit=&before=
                                      the channel, then every task, open and done, newest activity first
  GET  /api/mycelium/rooms/:room/threads/:thread|channel/messages?limit=&before=
                                      one thread, a page at a time, oldest first within the page
  POST /api/mycelium/tasks            { room, title, text, for?, context, snapshot? }: a new task, as the person
  GET  /api/mycelium/rooms/:room/members
                                      who's in the room and who's working now, asked afresh: the
                                      thread panel's "is working" line asks it again every few seconds
  POST /api/mycelium/interrupt        { room, message_id, handle }: interrupts a member a message the
                                      person sent mentions (`mycelium room interrupt`), as the person

Shapes are schema/openapi.json's MyceliumRoom, MyceliumThread,
MyceliumPosted, ThreadSummary, ThreadPage, ThreadMessage and the rest.
Everything comes from the CLI's own JSON: the tasks from `memory ls work/`
(title, holder, resolved or not, thread), what was said last in each from
`room search`'s newest pages, and a thread from `board messages` (the channel
from `room search "in:channel"`). The CLI is ``[mycelium] cli`` (default ``mycelium``);
``[mycelium] enabled = false`` turns the relay off. Either way, no Mycelium
here is a 503 the rooms window explains.

What was on screen goes into the message itself, as Mycelium's context block
under the text (geumul/context_line.py; docs/mycelium-wakes.md says why): the
reference first, so `mycelium room search "ref:geumul:…"` finds it, its name and
its address in the app, then the scene's change number, the selection and the
numbers; and the snapshot, uploaded to the room, as its [[uploads/…]] link.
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
from collections.abc import Awaitable, Callable
from datetime import UTC, datetime
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs, quote

from geumul.assets.log import thread_of
from geumul.config import GeumulConfig
from geumul.context_line import context_block, parse_token
from geumul.home import read_registry
from geumul.scene.files import resolve_scene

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
#: How many search pages (of LIMIT) to read for each thread's latest line: the newest 600
#: messages. A thread quiet for longer shows its row's own change time.
LATEST_PAGES = 3
#: How long a kept thread list may still be served while a fresh one is asked for.
STALE_S = 300.0
#: A page of threads or messages: the default, and the most one ask may have.
PAGE = 50
MAX_PAGE = 200
#: A handle, as Mycelium writes them.
_HANDLE = re.compile(r"^@?([A-Za-z0-9][A-Za-z0-9_.-]{0,63})$")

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
    if cfg.value("mycelium.enabled") is False:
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
        self._me: str | None = None
        self._titles: dict[tuple[str, str], tuple[float, str, str]] = {}
        self._listed: tuple[float, list[dict[str, Any]]] | None = None
        self._found: dict[str, tuple[float, list[dict[str, Any]]]] = {}
        self._tasks: dict[str, tuple[float, list[dict[str, Any]]]] = {}
        self._latest: dict[str, tuple[float, dict[str | None, dict[str, Any]]]] = {}
        self._kinds: dict[str, tuple[float, dict[str, str]]] = {}
        self._refreshing: dict[tuple[int, str], asyncio.Task[Any]] = {}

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

    async def me(self) -> dict[str, Any]:
        """`mycelium whoami`: the handle a post goes out as, so the page can draw a message
        being sent under that name. Kept for the server's life once known."""
        if self._me is None:
            got = await _json("whoami")
            handle = _handle(got.get("identity")) if isinstance(got, dict) else None
            if not handle:
                raise RelayError(503, "mycelium didn't say who it posts as")
            self._me = handle
        return {"handle": self._me}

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
        all_members = await asyncio.gather(*(self._members(r["name"]) for r in listed))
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

    async def _kept(
        self,
        cache: dict[str, tuple[float, Any]],
        room: str,
        fetch: Callable[[str], Awaitable[Any]],
    ) -> Any:
        """``fetch(room)``, kept for LIST_S. Older than that but younger than STALE_S, the kept
        answer is served at once while a fresh one is asked for, so the panel never waits on
        the CLI twice."""
        now = time.monotonic()
        hit = cache.get(room)
        if hit and now - hit[0] < LIST_S:
            return hit[1]

        async def refresh() -> Any:
            got = await fetch(room)
            cache[room] = (time.monotonic(), got)
            return got

        if hit and now - hit[0] < STALE_S:
            key = (id(cache), room)
            if key not in self._refreshing:
                task = asyncio.get_running_loop().create_task(refresh())
                self._refreshing[key] = task
                task.add_done_callback(lambda _: self._refreshing.pop(key, None))
            return hit[1]
        return await refresh()

    async def _members(self, room: str) -> list[dict[str, Any]]:
        """`mycelium room members`: each handle, a person or an agent, and whether it's working now."""
        try:
            got = await _json("room", "members", "--room", room)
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
        self._kinds[room] = (time.monotonic(), {m["handle"]: m["kind"] for m in out})
        return out

    async def _kind_of(self, room: str) -> dict[str, str]:
        """Who in the room is a person, for a thread's messages; kept for a minute."""
        hit = self._kinds.get(room)
        if hit and time.monotonic() - hit[0] < 60:
            return hit[1]
        await self._members(room)
        return self._kinds.get(room, (0.0, {}))[1]

    async def _has_room(self, room: str) -> None:
        def has(listed: list[dict[str, Any]]) -> bool:
            return room in {r["name"] for r in listed}

        # a room made since the list was kept: ask again before saying there's none
        if not has(await self._room_names()) and not has(await self._room_names(fresh=True)):
            raise RelayError(404, f'no room "{room}"')

    async def _room_tasks(self, room: str) -> list[dict[str, Any]]:
        """Every task in the room, open and done, from `mycelium memory ls work/`: one call, kept (see
        _kept). The hub lists 1000 at most, so a room with more shows its 1000 newest."""
        return await self._kept(self._tasks, room, self._fetch_tasks)

    async def _fetch_tasks(self, room: str) -> list[dict[str, Any]]:
        got = await _json(
            "memory", "ls", "work/", "--room", room, "--limit", "1000"
        )  # the hub's most
        tasks = []
        for row in got if isinstance(got, list) else []:
            if not isinstance(row, dict) or not str(row.get("key") or "").startswith("work/"):
                continue
            thread = _thread_of(row.get("episode"))
            if not thread:
                continue
            meta = row.get("meta") if isinstance(row.get("meta"), dict) else {}
            text = row.get("content_text") or (row.get("value") or {}).get("text") or ""
            title = str(text).strip().split("\n", 1)[0].strip() or row["key"]
            owner = _handle(meta.get("assignee")) or _handle(meta.get("owner"))
            tasks.append(
                {
                    "key": row["key"],
                    "thread": thread,
                    "title": title,
                    "status": _status(meta, owner),
                    "owner": owner,
                    "updated": _iso(row.get("updated_at") or row.get("created_at")),
                }
            )
        return tasks

    async def worked_on(self, made: list[dict[str, Any]]) -> list[dict[str, Any]]:
        """ "Worked on in": the threads things were made in, newest first. ``made`` is one row per
        version (or scene change): ``{"id", "at", "thread"}``, ``thread`` as the version line
        records it (``{"room", "task"?}``; no task is the room's channel; none, nobody said).
        Each task key is looked up in the room's task list for its thread, title and status; a
        room or task Mycelium no longer has is left out. No Mycelium at all is a 503. ``made`` is
        in log order, oldest first: of two made in the same millisecond, the later line is newer."""
        groups: dict[tuple[str, str | None], list[tuple[int, dict[str, Any]]]] = {}
        for i, m in enumerate(made):
            if t := thread_of(m.get("thread")):
                groups.setdefault((t["room"], t.get("task")), []).append((i, m))
        out: list[tuple[tuple[str, int], dict[str, Any]]] = []
        for (room, key), made_there in groups.items():
            try:
                await self._has_room(room)
            except RelayError as e:
                if e.status == 404:
                    continue
                raise
            newest = sorted(made_there, key=lambda x: (_iso(x[1].get("at")), x[0]), reverse=True)
            ms = [m for _, m in newest]
            row: dict[str, Any] = {
                "room": room,
                "thread_id": None,
                "kind": "channel",
                "title": room,
            }
            if key is not None:
                task = next((x for x in await self._room_tasks(room) if x["key"] == key), None)
                if not task or not task["thread"]:
                    continue
                row = {
                    "room": room,
                    "thread_id": task["thread"],
                    "kind": "task",
                    "title": task["title"],
                    "status": task["status"],
                }
            last = (_iso(ms[0].get("at")), newest[0][0])
            out.append((last, {**row, "versions": [str(m["id"]) for m in ms], "last_at": last[0]}))
        return [r for _, r in sorted(out, key=lambda x: x[0], reverse=True)]

    async def _room_latest(self, room: str) -> dict[str | None, dict[str, Any]]:
        """What was said last in each thread (None: the channel), from `room search`'s newest
        pages: a few calls for the whole room, kept (see _kept). A thread quiet for longer than
        those pages reach has no latest line; its row's own change time stands in."""
        return await self._kept(self._latest, room, self._fetch_latest)

    async def _fetch_latest(self, room: str) -> dict[str | None, dict[str, Any]]:
        latest: dict[str | None, dict[str, Any]] = {}
        cursor: str | None = None
        for _ in range(LATEST_PAGES):
            argv = ["room", "search", "--room", room, "--limit", str(LIMIT)]
            got = await _json(*argv, *(["--cursor", cursor] if cursor else []), "--", "")
            if not isinstance(got, dict):
                break
            for h in got.get("hits") or []:
                m = h.get("message") if isinstance(h, dict) else None
                if not isinstance(m, dict):
                    continue
                thread = _thread_of(m.get("episode"))
                if thread not in latest:  # newest first: the first one seen is the latest
                    latest[thread] = {
                        "from": str(m.get("sender_handle") or ""),
                        "text": _first_line(m.get("content")),
                        "at": _iso(m.get("created_at")),
                    }
            cursor = got.get("next_cursor")
            if not cursor:
                break
        return latest

    async def _said_in(self, room: str, q: str) -> set[str | None]:
        """The threads (None: the channel) where something matching ``q`` was said."""
        found: set[str | None] = set()
        cursor: str | None = None
        for _ in range(2):
            argv = ["room", "search", "--room", room, "--limit", str(LIMIT)]
            got = await _json(*argv, *(["--cursor", cursor] if cursor else []), "--", q)
            if not isinstance(got, dict):
                break
            for h in got.get("hits") or []:
                m = h.get("message") if isinstance(h, dict) else None
                if isinstance(m, dict):
                    found.add(_thread_of(m.get("episode")))
            cursor = got.get("next_cursor")
            if not cursor:
                break
        return found

    async def _summary(
        self, room: str, task: dict[str, Any] | None, latest: dict[str, Any] | None
    ) -> dict[str, Any]:
        """A row of the thread list: the channel (``task`` None) or a task."""
        out: dict[str, Any] = {
            "room": room,
            "thread_id": task["thread"] if task else None,
            "kind": "task" if task else "channel",
            "title": task["title"] if task else room,
        }
        if task:
            out["status"] = task["status"]
            if task["owner"]:
                out["owner"] = task["owner"]
        if latest:
            out["latest"] = latest
        updated = task["updated"] if task else "1970-01-01T00:00:00Z"
        out["last_activity"] = max(updated, latest["at"] if latest else updated)
        out["url"] = await self.thread_url(room, out["thread_id"])
        return out

    async def room_threads(self, room: str, search: str) -> dict[str, Any]:
        q = parse_qs(search[1:])
        text = (q.get("q") or [""])[0].strip()
        status = (q.get("status") or [""])[0]
        if status not in ("", "open", "done"):
            raise RelayError(400, "status is open or done")
        limit = _limit(q)
        before = (q.get("before") or [""])[0]
        await self._has_room(room)
        tasks, latest = await asyncio.gather(self._room_tasks(room), self._room_latest(room))
        rows = [
            await self._summary(room, t, latest.get(t["thread"]))
            for t in tasks
            if not status or (t["status"] == "done") == (status == "done")
        ]
        channel = None if status else await self._summary(room, None, latest.get(None))
        if text:
            said = await self._said_in(room, text)
            words = text.lower()
            rows = [r for r in rows if r["thread_id"] in said or words in r["title"].lower()]
            if channel and None not in said and words not in room.lower():
                channel = None
        rows.sort(key=lambda r: r["last_activity"], reverse=True)
        if before:
            rows = [r for r in rows if r["last_activity"] < before]
        # the channel heads the first page, whatever its age
        page = ([channel] if channel and not before else []) + rows
        more = len(page) > limit
        page = page[:limit]
        last_task = next((r for r in reversed(page) if r["kind"] == "task"), None)
        return {"threads": page, "next": last_task["last_activity"] if more and last_task else None}

    async def thread_messages(self, room: str, thread: str, search: str) -> dict[str, Any]:
        q = parse_qs(search[1:])
        limit = _limit(q)
        before = (q.get("before") or [""])[0]
        await self._has_room(room)
        kinds = await self._kind_of(room)
        if thread == "channel":
            query = "in:channel" + (f" before:{before}" if before else "")
            got = await _json("room", "search", "--room", room, "--limit", str(limit), "--", query)
            raw = [
                h["message"]
                for h in (got.get("hits") or [] if isinstance(got, dict) else [])
                if isinstance(h, dict) and isinstance(h.get("message"), dict)
            ]
            total = int(got.get("total") or 0) if isinstance(got, dict) else 0
            more = total > len(raw)
        else:
            argv = ["board", "messages", "--room", room, "--limit", str(limit)]
            code, out, err = await _run(
                ["--json", *argv, *(["--before", before] if before else []), "--", thread]
            )
            if code != 0:
                raise RelayError(404, _said(err) or f'no thread "{thread}" in {room}')
            try:
                got = json.loads(out)
            except ValueError as e:
                raise RelayError(503, "mycelium board messages didn't answer in JSON") from e
            raw = [m for m in got.get("messages") or [] if isinstance(m, dict)]
            more = len(raw) >= limit and bool(got.get("older_before"))
        # the CLI gives newest first; a page reads oldest first
        raw.sort(key=lambda m: _iso(m.get("created_at")))
        messages = [
            {
                "id": str(m.get("id") or ""),
                "from": (who := str(m.get("sender_handle") or "")),
                "kind": "person" if kinds.get(who) == "person" else "agent",
                "at": _iso(m.get("created_at")),
                "text": str(m.get("content") or ""),
            }
            for m in raw
        ]
        return {"messages": messages, "next": messages[0]["at"] if more and messages else None}

    async def room_members(self, room: str) -> list[dict[str, Any]]:
        """The room's members now, for the thread panel's "is working" line."""
        await self._has_room(room)
        return await self._members(room)

    async def interrupt(self, body: Any) -> dict[str, Any]:
        """Stops a working member's turn so it reads a message the person already sent, the way @!
        would have. Mycelium says no unless the message is the person's and mentions the member,
        and the member hasn't read it yet."""
        b = body if isinstance(body, dict) else {}
        room, message_id, handle = b.get("room"), b.get("message_id"), b.get("handle")
        m = _HANDLE.match(handle) if isinstance(handle, str) else None
        if (
            not isinstance(room, str)
            or not room
            or not isinstance(message_id, str)
            or not message_id
            or not m
        ):
            raise RelayError(400, "send { room, message_id, handle }")
        await self._has_room(room)
        code, _, err = await _run(
            ["--json", "room", "interrupt", message_id, f"@{m.group(1)}", "--room", room]
        )
        if code != 0:
            raise RelayError(409, _said(err) or f"couldn't interrupt @{m.group(1)}")
        return {"room": room, "message_id": message_id, "handle": m.group(1)}

    async def new_task(self, body: Any, app: str | None = None) -> dict[str, Any]:
        b = body if isinstance(body, dict) else {}
        room, title, text, context = b.get("room"), b.get("title"), b.get("text"), b.get("context")
        who = b.get("for")
        # context is what was on screen; with nothing open (Home, the Library) there's none
        task_shape = "send { room, title, text }, and context: { token } when something is open"
        if not isinstance(room, str) or not room or not isinstance(title, str) or not title.strip():
            raise RelayError(400, task_shape)
        if not isinstance(text, str) or not _context_ok(context):
            raise RelayError(400, task_shape)
        if who is not None and (not isinstance(who, str) or not _HANDLE.match(who)):
            raise RelayError(400, "for is a handle, such as @design")
        snapshot = b.get("snapshot")
        if snapshot is not None and not isinstance(snapshot, str):
            raise RelayError(400, "snapshot is a PNG data URL")
        await self._has_room(room)
        parts = [text.rstrip(), *(["", context_text(context, app)] if context else [])]
        if snapshot:
            parts.append(await self._upload(room, snapshot))
        owner = _handle(who)
        argv = ["--json", "board", "new", "--room", room]
        argv += ["--body", "\n".join(parts).lstrip("\n")]
        argv += ["--assign", f"@{owner}"] if owner else []
        # options first, then `--`: a title starting with "-" is a title, not a flag
        argv += ["--", title.strip().split("\n", 1)[0]]
        code, out, err = await _run(argv)
        self._tasks.pop(room, None)
        self._latest.pop(room, None)
        self._found.clear()
        if code != 0:
            raise RelayError(502, _said(err) or "mycelium couldn't make the task")
        try:
            made = json.loads(out)
            key, thread = str(made["key"]), _thread_of(made.get("episode"))
        except (ValueError, KeyError, TypeError) as e:
            raise RelayError(502, "mycelium made the task, but didn't say its thread") from e
        if not thread:
            raise RelayError(502, "mycelium made the task, but didn't say its thread")
        at = _iso(made.get("created_at") or made.get("updated_at"))
        task = {
            "key": key,
            "thread": thread,
            "title": str(made.get("title") or title.strip()),
            "status": "working" if owner else "open",
            "owner": owner,
            "updated": at if at != _iso(None) else _now(),
        }
        self._titles[(room, thread)] = (time.monotonic(), key, task["title"])
        return await self._summary(room, task, None)

    async def _thread(self, room: str, thread: str) -> tuple[str, str] | None:
        """A thread's (key, title), or None when the room has no such thread."""
        now = time.monotonic()
        hit = self._titles.get((room, thread))
        if hit and now - hit[0] < 60:
            return hit[1], hit[2]
        code, out, _ = await _run(["--json", "board", "show", "--room", room, "--", thread])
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

    async def post(self, body: Any, app: str | None = None) -> dict[str, Any]:
        b = body if isinstance(body, dict) else {}
        room, thread, text, context = (
            b.get("room"),
            b.get("thread"),
            b.get("text"),
            b.get("context"),
        )
        post_shape = "send { room, text }, and context: { token } when something is open"
        if not isinstance(room, str) or not room or not isinstance(text, str) or not text.strip():
            raise RelayError(400, post_shape)
        if not _context_ok(context):
            raise RelayError(400, post_shape)
        if thread is not None and (not isinstance(thread, str) or not thread):
            raise RelayError(400, "thread is a thread's id")
        snapshot = b.get("snapshot")
        if snapshot is not None and not isinstance(snapshot, str):
            raise RelayError(400, "snapshot is a PNG data URL")

        await self._has_room(room)
        if thread and not await self._thread(room, thread):
            raise RelayError(404, f'no thread "{thread}" in {room}')

        # nothing open on the page: the text alone, with no context block
        parts = [text.rstrip(), *(["", context_text(context, app)] if context else [])]
        if snapshot:
            parts.append(await self._upload(room, snapshot))
        content = "\n".join(parts)
        argv = (
            ["--json", "board", "send", "--room", room, "--body", content, "--", thread]
            if thread
            else ["--json", "room", "send", "--room", room, "--body", content]
        )
        code, out, err = await _run(argv)
        # what was found, and what each thread said last, have changed: the next ask asks again
        self._found.clear()
        self._latest.pop(room, None)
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


def _handle(v: Any) -> str | None:
    """A handle without its @, or None for anything that isn't one."""
    m = _HANDLE.match(v) if isinstance(v, str) else None
    return m.group(1) if m else None


def _status(meta: dict[str, Any], owner: str | None) -> str:
    """A task's state in Mycelium's own words, as `board show` derives it from the row:
    done once resolved, blocked while it names what it waits on, working while someone
    holds it, open otherwise."""
    if meta.get("assignment") == "resolved" or meta.get("status") in ("done", "resolved"):
        return "done"
    if meta.get("blocked_by"):
        return "blocked"
    return "working" if owner else "open"


def _first_line(v: Any) -> str:
    """A message's first line that says something, at most 200 characters."""
    for line in str(v or "").splitlines():
        if line.strip():
            return line.strip()[:200]
    return ""


def _limit(q: dict[str, list[str]]) -> int:
    raw = (q.get("limit") or [""])[0]
    if not raw:
        return PAGE
    if not raw.isdigit() or not 1 <= int(raw) <= MAX_PAGE:
        raise RelayError(400, f"limit is 1 to {MAX_PAGE}")
    return int(raw)


def _now() -> str:
    return datetime.now(UTC).isoformat().replace("+00:00", "Z")


def _iso(v: Any) -> str:
    """ISO 8601, as the CLI gives it; a missing time sorts last."""
    return v if isinstance(v, str) and v else "1970-01-01T00:00:00Z"


def _context_ok(context: Any) -> bool:
    """None (nothing was open on the page), or what was: a dict with its token."""
    return context is None or (isinstance(context, dict) and isinstance(context.get("token"), str))


def context_text(context: dict[str, Any], app: str | None) -> str:
    """The context block a message from the page carries: what was on screen, named,
    and its address in the app (``app``, the page's origin) for Mycelium's chip."""
    tok = str(context["token"])
    url = f"{app.rstrip('/')}/a/{tok.removeprefix('geumul:')}" if app else None
    # a scene's ref names the version on screen (kitchen@v6), as a model's names its hash
    v = scene_version(tok)
    pinned = {**context, "token": f"{tok}@v{v}"} if v else context
    return context_block(pinned, None, place_label(tok), url)


def place_label(ref: str) -> str | None:
    """What a reference is called: a scene's name, or a model's file name, from
    its project on this machine's list; None when it can't be found."""
    named = parse_token(ref)
    if not named:
        return None
    if named.scene:
        return named.scene
    if not named.project or not named.asset:
        return None
    try:
        p = next((x for x in read_registry() if x["slug"] == named.project), None)
        if not p:
            return None
        from geumul.assets.log import AssetLog, log_path

        root = Path(p["path"])
        if not log_path(root).exists():
            return None
        log = AssetLog(root)
        log.refresh()
        a = log.get(named.asset)
        return a.path.rsplit("/", 1)[-1] if a else None
    except (OSError, ValueError):
        return None


def scene_version(ref: str) -> int | None:
    """A scene's newest version, for a reference to a scene (with no version of its own)
    in a project on this machine's list; None for anything else, or a scene with none."""
    named = parse_token(ref)
    if not named or not named.scene or not named.project or named.v is not None or named.sha:
        return None
    try:
        p = next((x for x in read_registry() if x["slug"] == named.project), None)
        if not p:
            return None
        from geumul.scene.files import log_outside, read_lines
        from geumul.scene.versions import versions

        root = Path(p["path"])
        scene = resolve_scene(root, named.scene, root)
        if not scene:
            return None
        log_outside(root, scene)  # what's on screen may be an edit made outside Geumul
        rows = versions(read_lines(root, scene))
        return rows[-1]["v"] if rows else None
    except (OSError, ValueError):
        return None
