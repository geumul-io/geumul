# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""Who is working in a room right now, for the thread panel's "is working" line.

The hub raises ``agent_activity`` frames when an agent starts a turn and when it
ends one. They're never saved in the room, so only a live stream has them, and
geumul reaches Mycelium only through its CLI: ``mycelium room watch --activity
--json --all`` prints them, one JSON object a line, beside every message said in
the room (a message from an agent is its turn ending, whatever the frames say).

One watch runs per room while a page looks at it, and stops when the last page
does. What it hears goes to each page as it comes, over the page's live socket:

    {"type": "room-activity", "room", "handle", "state": "responding"|"done",
     "thread": <thread id, or null for the channel>, "ttl_s", "task": {"key", "title"}|null}
    {"type": "room-said", "room", "handle", "thread"}

A page that starts looking mid-turn is sent the turns still running first.

A CLI older than ``--activity`` (Mycelium before 3.1.7) runs no watch at all: the
page goes by members' working status, which it reads anyway, and says nothing
about it (lead, adce7efe).
"""

from __future__ import annotations

import asyncio
import contextlib
import json
import time
from collections.abc import Callable
from typing import Any

from geumul.server.mycelium import Relay, RelayError, _cli_command, _handle, _thread_of

#: The hub's own, when a frame carries none.
DEFAULT_TTL_S = 90.0
#: The longest frame line read: a message said in the room comes whole.
LINE_LIMIT = 4 * 1024 * 1024
#: A watch that ends while a page still looks is run again after this, doubling to the most.
RETRY_S = 2.0
RETRY_MAX_S = 60.0

Send = Callable[[dict[str, Any]], None]


class _Room:
    def __init__(self) -> None:
        self.pages: list[Send] = []
        self.task: asyncio.Task[None] | None = None
        #: handle -> (the frame sent for its turn, when it's dropped if nothing more is heard)
        self.turns: dict[str, tuple[dict[str, Any], float]] = {}


class RoomActivity:
    """One per server: the rooms' watches, each shared by the pages looking at its room."""

    def __init__(self, relay: Relay) -> None:
        self._relay = relay
        self._rooms: dict[str, _Room] = {}
        self._can: bool | None = None
        #: every watch until it has ended: one stopped as its last page left still has its CLI to wait for
        self._tasks: set[asyncio.Task[None]] = set()

    async def supported(self) -> bool:
        """Whether this CLI's `room watch` has --activity, asked once."""
        if self._can is None:
            from geumul.server.mycelium import _run

            try:
                code, out, _ = await _run(["room", "watch", "--help"])
                self._can = code == 0 and "--activity" in out
            except RelayError:
                return False  # no CLI just now: asked again next time
        return self._can

    def watch(self, room: str, send: Send) -> Callable[[], None]:
        """Sends `send` what's heard in `room` until the returned call."""
        r = self._rooms.setdefault(room, _Room())
        r.pages.append(send)
        now = time.monotonic()
        for frame, until in list(r.turns.values()):
            if until > now:
                send(frame)
        if r.task is None or r.task.done():
            r.task = asyncio.get_running_loop().create_task(self._run(room, r))
            self._tasks.add(r.task)
            r.task.add_done_callback(self._tasks.discard)

        def off() -> None:
            with contextlib.suppress(ValueError):
                r.pages.remove(send)
            if not r.pages:
                if r.task:
                    r.task.cancel()
                self._rooms.pop(room, None)

        return off

    async def close(self) -> None:
        tasks = list(self._tasks)
        self._rooms.clear()
        for t in tasks:
            if not t.cancelling():  # one already stopping is waiting for its CLI to end: let it
                t.cancel()
        for t in tasks:
            with contextlib.suppress(BaseException):
                await t

    def _tell(self, r: _Room, m: dict[str, Any]) -> None:
        for send in list(r.pages):
            send(m)

    def _heard(self, room: str, r: _Room, frame: Any) -> None:
        if not isinstance(frame, dict):
            return
        kind = frame.get("message_type") or frame.get("type")
        if kind == "agent_activity":
            handle = _handle(frame.get("handle") or frame.get("sender_handle"))
            state = frame.get("state")
            if not handle or state not in ("responding", "done"):
                return
            ttl = frame.get("ttl_s")
            ttl_s = float(ttl) if isinstance(ttl, int | float) and ttl > 0 else DEFAULT_TTL_S
            task = frame.get("task")
            m = {
                "type": "room-activity",
                "room": room,
                "handle": handle,
                "state": state,
                "thread": _thread_of(frame.get("episode")),
                "ttl_s": ttl_s,
                "task": (
                    {"key": task["key"], "title": task["title"]}
                    if isinstance(task, dict)
                    and isinstance(task.get("key"), str)
                    and isinstance(task.get("title"), str)
                    else None
                ),
            }
            if state == "responding":
                r.turns[handle.lower()] = (m, time.monotonic() + ttl_s)
            else:
                r.turns.pop(handle.lower(), None)
            self._tell(r, m)
            return
        handle = _handle(frame.get("sender_handle"))
        if handle and isinstance(frame.get("content"), str):
            r.turns.pop(handle.lower(), None)
            m = {
                "type": "room-said",
                "room": room,
                "handle": handle,
                "thread": _thread_of(frame.get("episode")),
            }
            self._tell(r, m)

    async def _run(self, room: str, r: _Room) -> None:
        try:
            await self._relay._has_room(
                room
            )  # one of the person's rooms, so the CLI is asked of no other
        except RelayError:
            return
        if not await self.supported():
            return
        cmd = _cli_command()
        if cmd is None:
            return
        wait = RETRY_S
        while r.pages:
            started = time.monotonic()
            try:
                proc = await asyncio.create_subprocess_exec(
                    *cmd,
                    "--json",
                    "room",
                    "watch",
                    "--room",
                    room,
                    "--activity",
                    "--all",
                    stdin=asyncio.subprocess.DEVNULL,
                    stdout=asyncio.subprocess.PIPE,
                    stderr=asyncio.subprocess.DEVNULL,
                    limit=LINE_LIMIT,
                )
            except (FileNotFoundError, PermissionError):
                return
            try:
                assert proc.stdout
                while line := await proc.stdout.readline():
                    with contextlib.suppress(ValueError):
                        self._heard(room, r, json.loads(line))
            except ValueError:
                pass  # a line past LINE_LIMIT: start over
            finally:
                if proc.returncode is None:
                    with contextlib.suppress(ProcessLookupError):
                        proc.terminate()
                    try:
                        await asyncio.wait_for(proc.wait(), 5)
                    except TimeoutError:
                        with contextlib.suppress(ProcessLookupError):
                            proc.kill()
                        await proc.wait()
            # a watch that ran a while was fine: start the wait over
            if time.monotonic() - started > RETRY_MAX_S:
                wait = RETRY_S
            await asyncio.sleep(wait)
            wait = min(wait * 2, RETRY_MAX_S)
