# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""An open page hears the project list change (lead, b40dad64): a command run
in a folder while the app is open adds it, and the page shows it with no reload."""

from __future__ import annotations

import asyncio
from pathlib import Path

import aiohttp
import pytest

from geumul.home import register_project
from geumul.server.app import start_app_server
from geumul.server.projects import ProjectList


@pytest.fixture
def web(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    root = tmp_path / "web"
    root.mkdir()
    (root / "index.html").write_text("<!doctype html><title>geumul</title>")
    monkeypatch.setenv("GEUMUL_WEB_DIR", str(root))


def repo(home: Path, name: str) -> Path:
    r = home / name
    (r / ".git").mkdir(parents=True)
    return r


@pytest.mark.usefixtures("web")
def test_every_open_page_hears_a_project_added_or_forgotten(home: Path) -> None:
    async def go() -> None:
        server = await start_app_server(port=0)
        own = f"http://127.0.0.1:{server.port}"
        try:
            async with (
                aiohttp.ClientSession() as s,
                s.ws_connect(f"{server.url}api/live", origin=own) as ws,
            ):
                assert (await ws.receive_json(timeout=3))["type"] == "hello"
                # As `geumul app` in another terminal does, while this page is open.
                register_project(repo(home, "playground"))
                m = await ws.receive_json(timeout=3)
                assert m["type"] == "projects"
                assert [(p["slug"], p["missing"]) for p in m["projects"]] == [("playground", False)]
                await s.post(f"{server.url}api/projects/playground/forget", headers={"Origin": own})
                m = await ws.receive_json(timeout=3)
                assert (m["type"], m["projects"]) == ("projects", [])
        finally:
            await server.close()

    asyncio.run(go())


def test_pushes_only_on_a_change_and_skips_a_broken_file(home: Path) -> None:
    heard: list[list[str]] = []
    lst = ProjectList()
    off = lst.watch(lambda m: heard.append([p["slug"] for p in m["projects"]]))
    assert not lst.check()
    register_project(repo(home, "a"))
    assert lst.check() and not lst.check()
    (home / ".geumul" / "projects.json").write_text("{ half")
    assert not lst.check()
    with pytest.raises(ValueError):  # still broken: registering refuses
        register_project(repo(home, "b"))
    assert not lst.check()
    off()
    (home / ".geumul" / "projects.json").write_text('{"version": 1, "projects": []}\n')
    assert lst.check()  # nobody listening any more: noted, not sent
    assert heard == [["a"]]


def test_a_scene_made_or_edited_pushes_the_list_with_its_time(home: Path) -> None:
    from geumul.home import list_projects

    heard: list[dict] = []
    lst = ProjectList()
    lst.watch(lambda m: heard.append({p["slug"]: p["edited"] for p in m["projects"]}))
    root = repo(home, "shop")
    (root / "scenes").mkdir()
    register_project(root)
    assert lst.check()  # the project, with no scenes
    assert not lst.scenes_changed(list_projects())  # the same list: nothing sent
    (root / "scenes" / "desk.scene.json").write_text('{"geumul": 1}')
    assert lst.scenes_changed(list_projects())  # a scene made
    assert list(heard[-1]["shop"]) == ["desk"]
    assert not lst.scenes_changed(list_projects())
