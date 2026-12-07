# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""A project's Mycelium room (lead, 2a0e7c21 and 683b48fa): `mycelium.room` in the
project's own .geumul/config.toml, listed as `room` on the project, and set by the
app's page when it asks "which room?"."""

from __future__ import annotations

import asyncio
import tomllib
from collections.abc import Awaitable, Callable
from pathlib import Path

import aiohttp
import pytest

from geumul.home import add_folder
from geumul.server.app import AppServer, start_app_server


@pytest.fixture
def web(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    root = tmp_path / "web"
    root.mkdir()
    (root / "index.html").write_text("<!doctype html><title>geumul</title>")
    monkeypatch.setenv("GEUMUL_WEB_DIR", str(root))


def serve(test: Callable[[AppServer, aiohttp.ClientSession], Awaitable[None]]) -> None:
    async def go() -> None:
        server = await start_app_server(port=0)
        try:
            async with aiohttp.ClientSession() as s:
                await test(server, s)
        finally:
            await server.close()

    asyncio.run(go())


@pytest.mark.usefixtures("web")
def test_the_room_is_the_projects_own_setting_set_from_the_app(home: Path) -> None:
    chair = home / "chair"
    chair.mkdir()
    add_folder(str(chair))
    config = chair / ".geumul" / "config.toml"
    # the user's config never names a project's room
    (home / ".geumul" / "config.toml").write_text('[mycelium]\nroom = "everything"\n')

    async def t(server: AppServer, s: aiohttp.ClientSession) -> None:
        app = {"Origin": f"http://127.0.0.1:{server.port}", "Sec-Fetch-Site": "same-origin"}
        projects = f"{server.url}api/projects"
        url = f"{projects}/chair/room"

        async def listed() -> str | None:
            (p,) = (await (await s.get(projects)).json())["projects"]
            return p["room"]

        assert await listed() is None

        r = await s.post(url, json={"room": " furniture-kit "}, headers=app)
        assert r.status == 200
        got = await r.json()
        assert (got["slug"], got["room"]) == ("chair", "furniture-kit")
        assert tomllib.loads(config.read_text())["mycelium"] == {"room": "furniture-kit"}
        assert await listed() == "furniture-kit"

        # the project's other settings stay as they were
        config.write_text('[user]\nname = "julia"\n\n[mycelium]\nroom = "furniture-kit"\n')
        r = await s.post(url, json={"room": None}, headers=app)
        assert (r.status, (await r.json())["room"]) == (200, None)
        assert tomllib.loads(config.read_text()) == {"user": {"name": "julia"}}
        assert await listed() is None

        # the app or the CLI, never another site; a room's name or null; a project on the list
        evil = {"Origin": "https://evil.example"}
        assert (await s.post(url, json={"room": "x"}, headers=evil)).status == 403
        for bad in ({}, {"room": 3}, {"room": "  "}):
            assert (await s.post(url, json=bad, headers=app)).status == 400
        r = await s.post(url, data="x", headers={**app, "Content-Type": "text/plain"})
        assert r.status == 415
        gone = await s.post(f"{projects}/nowhere/room", json={"room": "x"}, headers=app)
        assert gone.status == 404
        assert not config.read_text().count("room")

    serve(t)
