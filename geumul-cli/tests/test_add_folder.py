# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""The app's first launch (lead, 272d4c33): a project's top folder is its git
top level, else the nearest folder with a .geumul/; adding a folder, by path or
by the machine's own picker, and copying the example."""

from __future__ import annotations

import asyncio
import os
import sys
from collections.abc import Awaitable, Callable
from pathlib import Path
from typing import Any

import aiohttp
import pytest

from geumul.home import FolderRefused, add_example, add_folder, project_root, read_registry
from geumul.server.app import AppServer, start_app_server
from geumul.server.picker import NoPicker, Picker, PickerBusy, picker_command

# ── which folder is a project's top ───────────────────────────────────────────


def test_a_git_repository_is_a_project_and_wins_over_a_geumul_folder(tmp_path: Path) -> None:
    repo = tmp_path / "repo"
    (repo / ".git").mkdir(parents=True)
    (repo / "sub" / ".geumul").mkdir(parents=True)
    (repo / "sub" / "deep").mkdir()
    assert project_root(repo / "sub" / "deep") == repo


def test_a_folder_with_its_own_settings_in_a_repository_is_a_project(tmp_path: Path) -> None:
    # issue #155: a project in a repository's subfolder, with its .geumul/config.toml
    repo = tmp_path / "repo"
    (repo / ".git").mkdir(parents=True)
    (repo / ".geumul").mkdir()
    (repo / "geumul" / ".geumul").mkdir(parents=True)
    (repo / "geumul" / ".geumul" / "config.toml").write_text("")
    (repo / "geumul" / "scenes").mkdir()
    assert project_root(repo / "geumul" / "scenes") == repo / "geumul"
    assert project_root(repo / "geumul") == repo / "geumul"
    assert project_root(repo) == repo


def test_without_git_the_nearest_folder_with_a_geumul_folder_is(home: Path) -> None:
    chair = home / "Desktop" / "chair"
    (chair / ".geumul").mkdir(parents=True)
    (chair / "scenes").mkdir()
    assert project_root(chair / "scenes") == chair
    assert project_root(home / "Desktop") is None


def test_geumuls_own_folder_doesnt_make_the_home_folder_a_project(home: Path) -> None:
    (home / ".geumul").mkdir()
    (home / "Desktop").mkdir()
    assert project_root(home / "Desktop") is None


