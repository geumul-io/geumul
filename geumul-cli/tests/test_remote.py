# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""An agent working on someone else's geumul over a link (an SSH forward that
puts their geumul on the agent's 127.0.0.1): the routes their geumul answers for
the CLI, that the change log signs each change with the agent's name, that a
page never reaches them, that every path stays inside its project, and that a
geumul that came down a link is never taken for this machine's own."""

from __future__ import annotations

import asyncio
import json
import threading
from collections.abc import Awaitable, Callable, Iterator
from pathlib import Path
from typing import Any

import aiohttp
import pytest

from geumul import remote
from geumul.home import home_id, register_project
from geumul.scene import usd
from geumul.server.app import AppServer, start_app_server

GLB = b"glTF" + b"\0" * 60
SCENE = """{
  "geumul": 1,
  "objects": { "cube": { "build": { "primitive": "box", "size": 1 } } },
  "lights": { "key": { "type": "directional", "intensity": 3, "direction": [0, -1, 0] } }
}
"""
AS_LEAD = {"X-Geumul-Agent": "lead"}
RAW = {"Content-Type": "application/octet-stream"}


@pytest.fixture
def web(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """A page to serve, so the server starts without a built web app."""
    w = tmp_path / "web"
    w.mkdir()
    (w / "index.html").write_text("<!doctype html><title>geumul</title>")
    monkeypatch.setenv("GEUMUL_WEB_DIR", str(w))


@pytest.fixture
def projects(tmp_path: Path) -> dict[str, Path]:
    """Two projects, each with a scene."""
    p = tmp_path / "proj"
    (p / ".git").mkdir(parents=True)
    (p / "scenes").mkdir()
    (p / "scenes" / "demo.scene.json").write_text(SCENE)
    o = tmp_path / "other"
    (o / ".git").mkdir(parents=True)
    (o / "scenes").mkdir()
    (o / "scenes" / "secret.scene.json").write_text(SCENE)
    register_project(p)
    register_project(o)
    return {"root": p, "other": o}


Test = Callable[[AppServer, aiohttp.ClientSession, str], Awaitable[None]]


def run(test: Test) -> None:
    """Starts the server and runs ``test(server, session, url)``, url with no trailing /."""

    async def go() -> None:
        server = await start_app_server(port=0)
        try:
            async with aiohttp.ClientSession() as s:
                await test(server, s, server.url.rstrip("/"))
        finally:
            await server.close()

    asyncio.run(go())


def log_of(root: Path, scene: str) -> list[dict[str, Any]]:
    text = (root / ".geumul" / "studio" / f"{scene}.log.jsonl").read_text()
    return [json.loads(x) for x in text.splitlines()]


# ---- the routes, as the CLI uses them


def test_the_cli_works_on_a_project_and_its_name_is_on_each_change(
    web: None, projects: dict[str, Path]
) -> None:
    root = projects["root"]

    async def t(server: AppServer, s: aiohttp.ClientSession, url: str) -> None:
        hello = await (await s.get(f"{url}/api/hello", headers=AS_LEAD)).json()
        assert hello["name"] == "geumul" and hello["by"] == "agent:lead"
        assert hello["home"] == home_id()
        assert {p["slug"]: p["scenes"] for p in hello["projects"]} == {
            "proj": ["demo"],
            "other": ["secret"],
        }

        r = await s.get(f"{url}/api/projects/proj/scenes/demo/file")
        assert r.status == 200 and await r.text() == SCENE

        r = await s.post(
            f"{url}/api/projects/proj/scenes/demo/set",
            json={"edits": [{"path": "lights.key.intensity", "value": 5}]},
            headers=AS_LEAD,
        )
        body = await r.json()
        assert r.status == 200, body
        # its first change made the JSON scene USD, and the answer says where it is now
        assert body["file"] == "scenes/demo.scene.usda"
        assert body["note"] == (
            "demo is now scenes/demo.scene.usda; its JSON moved to .geumul/studio/demo.scene.json"
        )
        assert log_of(root, "demo")[-1] | {"at": None} == {
            "path": "lights.key.intensity", "from": 3, "to": 5, "who": "agent:lead", "at": None, "v": 2,
        }  # fmt: skip

        r = await s.get(f"{url}/api/projects/proj/scenes/demo/changes")
        assert (await r.json())["changes"][-1]["who"] == "agent:lead"

        r = await s.post(
            f"{url}/api/projects/proj/upload?path=models/chair.glb&note=hi&tag=wip",
            data=GLB,
            headers={**AS_LEAD, **RAW},
        )
        added = await r.json()
        assert r.status == 200, added
        assert added["assets"][0]["path"] == "models/chair.glb"
        assert (root / "models" / "chair.glb").read_bytes() == GLB
        lines = [
            json.loads(x) for x in (root / ".geumul" / "assets.jsonl").read_text().splitlines()
        ]
        assert {x["by"] for x in lines} == {"agent:lead"}
        assert any(x.get("note") == "hi" for x in lines)

        r = await s.post(
            f"{url}/api/projects/proj/scenes", json={"name": "chair", "from": "models/chair.glb"}
        )
        assert (await r.json())["path"] == "scenes/chair.scene.usda"
        assert (
            usd.read(root / "scenes" / "chair.scene.usda")["objects"]["chair"]["source"]
            == "models/chair.glb"
        )

        r = await s.get(f"{url}/api/projects/proj/assets")
        assert [a["path"] for a in (await r.json())["assets"]] == ["models/chair.glb"]
        r = await s.get(f"{url}/api/projects/proj/files/models/chair.glb")
        assert await r.read() == GLB

    run(t)


def test_a_name_that_isnt_one_signs_as_agent(web: None, projects: dict[str, Path]) -> None:
    async def t(server: AppServer, s: aiohttp.ClientSession, url: str) -> None:
        for i, sent in enumerate(({}, {"X-Geumul-Agent": "Not A Name!"}, {"X-Geumul-Agent": ""})):
            r = await s.post(
                f"{url}/api/projects/proj/scenes/demo/set",
                json={"edits": [{"path": "lights.key.intensity", "value": 10 + i}]},
                headers=sent,
            )
            assert r.status == 200
            assert log_of(projects["root"], "demo")[-1]["who"] == "agent", sent

    run(t)


def test_a_page_never_reaches_them(web: None, projects: dict[str, Path]) -> None:
    """A browser sends Sec-Fetch-Site always, and Origin on every POST: another site never
    gets these routes, and the app's own page only the model page's two (a new scene, a
    render; #109)."""
    root = projects["root"]

    async def t(server: AppServer, s: aiohttp.ClientSession, url: str) -> None:
        for page in (
            {"Origin": "http://evil.example", "Sec-Fetch-Site": "cross-site"},
            {"Origin": f"http://127.0.0.1:{server.port}", "Sec-Fetch-Site": "same-origin"},
            {"Sec-Fetch-Site": "same-origin"},
        ):
            assert (await s.get(f"{url}/api/hello", headers=page)).status == 404, page
            r = await s.get(f"{url}/api/projects/proj/scenes/demo/file", headers=page)
            assert r.status == 404, page
            r = await s.post(
                f"{url}/api/projects/proj/upload?path=models/x.glb",
                data=GLB,
                headers={**page, **RAW},
            )
            assert r.status in (403, 404), page
            if page.get("Origin", "").startswith("http://127.0.0.1"):
                continue
            r = await s.post(f"{url}/api/projects/proj/scenes", json={"name": "x"}, headers=page)
            assert r.status in (403, 404), page
        assert not (root / "models" / "x.glb").exists()
        assert not (root / "scenes" / "x.scene.usda").exists()
        # the app's own page: Make a scene from it, and Render a sheet's refusal in its words
        own = {"Origin": f"http://127.0.0.1:{server.port}", "Sec-Fetch-Site": "same-origin"}
        r = await s.post(f"{url}/api/projects/proj/scenes", json={"name": "x"}, headers=own)
        assert r.status == 200 and (await r.json())["path"] == "scenes/x.scene.usda"
        r = await s.post(
            f"{url}/api/projects/proj/render",
            json={"target": "../outside.glb", "options": {}},
            headers=own,
        )
        assert r.status == 422
        # another Host (DNS rebinding): nothing
        port = url.rsplit(":", 1)[1]
        r = await s.get(f"{url}/api/hello", headers={"Host": f"evil.example:{port}"})
        assert r.status == 421
        # loopback at another port is a forward's, and the CLI's only
        forwarded = {"Host": "127.0.0.1:5181"}
        assert (await s.get(f"{url}/api/hello", headers=forwarded)).status == 200
        assert (await s.get(f"{url}/api/health", headers=forwarded)).status == 200
        same = {**forwarded, "Sec-Fetch-Site": "same-origin"}
        assert (await s.get(f"{url}/api/projects", headers=same)).status == 421
        assert (await s.get(f"{url}/", headers=same)).status == 421
        evil = {"Host": "evil.example:5181"}
        assert (await s.get(f"{url}/api/hello", headers=evil)).status == 421

    run(t)


def test_paths_stay_inside_the_project(web: None, projects: dict[str, Path]) -> None:
    async def t(server: AppServer, s: aiohttp.ClientSession, url: str) -> None:
        async def status(path: str, method: str = "GET", **kw: Any) -> int:
            return (await s.request(method, f"{url}{path}", **kw)).status

        assert await status("/api/projects/nope/scenes/demo/file") == 404
        assert await status("/api/projects/proj/scenes/..%2F..%2Fetc%2Fpasswd/file") == 404
        assert await status("/api/projects/proj/scenes/scenes%2Fdemo.scene.json/file") == 404
        assert await status("/api/projects/proj/scenes/..%2Fother%2Fscenes%2Fsecret/file") == 404
        for bad in ("../x.glb", "/etc/x.glb", ".git/x.png", "x.sh", "a/../../x.glb", ""):
            got = await status(
                f"/api/projects/proj/upload?path={bad}", "POST", headers=RAW, data=GLB
            )
            assert got == 400, bad
        assert (
            await status(
                "/api/projects/proj/render", "POST", json={"target": "../x.glb", "options": {}}
            )
            == 422
        )
        assert (
            await status(
                "/api/projects/proj/scenes", "POST", json={"name": "x", "from": "../y.glb"}
            )
            == 422
        )

    run(t)


def test_a_file_the_project_doesnt_keep_isnt_overwritten(
    web: None, projects: dict[str, Path]
) -> None:
    root = projects["root"]
    (root / "logo.png").write_bytes(b"the person's own")

    async def t(server: AppServer, s: aiohttp.ClientSession, url: str) -> None:
        r = await s.post(
            f"{url}/api/projects/proj/upload?path=logo.png", data=b"\x89PNG", headers=RAW
        )
        assert r.status == 409
        assert (root / "logo.png").read_bytes() == b"the person's own"

    run(t)


def test_uploads_have_a_limit(
    web: None, projects: dict[str, Path], monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("GEUMUL_MAX_UPLOAD", "10")

    async def t(server: AppServer, s: aiohttp.ClientSession, url: str) -> None:
        r = await s.post(f"{url}/api/projects/proj/upload?path=big.glb", data=GLB, headers=RAW)
        assert r.status == 413
        assert not (projects["root"] / "big.glb").exists()

    run(t)


def test_files_come_only_from_inside_their_project(
    web: None, projects: dict[str, Path], tmp_path: Path
) -> None:
    root, other = projects["root"], projects["other"]
    outside = tmp_path / "outside"
    outside.mkdir()
    (outside / "secret.glb").write_bytes(b"not the project's")
    (other / "models").mkdir()
    (other / "models" / "theirs.glb").write_bytes(b"another project's")
    (root / "models").mkdir()
    (root / "models" / "ok.glb").write_bytes(GLB)
    (root / ".git" / "config.png").write_bytes(b"in .git")
    # links the person made: to a file outside, a folder outside, the other project
    (root / "models" / "link.glb").symlink_to(outside / "secret.glb")
    (root / "models" / "away").symlink_to(outside)
    (root / "models" / "theirs").symlink_to(other / "models")

    async def t(server: AppServer, s: aiohttp.ClientSession, url: str) -> None:
        async def get(path: str) -> tuple[int, bytes]:
            r = await s.get(f"{url}/api/projects/{path}")
            return r.status, await r.read()

        assert await get("proj/files/models/ok.glb") == (200, GLB)
        refused = {
            "..": "proj/files/..%2Fother%2Fmodels%2Ftheirs.glb",
            "../ twice": "proj/files/..%2F..%2Foutside%2Fsecret.glb",
            "%2e%2e": "proj/files/%2e%2e/%2e%2e/outside/secret.glb",
            "absolute": "proj/files/%2Fetc%2Fpasswd",
            "absolute, outside": f"proj/files/{str(outside / 'secret.glb').replace('/', '%2F')}",
            "a link to a file outside": "proj/files/models/link.glb",
            "a link to a folder outside": "proj/files/models/away/secret.glb",
            "a link to another project": "proj/files/models/theirs/theirs.glb",
            ".git": "proj/files/.git/config.png",
        }
        for why, path in refused.items():
            status, body = await get(path)
            assert status in (403, 404), (why, status)
            assert b"not the project's" not in body and b"another project's" not in body, why
            assert b"in .git" not in body and b"root:" not in body, why

        # writes can't land outside through a link either
        for into in ("models/away/new.glb", "models/theirs/new.glb", "models/link.glb"):
            r = await s.post(f"{url}/api/projects/proj/upload?path={into}", data=GLB, headers=RAW)
            assert r.status == 400, into
        assert not (outside / "new.glb").exists() and not (other / "models" / "new.glb").exists()
        assert (outside / "secret.glb").read_bytes() == b"not the project's"

    run(t)


def test_a_scenes_folder_outside_the_project_takes_no_new_scene(
    web: None, projects: dict[str, Path], tmp_path: Path
) -> None:
    import shutil

    root = projects["root"]
    away = tmp_path / "away-scenes"
    shutil.move(root / "scenes", away)
    (root / "scenes").symlink_to(away)

    async def t(server: AppServer, s: aiohttp.ClientSession, url: str) -> None:
        r = await s.post(f"{url}/api/projects/proj/scenes", json={"name": "sneaky"})
        assert r.status == 422 and not (away / "sneaky.scene.usda").exists()

    run(t)


# ---- someone else's geumul, at this machine's 127.0.0.1


@pytest.fixture
def theirs(web: None, projects: dict[str, Path], monkeypatch: pytest.MonkeyPatch) -> Iterator[str]:
    """A server in a thread, standing in for Julia's geumul at the end of a link:
    it says it's another machine's (another home id). Its url."""
    from geumul.server import agent_routes, app

    other_home = "f" * 32
    monkeypatch.setattr(app, "home_id", lambda: other_home)
    monkeypatch.setattr(agent_routes, "home_id", lambda: other_home)
    loop = asyncio.new_event_loop()
    ready: dict[str, Any] = {}
    started = threading.Event()

    def serve() -> None:
        asyncio.set_event_loop(loop)
        ready["server"] = loop.run_until_complete(start_app_server(port=0))
        started.set()
        loop.run_forever()

    t = threading.Thread(target=serve, daemon=True)
    t.start()
    assert started.wait(10)
    yield ready["server"].url.rstrip("/")
    asyncio.run_coroutine_threadsafe(ready["server"].close(), loop).result(10)
    loop.call_soon_threadsafe(loop.stop)
    t.join(5)


def test_an_agent_works_on_their_geumul_with_no_key(
    theirs: str,
    projects: dict[str, Path],
    geumul: Any,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    root = projects["root"]
    here = tmp_path / "agent"
    (here / "models").mkdir(parents=True)
    (here / "models" / "lamp.glb").write_bytes(GLB)
    monkeypatch.chdir(here)
    monkeypatch.setenv("MYCELIUM_AGENT_HANDLE", "lead")

    code, out, err = geumul("remote", "add", "julia", theirs, "--project", "proj")
    assert code == 0, err
    got = json.loads(out)
    assert {"slug": "proj", "name": "proj", "scenes": ["demo"]} in got["projects"]
    assert got["as"] == "agent:lead"
    saved = json.loads(remote.remotes_path().read_text())
    assert saved["remotes"]["julia"] == {"url": theirs, "project": "proj"}

    code, out, err = geumul("--remote", "julia", "set", "demo", "lights.key.intensity=7")
    assert code == 0, err
    assert json.loads(out)["path"] == "julia:proj/scenes/demo.scene.usda"
    assert "demo is now scenes/demo.scene.usda" in err
    assert log_of(root, "demo")[-1]["who"] == "agent:lead"
    code, out, _ = geumul("--remote", "julia", "changes", "demo")
    change = json.loads(out)["changes"][0]
    assert (change["who"], change["from"], change["to"]) == ("agent:lead", 3, 7)
    # GEUMUL_AGENT comes before the Mycelium handle: Julia's log says that name
    monkeypatch.setenv("GEUMUL_AGENT", "coder")
    assert geumul("--remote", "julia", "set", "demo", "lights.key.intensity=8")[0] == 0
    assert [e["who"] for e in log_of(root, "demo")[-2:]] == ["agent:lead", "agent:coder"]
    monkeypatch.delenv("GEUMUL_AGENT")

    code, out, err = geumul("--remote", "julia", "add", "models/lamp.glb")
    assert code == 0, err
    added = json.loads(out)["assets"]
    assert [(a["path"], a["result"]) for a in added] == [("models/lamp.glb", "added")]
    assert (root / "models" / "lamp.glb").read_bytes() == GLB
    code, out, _ = geumul("--remote", "julia", "new", "lamp", "--from", "models/lamp.glb")
    assert json.loads(out)["path"] == "julia:proj/scenes/lamp.scene.usda"
    code, out, _ = geumul("remote", "show", "julia", "lamp")
    assert json.loads(json.loads(out)["text"])["objects"]["lamp"]["source"] == "models/lamp.glb"
    code, out, _ = geumul("--remote", "julia", "changes", "secret", "--project", "other")
    assert code == 0

    # what stays on the person's machine
    for cmd in (
        ["install"],
        ["config", "get", "user.name"],
        ["update"],
        ["gc"],
        ["rm", "x"],
        ["app"],
    ):
        code, _, err = geumul("--remote", "julia", *cmd)
        assert code == 2 and "doesn't run on a remote" in err, cmd
    code, _, err = geumul("--remote", "julia", "changes", "demo", "--project", "nope")
    assert code == 2 and 'has no project "nope"' in err
    code, _, err = geumul("--remote", "nobody", "changes", "demo")
    assert code == 2 and 'no remote "nobody"' in err


def test_a_remote_that_is_down_says_so(geumul: Any, project: Path) -> None:
    from conftest import unused_port

    remote.save_remotes({"julia": remote.Remote("julia", f"http://127.0.0.1:{unused_port()}")})
    code, _, err = geumul("--remote", "julia", "changes", "demo")
    assert code != 0 and "can't reach julia" in err and "link" in err


def test_this_machines_own_geumul_isnt_a_remote(
    web: None, projects: dict[str, Path], geumul: Any
) -> None:
    """Pointed at its own geumul by mistake, remote add says so."""

    async def t(server: AppServer, s: aiohttp.ClientSession, url: str) -> None:
        code, _, err = await asyncio.to_thread(geumul, "remote", "add", "julia", url)
        assert code == 2 and "this machine's own Geumul" in err

    run(t)


def test_a_geumul_down_a_link_is_never_taken_for_this_machines_own(
    theirs: str, projects: dict[str, Path]
) -> None:
    """On the agent's machine, a plain `geumul set` (no --remote) looks for this
    machine's geumul on the port; Julia's, forwarded there, must not be it, or
    the edit would land in her project of the same name."""
    from geumul.server.base import find_running_server

    port = int(theirs.rsplit(":", 1)[1])
    assert find_running_server(port) is None
    assert find_running_server(port, any_home=True) is not None
    import geumul.server.app as app

    # and the same server is found once it's this home's
    app.home_id = home_id  # type: ignore[assignment]
    assert find_running_server(port) is not None


def test_an_agent_here_signs_too(
    project: Path, geumul: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The same name on this machine: GEUMUL_AGENT first, then the Mycelium handle."""
    (project / "scenes").mkdir()
    (project / "scenes" / "demo.scene.json").write_text(SCENE)
    monkeypatch.setenv("MYCELIUM_AGENT_HANDLE", "coder")
    assert geumul("set", "demo", "lights.key.intensity=4")[0] == 0
    assert log_of(project, "demo")[-1]["who"] == "agent:coder"
    monkeypatch.setenv("GEUMUL_AGENT", "design")
    assert geumul("set", "demo", "lights.key.intensity=5")[0] == 0
    assert log_of(project, "demo")[-1]["who"] == "agent:design"
    # --since last is this agent's own last change, not someone else's
    code, out, _ = geumul("changes", "demo", "--since", "last")
    assert code == 0 and "4 → 5" not in out


def test_app_never_opens_another_machines_geumul_as_its_own(
    theirs: str, projects: dict[str, Path], geumul: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    """`geumul app` reuses a geumul already on its port, but only this machine's:
    Julia's, forwarded there, is said to be hers, and isn't opened."""
    monkeypatch.chdir(projects["other"])
    port = theirs.rsplit(":", 1)[1]
    code, out, err = geumul("app", "--port", port)
    assert code == 2 and out == ""
    assert "another machine's geumul" in err and "already running" not in err


def test_an_agent_reads_a_link_to_their_geumul(
    theirs: str,
    projects: dict[str, Path],
    geumul: Any,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A wake's link, read and rendered over the link to their geumul (the wake helpers)."""
    root = projects["root"]
    (root / "models").mkdir()
    (root / "models" / "lamp.glb").write_bytes(GLB)
    monkeypatch.chdir(root)
    assert geumul("add", "models/lamp.glb", "--note", "first")[0] == 0
    (root / "models" / "lamp.glb").write_bytes(GLB + b" ")
    assert geumul("add", "models/lamp.glb")[0] == 0
    v1 = json.loads(geumul("ref", "models/lamp.glb", "--version", "1")[1])["token"]
    here = tmp_path / "agent"
    here.mkdir()
    monkeypatch.chdir(here)
    assert (
        geumul("remote", "add", "julia", theirs)[0] == 0
    )  # two projects there: the link says which

    code, out, err = geumul("--remote", "julia", "ref", f"↳ {v1} · view from 1,1,1 to 0,0,0 at 45°")
    assert code == 0, err
    got = json.loads(out)
    assert got["token"] == v1
    assert (got["kind"], got["path"], got["project"]) == ("model", "models/lamp.glb", "proj")
    assert got["id"].startswith("a_")
    v = got["version"]
    assert (v["v"], v["of"], v["note"]) == (1, 2, "first") and v["by"]
    assert got["newest"]["v"] == 2 and got["newest"]["by"]
    code, out, err = geumul(
        "--remote", "julia", "ref", "↳ geumul:other/scene/secret · change 0", "--json"
    )
    assert code == 0, err
    got = json.loads(out)
    assert (got["path"], got["changes"], got["objects"]) == (
        "scenes/secret.scene.json",
        0,
        ["cube"],
    )
    # their server finds what the link names (the picture itself needs their browser)
    code, _, err = geumul(
        "--remote", "julia", "render", "↳ geumul:proj/scene/hall · view from 1,1,1 to 0,0,0 at 45°"
    )
    assert code != 0 and 'no scene "hall" in this project' in err


def test_an_agent_keys_a_shot_on_their_geumul(
    theirs: str,
    projects: dict[str, Path],
    geumul: Any,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    root = projects["root"]
    monkeypatch.chdir(tmp_path)
    monkeypatch.setenv("GEUMUL_AGENT", "coder")
    assert geumul("remote", "add", "julia", theirs, "--project", "proj")[0] == 0
    code, out, err = geumul(
        "--remote", "julia", "shot", "demo", "add", "push-in", "--duration", "6"
    )
    assert code == 0, err
    assert json.loads(out)["path"] == "julia:proj/scenes/demo.scene.usda"
    code, _, err = geumul("--remote", "julia", "shot", "demo", "push-in", "key", "lights.key.intensity", "3", "9")  # fmt: skip
    assert code == 0, err
    code, out, _ = geumul("--remote", "julia", "shot", "demo")
    assert json.loads(out)["shots"] == [
        {"name": "push-in", "duration": 6, "fps": 24, "tracks": 1, "keys": 1}
    ]
    assert log_of(root, "demo")[-1]["who"] == "agent:coder"
    # the studio isn't open on their machine: it says so
    code, _, err = geumul("--remote", "julia", "shot", "demo", "push-in", "key", "camera", "0", "--from", "studio")  # fmt: skip
    assert code == 2 and "the studio isn't showing demo" in err
