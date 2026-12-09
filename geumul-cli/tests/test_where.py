# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""Where a scene lives (#163): another checkout's scenes, showing a file in the file
manager (only a listed project's, only from the app's page), and `geumul find`."""

from __future__ import annotations

import asyncio
import json
import subprocess
from pathlib import Path
from typing import Any

import aiohttp
import pytest

from conftest import LAST, Run
from geumul import checkouts
from geumul.home import add_folder, register_project
from geumul.server.app import start_app_server

SCENE = '{ "geumul": 1, "units": "m", "objects": {} }\n'


def _git(*args: str, cwd: Path) -> None:
    subprocess.run(["git", *args], cwd=cwd, check=True, capture_output=True)


@pytest.fixture
def repo(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> dict[str, Path]:
    """A listed project in git, and a worktree of it (an agent's) with a scene of its own."""
    main = tmp_path / "studio"
    (main / "scenes").mkdir(parents=True)
    (main / "scenes" / "kitchen.scene.json").write_text(SCENE)
    _git("init", "-q", cwd=main)
    _git(
        "-c",
        "user.name=t",
        "-c",
        "user.email=t@t",
        "commit",
        "-q",
        "--allow-empty",
        "-m",
        "i",
        cwd=main,
    )
    agent = tmp_path / "studio-agent"
    _git("worktree", "add", "-q", str(agent), cwd=main)
    (agent / "scenes").mkdir()
    (agent / "scenes" / "kitchen-night.scene.json").write_text(SCENE)
    monkeypatch.chdir(main)
    register_project(main)
    checkouts.forget_cache()
    return {"main": main, "agent": agent}


def test_another_checkouts_scenes_are_found(repo: dict[str, Path]) -> None:
    found = checkouts.other_checkouts(repo["main"])
    assert found == [{"path": str(repo["agent"]), "scenes": ["scenes/kitchen-night.scene.json"]}]
    # once it's on the list (its "Add it": asked for, so it is added), it isn't another checkout any more
    add_folder(str(repo["agent"]))
    checkouts.forget_cache()
    assert checkouts.other_checkouts(repo["main"]) == []


def test_a_checkout_without_scenes_isnt_named(repo: dict[str, Path]) -> None:
    (repo["agent"] / "scenes" / "kitchen-night.scene.json").unlink()
    assert checkouts.other_checkouts(repo["main"]) == []


def test_outside_git_there_are_no_checkouts(tmp_path: Path) -> None:
    assert checkouts.worktrees(tmp_path) == []


def test_only_a_listed_projects_files_are_shown(repo: dict[str, Path], tmp_path: Path) -> None:
    kitchen = repo["main"] / "scenes" / "kitchen.scene.json"
    assert checkouts.reveal_target(str(kitchen)) == kitchen.resolve()
    (tmp_path / "secret.txt").write_text("x")
    (repo["main"] / "link").symlink_to(tmp_path / "secret.txt")
    for refused in [
        str(repo["main"] / ".." / "secret.txt"),  # .. out of the project
        str(repo["main"] / "link"),  # a symlink out of it
        str(repo["agent"] / "scenes" / "kitchen-night.scene.json"),  # not on the list
        "scenes/kitchen.scene.json",  # not a full path
        str(repo["main"] / "nothing-here"),
        None,
    ]:
        with pytest.raises(checkouts.RevealRefused):
            checkouts.reveal_target(refused)


def test_showing_a_file_never_opens_it(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    f = tmp_path / "a.scene.json"
    f.write_text(SCENE)
    monkeypatch.setattr(checkouts.sys, "platform", "darwin")
    assert checkouts.reveal_command(f) == ["open", "-R", str(f)]
    monkeypatch.setattr(checkouts.sys, "platform", "win32")
    assert checkouts.reveal_command(f) == ["explorer", f"/select,{f}"]
    monkeypatch.setattr(checkouts.sys, "platform", "linux")
    monkeypatch.setattr(
        checkouts.shutil, "which", lambda name: "/usr/bin/xdg-open" if name == "xdg-open" else None
    )
    # xdg-open would open the file itself, so it's given the folder
    assert checkouts.reveal_command(f) == ["xdg-open", str(tmp_path)]
    monkeypatch.setattr(checkouts.shutil, "which", lambda name: None)
    assert checkouts.reveal_command(f) is None


def test_the_routes(repo: dict[str, Path], tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    # A stand-in for the built app, as test_server's tests have: no npm run build needed.
    web = tmp_path / "web"
    web.mkdir()
    (web / "index.html").write_text("<!doctype html><title>geumul</title>")
    monkeypatch.setenv("GEUMUL_WEB_DIR", str(web))
    shown: list[Path] = []
    monkeypatch.setattr("geumul.server.app.reveal", lambda p: shown.append(p) or True)
    kitchen = str(repo["main"] / "scenes" / "kitchen.scene.json")

    async def go() -> None:
        server = await start_app_server(port=0)
        own = {"Origin": f"http://127.0.0.1:{server.port}", "Sec-Fetch-Site": "same-origin"}
        try:
            async with aiohttp.ClientSession() as s:
                r = await s.get(f"{server.url}api/projects/studio/checkouts")
                assert r.status == 200
                body: dict[str, Any] = await r.json()
                assert body["checkouts"][0]["path"] == str(repo["agent"])
                assert (await s.get(f"{server.url}api/projects/nope/checkouts")).status == 404

                r = await s.post(f"{server.url}api/reveal", json={"path": kitchen}, headers=own)
                assert r.status == 200 and shown == [Path(kitchen).resolve()]
                # the CLI, or another site, can't ask
                assert (
                    await s.post(f"{server.url}api/reveal", json={"path": kitchen})
                ).status == 403
                other = {"Origin": "https://evil.example", "Sec-Fetch-Site": "cross-site"}
                assert (
                    await s.post(f"{server.url}api/reveal", json={"path": kitchen}, headers=other)
                ).status == 403
                r = await s.post(
                    f"{server.url}api/reveal", json={"path": "/etc/passwd"}, headers=own
                )
                assert r.status == 404 and len(shown) == 1
        finally:
            await server.close()

    asyncio.run(go())


def test_find_names_the_project_and_the_file(
    repo: dict[str, Path], tmp_path: Path, geumul: Run
) -> None:
    second = tmp_path / "props"
    (second / "scenes").mkdir(parents=True)
    (second / ".git").mkdir()
    (second / "scenes" / "kitchen-props.scene.json").write_text(SCENE)
    register_project(second)
    code, out, _ = geumul("--json", "find", "KITCHEN")
    assert code == 0
    got = [(m["project"], m["kind"], m["path"], m["listed"]) for m in json.loads(out)["matches"]]
    assert got == [
        ("studio", "scene", "scenes/kitchen.scene.json", True),
        ("props", "scene", "scenes/kitchen-props.scene.json", True),
    ]
    code, out, _ = geumul("find", "props")
    assert [
        (m["project"], m["kind"], m["path"], m["file"]) for m in json.loads(out)["matches"]
    ] == [
        (
            "props",
            "scene",
            "scenes/kitchen-props.scene.json",
            f"{second}/scenes/kitchen-props.scene.json",
        )
    ]


def test_find_looks_in_an_unlisted_folder_its_run_in(
    repo: dict[str, Path], geumul: Run, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.chdir(repo["agent"])
    code, out, _ = geumul("find", "night")
    assert code == 0
    [m] = json.loads(out)["matches"]
    assert m["listed"] is False  # this folder, not on the list
    assert (m["project"], m["kind"], m["path"]) == (
        "studio-agent",
        "scene",
        "scenes/kitchen-night.scene.json",
    )


def test_find_says_when_nothing_is_found(repo: dict[str, Path], geumul: Run) -> None:
    code, out, err = geumul("find", "bathroom")
    assert (code, json.loads(out)) == (0, {"matches": []})
    assert LAST["notes"] == ['nothing found named like "bathroom"']
    code, _, err = geumul("find")
    assert code == 2 and "find takes one name" in err
