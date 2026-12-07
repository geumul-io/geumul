# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""The project list, live. Any geumul command run in a folder adds it to
projects.json, usually from another process while the app is open; the server
watches that file and pushes the list to every open page, so a project shows
up without a reload.

  WS   → { type: "projects", projects }   on every socket, when the list changes

Polled, as the hub polls scenes: a stat of one file each POLL_S. The list also
says when each scene was last edited (Home and every scene list sort by it), so
every SCENES_S it's read afresh, off the event loop, and pushed when it differs:
a scene made, changed through geumul, or written on disk.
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
#: How often the whole list is read again for scenes' changes.
SCENES_S = 3.0


class ProjectList:
    def __init__(self, poll_s: float = POLL_S, scenes_s: float = SCENES_S) -> None:
        self.poll_s = poll_s
        self.scenes_s = scenes_s
        self.listeners: list[Push] = []
        self._seen = _stat_key(registry_path())
        #: The list as last pushed (or first read), to push only a change.
        self._last: list[dict[str, Any]] | None = None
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
        self._push(projects)
        return True

    def scenes_changed(self, projects: list[dict[str, Any]]) -> bool:
        """Pushes the list, read afresh, if it differs from the last one (a scene made or
        edited); whether it did. The first read is only noted: the pages have it already."""
        if self._last is None:
            self._last = projects
            return False
        if projects == self._last:
            return False
        self._push(projects)
        return True

    def _push(self, projects: list[dict[str, Any]]) -> None:
        self._last = projects
        for fn in list(self.listeners):
            with contextlib.suppress(Exception):
                fn({"type": "projects", "projects": projects})

    def start(self) -> None:
        self._task = asyncio.get_running_loop().create_task(self._poll())

    def close(self) -> None:
        if self._task:
            self._task.cancel()
            self._task = None

    async def _poll(self) -> None:
        loop = asyncio.get_running_loop()
        next_scenes = loop.time() + self.scenes_s
        while True:
            await asyncio.sleep(self.poll_s)
            if not self.listeners:
                continue
            if self.check():
                next_scenes = loop.time() + self.scenes_s
            elif loop.time() >= next_scenes:
                next_scenes = loop.time() + self.scenes_s
                try:
                    projects = await asyncio.to_thread(list_projects)
                except ValueError:
                    continue
                self.scenes_changed(projects)