def test_a_geumul_folder_above_the_home_folder_doesnt_count(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # A stray /Users/.geumul must not make every folder of every person a project.
    users = tmp_path / "Users"
    julia = users / "julia"
    (julia / "Desktop").mkdir(parents=True)
    (users / ".geumul").mkdir()
    monkeypatch.setenv("HOME", str(julia))
    monkeypatch.setenv("GEUMUL_HOME", str(tmp_path / "elsewhere"))
    assert project_root(julia / "Desktop") is None
    # Nor does the home folder's own, when geumul keeps its folder elsewhere.
    (julia / ".geumul").mkdir()
    assert project_root(julia / "Desktop") is None


# ── adding a folder ───────────────────────────────────────────────────────────


def test_adds_a_plain_folder_and_marks_it_so_commands_find_it(home: Path) -> None:
    chair = home / "Desktop" / "chair"
    (chair / "scenes").mkdir(parents=True)
    (chair / "scenes" / "seat.scene.json").write_text('{ "geumul": 1 }')
    entry = add_folder(str(chair))
    assert (entry["slug"], entry["path"], entry["missing"], entry["scenes"]) == (
        "chair",
        str(chair),
        False,
        ["seat"],
    )
    assert (chair / ".geumul").is_dir()
    assert project_root(chair / "scenes") == chair
    # Twice is the same project, not a second one.
    assert add_folder(str(chair) + "/")["slug"] == "chair"
    assert [p["slug"] for p in read_registry()] == ["chair"]


def test_adds_the_top_of_the_repository_a_folder_is_in(home: Path) -> None:
    repo = home / "code" / "shelf"
    (repo / ".git").mkdir(parents=True)
    (repo / "models").mkdir()
    assert add_folder(str(repo / "models"))["path"] == str(repo)


@pytest.mark.parametrize(
    ("given", "says"),
    [
        (None, "Give the folder's full path."),
        ("relative/folder", "Give the folder's full path."),
        ("/no/such/folder/here", "That folder doesn't exist."),
        ("FILE", "That's a file; choose the folder it's in."),
        ("HOME", "That's your whole home folder; choose a folder inside it."),
        ("/", "That's the whole disk; choose a folder inside it."),
    ],
)
def test_refuses_in_plain_words(home: Path, given: str | None, says: str) -> None:
    (home / "notes.txt").write_text("hi")
    path = {"FILE": str(home / "notes.txt"), "HOME": str(home)}.get(given or "", given)
    with pytest.raises(FolderRefused) as e:
        add_folder(path)
    assert str(e.value) == says
    assert read_registry() == []


# ── the example ───────────────────────────────────────────────────────────────


@pytest.fixture
def example(tmp_path: Path) -> Path:
    src = tmp_path / "package-example"
    (src / "scenes").mkdir(parents=True)
    (src / "scenes" / "example.scene.json").write_text('{ "geumul": 1 }')
    (src / "README.md").write_text("# The example\n")
    (src / "__init__.py").write_text("")
    return src


def test_copies_the_example_into_a_new_folder_once(home: Path, example: Path) -> None:
    (home / "geumul-example").mkdir()  # something of the person's already has the name
    entry = add_example(example)
    dest = home / "geumul-example-2"
    assert (entry["path"], entry["slug"], entry["scenes"]) == (
        str(dest),
        "geumul-example-2",
        ["example"],
    )
    assert (dest / "README.md").is_file() and not (dest / "__init__.py").exists()
    assert project_root(dest / "scenes") == dest
    # Asked again, it's the same copy.
    assert add_example(example)["path"] == str(dest)
    assert len(read_registry()) == 1


# ── the picker ────────────────────────────────────────────────────────────────


def test_the_picker_for_each_machine(monkeypatch: pytest.MonkeyPatch) -> None:
    assert picker_command("darwin", {})[0] == "osascript"
    with pytest.raises(NoPicker, match="no screen"):
        picker_command("linux", {})
    monkeypatch.setattr(
        "shutil.which", lambda name: f"/usr/bin/{name}" if name == "kdialog" else None
    )
    assert picker_command("linux", {"DISPLAY": ":0"})[:2] == ["kdialog", "--getexistingdirectory"]
    monkeypatch.setattr("shutil.which", lambda name: None)
    with pytest.raises(NoPicker, match="zenity or kdialog"):
        picker_command("linux", {"WAYLAND_DISPLAY": "wayland-0"})


def sh(script: str) -> list[str]:
    return ["/bin/sh", "-c", script]


@pytest.mark.skipif(sys.platform == "win32", reason="a POSIX shell stands in for the picker")
def test_picks_cancels_and_opens_one_at_a_time() -> None:
    async def go() -> None:
        assert (
            await Picker(sh("echo '/Users/julia/Desktop/chair/'")).pick()
            == "/Users/julia/Desktop/chair"
        )
        assert await Picker(sh("exit 1")).pick() is None
        assert (
            await Picker(sh("echo 'execution error: User canceled. (-128)' >&2; exit 1")).pick()
            is None
        )
        with pytest.raises(NoPicker, match="didn't open"):
            await Picker(sh("echo 'cannot open display' >&2; exit 3")).pick()
        slow = Picker(sh("sleep 5"))
        first = asyncio.ensure_future(slow.pick())
        await asyncio.sleep(0.2)
        with pytest.raises(PickerBusy):
            await slow.pick()
        # The page going away closes its picker, and frees the next.
        first.cancel()
        with pytest.raises(asyncio.CancelledError):
            await first
        assert not slow._open

    asyncio.run(go())


# ── through the server ────────────────────────────────────────────────────────


@pytest.fixture
def web(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    root = tmp_path / "web"
    root.mkdir()
    (root / "index.html").write_text("<!doctype html><title>geumul</title>")
    monkeypatch.setenv("GEUMUL_WEB_DIR", str(root))


def serve(test: Callable[[AppServer, aiohttp.ClientSession], Awaitable[None]], **opts: Any) -> None:
    async def go() -> None:
        server = await start_app_server(port=0, **opts)
        try:
            async with aiohttp.ClientSession() as s:
                await test(server, s)
        finally:
            await server.close()

    asyncio.run(go())


@pytest.mark.usefixtures("web")
def test_the_routes(home: Path, example: Path) -> None:
    chair = home / "chair"
    chair.mkdir()

    async def t(server: AppServer, s: aiohttp.ClientSession) -> None:
        app = {"Origin": f"http://127.0.0.1:{server.port}", "Sec-Fetch-Site": "same-origin"}
        url = f"{server.url}api/projects"
        r = await s.post(url, json={"path": str(chair)}, headers=app)
        assert r.status == 200
        assert (await r.json())["slug"] == "chair"
        r = await s.post(url, json={"path": str(home)}, headers=app)
        assert (r.status, await r.json()) == (
            400,
            {"error": "That's your whole home folder; choose a folder inside it."},
        )
        # Another site may not; nor a body that isn't JSON.
        r = await s.post(url, json={"path": str(chair)}, headers={"Origin": "https://evil.example"})
        assert r.status == 403
        r = await s.post(url, data="x", headers={**app, "Content-Type": "text/plain"})
        assert r.status == 415
        # The picker: the folder chosen is added; Cancel is no project, not an error.
        r = await s.post(f"{url}/pick", json={}, headers=app)
        assert (r.status, (await r.json())["project"]["path"]) == (200, str(chair))
        r = await s.post(f"{url}/example", headers=app)  # a bare POST, as the page sends
        assert (r.status, (await r.json())["path"]) == (200, str(home / "geumul-example"))
        r = await s.post(f"{url}/example", data="x", headers={**app, "Content-Type": "text/plain"})
        assert r.status == 415
        # The CLI may too, as with set.
        r = await s.get(url)
        assert [p["slug"] for p in (await r.json())["projects"]] == ["chair", "geumul-example"]

    serve(t, picker=Picker(sh(f"echo '{chair}/'")), example=example)

    async def cancelled(server: AppServer, s: aiohttp.ClientSession) -> None:
        r = await s.post(f"{server.url}api/projects/pick")
        assert (r.status, await r.json()) == (200, {"project": None})

    serve(cancelled, picker=Picker(sh("exit 1")))


@pytest.mark.usefixtures("web")
def test_no_picker_on_this_machine_is_501(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr("geumul.server.picker.sys.platform", "linux")
    for name in ("DISPLAY", "WAYLAND_DISPLAY"):
        monkeypatch.delenv(name, raising=False)

    async def t(server: AppServer, s: aiohttp.ClientSession) -> None:
        r = await s.post(f"{server.url}api/projects/pick", json={})
        assert (r.status, await r.json()) == (
            501,
            {"error": "This computer has no screen to show a folder picker on."},
        )

    serve(t)


def test_commands_run_in_an_added_folder_find_it(
    home: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    from geumul.caller import project

    chair = home / "chair"
    (chair / "scenes").mkdir(parents=True)
    add_folder(str(chair))
    monkeypatch.chdir(chair / "scenes")
    assert project(None).value == chair
    assert os.path.isdir(chair / ".geumul")


def test_adding_a_subfolder_with_its_own_geumul_folder_makes_it_a_project(home: Path) -> None:
    # #155: "Add a folder…" and `geumul project add` agree with project_root
    repo = home / "code" / "robot"
    (repo / ".git").mkdir(parents=True)
    sub = repo / "geumul"
    (sub / ".geumul").mkdir(parents=True)
    assert project_root(sub) == repo
    assert add_folder(str(sub))["path"] == str(sub)
    assert (sub / ".geumul" / "config.toml").is_file()
    assert project_root(sub / "scenes") == sub
    # a config.toml already there is left as it is
    (sub / ".geumul" / "config.toml").write_text('[mycelium]\nroom = "x"\n')
    add_folder(str(sub))
    assert "room" in (sub / ".geumul" / "config.toml").read_text()


def test_adding_a_plain_subfolder_of_a_repository_adds_the_repository(home: Path) -> None:
    repo = home / "code" / "robot"
    (repo / ".git").mkdir(parents=True)
    (repo / "src").mkdir()
    assert add_folder(str(repo / "src"))["path"] == str(repo)
    assert not (repo / "src" / ".geumul").exists()
