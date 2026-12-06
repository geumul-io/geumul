# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""The project list, live. Any geumul command run in a folder adds it to
projects.json, usually from another process while the app is open; the server
watches that file and pushes the list to every open page, so a project shows
up without a reload.

  WS   → { type: "projects", projects }   on every socket, when the list changes

Polled, as the hub polls scenes: a stat of one file each POLL_S.
"""

from __future__ import annotations

import asyncio
import contextlib
from collections.abc import Callable
from typing import Any

from geumul.home import list_projects, registry_path
from geumul.server.hub import _stat_key

Push = Callable[[dict[str, Any]], None]

POLL_S = 0.5


class ProjectList:
    def __init__(self, poll_s: float = POLL_S) -> None:
        self.poll_s = poll_s
        self.listeners: list[Push] = []
        self._seen = _stat_key(registry_path())
        self._task: asyncio.Task[None] | None = None

    def watch(self, fn: Push) -> Callable[[], None]:
        self.listeners.append(fn)

        def off() -> None:
            if fn in self.listeners:
                self.listeners.remove(fn)

        return off

    def check(self) -> bool:
        """Pushes the list if projects.json changed since last looked at; whether it did."""
        key = _stat_key(registry_path())
        if key == self._seen:
            return False
        try:
            projects = list_projects()
        except ValueError:
            return False  # half-written or broken: GET /api/projects says why; look again next tick
        self._seen = key
        for fn in list(self.listeners):
            with contextlib.suppress(Exception):
                fn({"type": "projects", "projects": projects})
        return True

    def start(self) -> None:
        self._task = asyncio.get_running_loop().create_task(self._poll())

    def close(self) -> None:
        if self._task:
            self._task.cancel()
            self._task = None

    async def _poll(self) -> None:
        while True:
            await asyncio.sleep(self.poll_s)
            if self.listeners:
                self.check()
