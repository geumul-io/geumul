# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""The warm half of `geumul render`, as src/render/engine.ts runs it: a
headless Chromium holding the render page (web/render.html) open inside the
server. Launching the browser and loading the page cost about a second, once;
after that a render is a scene update and a draw. The browser closes after
GEUMUL_RENDER_IDLE_MS (15 minutes) with nothing to do and opens again on the
next render. Jobs run one at a time, on one page.
"""

from __future__ import annotations

import asyncio
import contextlib
import os
import time
from collections.abc import Awaitable, Callable
from typing import Any, TypeVar

from geumul.setup.browser import launch_chromium

T = TypeVar("T")

#: Runs in the page, where `geumul` is on the global object (web/src/render/main.ts).
CALL = "([f, a]) => globalThis.geumul[f](a)"


def idle_s() -> float:
    return float(os.environ.get("GEUMUL_RENDER_IDLE_MS", 15 * 60 * 1000)) / 1000


class PageCalls:
    """What a job gets to call: the render page's functions."""

    def __init__(self, page: Any) -> None:
        self._page = page

    async def _call(self, fn: str, arg: Any) -> Any:
        return await self._page.evaluate(CALL, [fn, arg])

    async def frame(self, job: dict[str, Any]) -> dict[str, Any] | None:
        return await self._call("frame", job)

    async def render(self, job: dict[str, Any]) -> dict[str, Any]:
        return await self._call("render", job)

    async def compose(self, job: dict[str, Any]) -> str:
        return await self._call("compose", job)

    async def gif(self, job: dict[str, Any]) -> str:
        return await self._call("gif", job)

    async def strip(self, job: dict[str, Any]) -> dict[str, Any]:
        return await self._call("strip", job)

    async def video_start(self, job: dict[str, Any]) -> None:
        await self._call("videoStart", job)

    async def video_end(self) -> dict[str, Any]:
        return await self._call("videoEnd", None)

    async def studio_environment(self, width: int) -> str:
        return await self._call("studioEnvironment", width)

    async def export_glb(self, job: dict[str, Any]) -> dict[str, Any]:
        return await self._call("exportGlb", job)

    async def run_checks(self, job: dict[str, Any]) -> dict[str, Any]:
        return await self._call("runChecks", job)

    async def fit_layout(self, job: dict[str, Any]) -> dict[str, Any]:
        return await self._call("fitLayout", job)

    async def measure(self, job: dict[str, Any]) -> dict[str, Any]:
        return await self._call("measure", job)


class RenderEngine:
    def __init__(self, base_url: str) -> None:
        #: The server's own URL, where render.html is served.
        self.base_url = base_url
        self.which: str | None = None
        self.renders = 0
        self._pw: Any = None
        self._browser: Any = None
        self._page: Any = None
        self._lock = asyncio.Lock()
        self._idle: asyncio.TimerHandle | None = None

    async def run(self, job: Callable[[PageCalls], Awaitable[T]]) -> tuple[T, bool, float]:
        """Runs ``job`` with the page, after any job before it: (its value,
        whether this call had to start the browser, how long that took in ms).
        A failed job doesn't stop the ones after it."""
        async with self._lock:
            if self._idle:
                self._idle.cancel()
            t0 = time.perf_counter()
            cold = self._page is None or self._page.is_closed() or not self._browser.is_connected()
            if cold:
                await self._start()
            start_ms = (time.perf_counter() - t0) * 1000 if cold else 0
            try:
                value = await job(PageCalls(self._page))
                self.renders += 1
                return value, cold, start_ms
            finally:
                loop = asyncio.get_running_loop()
                self._idle = loop.call_later(idle_s(), lambda: loop.create_task(self.close()))

    async def _start(self) -> None:
        await self.close()
        from playwright.async_api import async_playwright

        self._pw = await async_playwright().start()
        self._browser, self.which = await launch_chromium(self._pw.chromium)
        page = await self._browser.new_page(
            viewport={"width": 800, "height": 600}, device_scale_factor=1
        )
        errors: list[str] = []
        page.on("pageerror", lambda e: errors.append(str(e)))
        await page.goto(self.base_url.rstrip("/") + "/render.html")
        try:
            await page.wait_for_selector("body[data-ready]", state="attached", timeout=15_000)
        except Exception:  # noqa: BLE001 - said as the page not starting
            raise RuntimeError(
                f"the render page didn't start{f': {errors[0]}' if errors else ''}"
            ) from None
        self._page = page

    async def close(self) -> None:
        if self._idle:
            self._idle.cancel()
            self._idle = None
        browser, pw = self._browser, self._pw
        self._browser = self._page = self._pw = None
        if browser is not None:
            with contextlib.suppress(Exception):
                await browser.close()
        if pw is not None:
            with contextlib.suppress(Exception):
                await pw.stop()
