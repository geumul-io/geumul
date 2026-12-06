# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""``geumul share``: its keys (named, hashed, 0600), its addresses (private
only), and the door the server opens with them: who may come in, what they may
do there, and that the change log says who they were."""

from __future__ import annotations

import asyncio
import json
import os
from collections.abc import Awaitable, Callable
from pathlib import Path
from typing import Any

import aiohttp
import pytest

from geumul import share
from geumul.exceptions import UsageError
from geumul.home import register_project
from geumul.server.app import AppServer, start_app_server

GLB = b"glTF" + b"\0" * 60
SCENE = """{
  "geumul": 1,
  "objects": { "cube": { "build": { "primitive": "box", "size": 1 } } },
  "lights": { "key": { "type": "directional", "intensity": 3, "direction": [0, -1, 0] } }
}
"""


@pytest.fixture
def web(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """A page to serve, so the server starts without a built web app."""
    w = tmp_path / "web"
    w.mkdir()
    (w / "index.html").write_text("<!doctype html><title>geumul</title>")
    monkeypatch.setenv("GEUMUL_WEB_DIR", str(w))
    monkeypatch.setenv(share.LOOPBACK_ENV, "1")


@pytest.fixture
def shared(tmp_path: Path) -> dict[str, Any]:
    """Two projects, one with a scene; only "proj" is shared."""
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


Test = Callable[[AppServer, aiohttp.ClientSession, str, dict[str, str]], Awaitable[None]]


def run(test: Test, projects: Any = ("proj",)) -> None:
    """Starts the server, opens its door on loopback for ``projects`` with a key
    named lead, and runs ``test(server, session, door_url, auth)``."""

    async def go() -> None:
        key = share.mint_key("lead")
        server = await start_app_server(port=0)
        try:
            async with aiohttp.ClientSession() as s:
                r = await s.post(
                    f"{server.url}api/share",
                    json={
                        "projects": projects if projects == "*" else list(projects),
                        "address": "127.0.0.1",
                        "port": 0,
                    },
                )
                state = await r.json()
                assert r.status == 200, state
                assert state["open"] and state["keys"] == ["lead"]
                await test(server, s, state["url"], {"Authorization": f"Bearer {key}"})
        finally:
            await server.close()

    asyncio.run(go())


# ---- keys and addresses


def test_keys_are_named_shown_once_and_kept_hashed() -> None:
    key = share.mint_key("lead")
    assert key.startswith("gsk_") and len(key) > 40
    stored = share.share_path().read_text()
    assert key not in stored and "lead" in stored
    assert os.stat(share.share_path()).st_mode & 0o777 == 0o600
    assert share.key_name(key) == "lead"
    assert share.key_name(key + "x") is None and share.key_name("lead") is None
    with pytest.raises(UsageError, match="already a key named lead"):
        share.mint_key("lead")
    for bad in ("Lead", "agent:lead", "a" * 33, "", "../x"):
        with pytest.raises(UsageError, match="isn't a key name"):
            share.mint_key(bad)
    assert share.revoke_key("lead") and not share.revoke_key("lead")
    assert share.key_name(key) is None


def test_a_key_file_others_can_read_is_refused() -> None:
    share.mint_key("lead")
    os.chmod(share.share_path(), 0o644)
    with pytest.raises(share.ShareFileError, match="can be read by others"):
        share.read_keys()


def test_the_door_opens_on_private_addresses_only(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv(share.LOOPBACK_ENV, raising=False)
    nics = [
        ("lo", "127.0.0.1"),
        ("eth0", "54.37.255.181"),
        ("br0", "172.18.0.1"),
        ("wg0", "10.8.0.5"),
    ]
    monkeypatch.setattr(share, "interfaces", lambda: nics)
    assert share.pick_address() == "10.8.0.5"  # the tunnel first
    assert share.pick_address("172.18.0.1") == "172.18.0.1"
    for public in ("54.37.255.181", "8.8.8.8", "127.0.0.1", "0.0.0.0", "nonsense"):
        with pytest.raises(UsageError, match="isn't a private address"):
            share.pick_address(public)
    with pytest.raises(UsageError, match="no address 10.9.9.9"):
        share.pick_address("10.9.9.9")
    monkeypatch.setattr(share, "interfaces", lambda: nics[:2])
    with pytest.raises(UsageError, match="no private network address"):
        share.pick_address()
    for ok in ("10.1.2.3", "172.31.0.1", "192.168.1.1", "100.100.1.1", "fd12::1"):
        assert share.is_private(ok)
    for no in ("172.32.0.1", "100.128.0.1", "11.0.0.1", "fe80::1"):
        assert not share.is_private(no)


# ---- the door


def test_a_key_comes_in_and_its_name_is_on_each_change(web: None, shared: dict[str, Any]) -> None:
    root: Path = shared["root"]

    async def t(
        server: AppServer, s: aiohttp.ClientSession, door: str, auth: dict[str, str]
    ) -> None:
        r = await s.get(f"{door}/api/share/hello", headers=auth)
        hello = await r.json()
        assert hello["by"] == "lead"
        assert [p["slug"] for p in hello["projects"]] == ["proj"]
        assert hello["projects"][0]["scenes"] == ["demo"]

        r = await s.get(f"{door}/api/projects/proj/scenes/demo/file", headers=auth)
        assert r.status == 200 and await r.text() == SCENE

        r = await s.post(
            f"{door}/api/projects/proj/scenes/demo/set",
            json={"edits": [{"path": "lights.key.intensity", "value": 5}]},
            headers=auth,
        )
        body = await r.json()
        assert r.status == 200, body
        assert body["file"] == "scenes/demo.scene.json"
        log = [
            json.loads(x)
            for x in (root / ".geumul" / "studio" / "demo.log.jsonl").read_text().splitlines()
        ]
        assert log[-1]["who"] == "agent:lead" and log[-1]["to"] == 5

        r = await s.get(f"{door}/api/projects/proj/scenes/demo/changes", headers=auth)
        assert (await r.json())["changes"][-1]["who"] == "agent:lead"

        r = await s.post(
            f"{door}/api/projects/proj/upload?path=models/chair.glb&note=hi&tag=wip",
            data=GLB,
            headers={**auth, "Content-Type": "application/octet-stream"},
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
            f"{door}/api/projects/proj/scenes",
            json={"name": "chair", "from": "models/chair.glb"},
            headers=auth,
        )
        assert (await r.json())["path"] == "scenes/chair.scene.json"
        assert '"source": "models/chair.glb"' in (root / "scenes" / "chair.scene.json").read_text()

        r = await s.get(f"{door}/api/projects/proj/assets", headers=auth)
        assert [a["path"] for a in (await r.json())["assets"]] == ["models/chair.glb"]
        r = await s.get(f"{door}/api/projects/proj/files/models/chair.glb", headers=auth)
        assert await r.read() == GLB

    run(t)


def test_the_door_refuses_browsers_strangers_and_everything_local(
    web: None, shared: dict[str, Any]
) -> None:
    async def t(
        server: AppServer, s: aiohttp.ClientSession, door: str, auth: dict[str, str]
    ) -> None:
        async def status(
            path: str, method: str = "GET", headers: dict[str, str] | None = None, **kw: Any
        ) -> int:
            r = await s.request(method, f"{door}{path}", headers={**auth, **(headers or {})}, **kw)
            return r.status

        hello = "/api/share/hello"
        # no key, a wrong key, a key that isn't one
        r = await s.get(f"{door}{hello}")
        assert r.status == 401 and r.headers["WWW-Authenticate"].startswith("Bearer")
        assert await status(hello, headers={"Authorization": "Bearer gsk_wrong"}) == 401
        assert await status(hello, headers={"Authorization": "Basic bGVhZA=="}) == 401
        # a browser, even with the key
        assert await status(hello, headers={"Origin": "http://evil.example"}) == 403
        assert await status(hello, headers={"Sec-Fetch-Site": "same-origin"}) == 403
        # Node's fetch sends Sec-Fetch-Mode on its own: a script, not a browser
        assert await status(hello, headers={"Sec-Fetch-Mode": "cors"}) == 200
        # the door's own host only (DNS rebinding)
        assert await status(hello, headers={"Host": f"localhost:{door.rsplit(':', 1)[1]}"}) == 421
        # nothing local: the app, the project list, settings, Mycelium, the switch
        for method, path in (
            ("GET", "/"),
            ("GET", "/index.html"),
            ("GET", "/api/health"),
            ("GET", "/api/projects"),
            ("POST", "/api/projects/proj/forget"),
            ("POST", "/api/projects"),
            ("POST", "/api/projects/pick"),
            ("POST", "/api/projects/example"),
            ("GET", "/api/mycelium/rooms"),
            ("POST", "/api/mycelium/post"),
            ("GET", "/api/share"),
            ("POST", "/api/share"),
            ("POST", "/api/share/stop"),
            ("POST", "/api/stop"),
            ("POST", "/api/render"),
            ("GET", "/api/theme"),
            ("POST", "/api/projects/proj/assets/rm"),
            ("POST", "/api/projects/proj/assets/gc"),
        ):
            assert await status(path, method, json={}) == 404, (method, path)
        # a project that isn't shared
        assert await status("/api/projects/other/scenes/secret/file") == 403
        assert await status("/api/projects/other/assets") == 403
        # out of the project, or into hidden folders
        assert await status("/api/projects/proj/files/.git/config") == 403
        assert await status("/api/projects/proj/scenes/..%2F..%2Fetc%2Fpasswd/file") == 404
        assert await status("/api/projects/proj/scenes/scenes%2Fdemo.scene.json/file") == 404
        up = {"Content-Type": "application/octet-stream"}
        for bad in ("../x.glb", "/etc/x.glb", ".git/x.png", "x.sh", "a/../../x.glb", ""):
            assert (
                await status(f"/api/projects/proj/upload?path={bad}", "POST", up, data=GLB) == 400
            ), bad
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


def test_a_file_the_project_doesnt_keep_isnt_overwritten(web: None, shared: dict[str, Any]) -> None:
    root: Path = shared["root"]
    (root / "logo.png").write_bytes(b"the person's own")

    async def t(
        server: AppServer, s: aiohttp.ClientSession, door: str, auth: dict[str, str]
    ) -> None:
        r = await s.post(
            f"{door}/api/projects/proj/upload?path=logo.png",
            data=b"\x89PNG",
            headers={**auth, "Content-Type": "application/octet-stream"},
        )
        assert r.status == 409
        assert (root / "logo.png").read_bytes() == b"the person's own"

    run(t)


def test_uploads_have_a_limit(
    web: None, shared: dict[str, Any], monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("GEUMUL_SHARE_MAX_UPLOAD", "10")

    async def t(
        server: AppServer, s: aiohttp.ClientSession, door: str, auth: dict[str, str]
    ) -> None:
        r = await s.post(
            f"{door}/api/projects/proj/upload?path=big.glb",
            data=GLB,
            headers={**auth, "Content-Type": "application/octet-stream"},
        )
        assert r.status == 413
        assert not (shared["root"] / "big.glb").exists()

    run(t)


def test_revoking_and_a_readable_key_file_shut_it_at_once(
    web: None, shared: dict[str, Any]
) -> None:
    async def t(
        server: AppServer, s: aiohttp.ClientSession, door: str, auth: dict[str, str]
    ) -> None:
        hello = f"{door}/api/share/hello"
        assert (await s.get(hello, headers=auth)).status == 200
        os.chmod(share.share_path(), 0o644)
        r = await s.get(hello, headers=auth)
        assert r.status == 503 and "can be read by others" in (await r.json())["error"]
        os.chmod(share.share_path(), 0o600)
        share.revoke_key("lead")
        assert (await s.get(hello, headers=auth)).status == 401

    run(t)


def test_too_many_wrong_keys_wait(web: None, shared: dict[str, Any]) -> None:
    async def t(
        server: AppServer, s: aiohttp.ClientSession, door: str, auth: dict[str, str]
    ) -> None:
        hello = f"{door}/api/share/hello"
        got = [
            (await s.get(hello, headers={"Authorization": f"Bearer gsk_{i}"})).status
            for i in range(share.MAX_FAILS + 1)
        ]
        assert got == [401] * share.MAX_FAILS + [429]
        assert (await s.get(hello, headers=auth)).status == 429  # the address waits, key or not

    run(t)


def test_only_the_cli_opens_the_door_and_the_studio_can_shut_it(
    web: None, shared: dict[str, Any]
) -> None:
    async def t(
        server: AppServer, s: aiohttp.ClientSession, door: str, auth: dict[str, str]
    ) -> None:
        page = {"Origin": f"http://127.0.0.1:{server.port}", "Sec-Fetch-Site": "same-origin"}
        opening = {"projects": ["proj"], "address": "127.0.0.1", "port": 0}
        # a page can't open it, even the app's own, nor another site look at it
        assert (await s.post(f"{server.url}api/share", json=opening, headers=page)).status == 403
        other = {"Origin": "http://evil.example", "Sec-Fetch-Site": "cross-site"}
        assert (await s.get(f"{server.url}api/share", headers=other)).status == 403
        # nor on a public address, nor for a project that isn't there
        assert (
            await s.post(f"{server.url}api/share", json={**opening, "address": "8.8.8.8"})
        ).status == 400
        assert (
            await s.post(f"{server.url}api/share", json={**opening, "projects": ["nope"]})
        ).status == 404
        # the studio sees it (its GET has no Origin, only Sec-Fetch-Site), and shuts it
        same = {"Sec-Fetch-Site": "same-origin"}
        state = await (await s.get(f"{server.url}api/share", headers=same)).json()
        assert state["open"] and state["projects"] == ["proj"] and state["keys"] == ["lead"]
        r = await s.post(f"{server.url}api/share/stop", json={}, headers=page)
        assert r.status == 200 and not (await r.json())["open"]
        with pytest.raises(aiohttp.ClientConnectionError):
            await s.get(f"{door}/api/share/hello", headers=auth)

    run(t)


def test_sharing_everything(web: None, shared: dict[str, Any]) -> None:
    async def t(
        server: AppServer, s: aiohttp.ClientSession, door: str, auth: dict[str, str]
    ) -> None:
        hello = await (await s.get(f"{door}/api/share/hello", headers=auth)).json()
        assert sorted(p["slug"] for p in hello["projects"]) == ["other", "proj"]
        assert (
            await s.get(f"{door}/api/projects/other/scenes/secret/file", headers=auth)
        ).status == 200

    run(t, "*")


# ---- the agent's side: geumul remote, geumul --remote


@pytest.fixture
def door(web: None, shared: dict[str, Any]) -> Any:
    """A server in a thread, its door open for "proj": (url, key)."""
    import threading

    key = share.mint_key("lead")
    loop = asyncio.new_event_loop()
    ready: dict[str, Any] = {}

    async def up() -> None:
        server = await start_app_server(port=0)
        async with aiohttp.ClientSession() as s:
            r = await s.post(
                f"{server.url}api/share",
                json={"projects": ["proj"], "address": "127.0.0.1", "port": 0},
            )
            ready["url"] = (await r.json())["url"]
        ready["server"] = server

    started = threading.Event()

    def serve() -> None:
        asyncio.set_event_loop(loop)
        loop.run_until_complete(up())
        started.set()
        loop.run_forever()

    t = threading.Thread(target=serve, daemon=True)
    t.start()
    started.wait(10)
    yield ready["url"], key
    asyncio.run_coroutine_threadsafe(ready["server"].close(), loop).result(10)
    loop.call_soon_threadsafe(loop.stop)
    t.join(5)


def test_an_agent_works_through_the_door(
    door: Any, shared: dict[str, Any], geumul: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    url, key = door
    here = tmp_path / "agent"
    (here / "models").mkdir(parents=True)
    (here / "models" / "lamp.glb").write_bytes(GLB)
    monkeypatch.chdir(here)

    code, out, err = geumul("remote", "add", "julia", url, "--key", key)
    assert code == 0, err
    assert out.strip() == "proj  demo" and "as lead" in err
    assert os.stat(share.remotes_path()).st_mode & 0o777 == 0o600

    code, out, err = geumul("--remote", "julia", "set", "demo", "lights.key.intensity=7")
    assert code == 0, err
    assert out.strip() == "julia:proj/scenes/demo.scene.json"
    code, out, _ = geumul("--remote", "julia", "changes", "demo")
    assert out.split()[0] == "lead" and "3 → 7" in out

    code, out, err = geumul("--remote", "julia", "add", "models/lamp.glb")
    assert code == 0, err
    assert "models/lamp.glb  added" in out
    assert (shared["root"] / "models" / "lamp.glb").read_bytes() == GLB
    code, out, _ = geumul("--remote", "julia", "new", "lamp", "--from", "models/lamp.glb")
    assert out.strip() == "julia:proj/scenes/lamp.scene.json"
    code, out, _ = geumul("remote", "show", "julia", "lamp")
    assert '"source": "models/lamp.glb"' in out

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
    code, _, err = geumul("--remote", "julia", "changes", "demo", "--project", "other")
    assert code == 2 and 'doesn\'t share "other"' in err
    code, _, err = geumul("--remote", "nobody", "changes", "demo")
    assert code == 2 and 'no remote "nobody"' in err

    share.revoke_key("lead")
    code, _, err = geumul("--remote", "julia", "changes", "demo")
    assert code == 2 and "doesn't know this key" in err


# ---- the allowlist: every local route, walked through the door


def local_routes() -> set[tuple[str, str]]:
    """(method, path template) of every route the local server has: the spec's
    (but the door's own), and those app.py and assets.py list in their docs."""
    import re as _re

    from geumul.server import app as app_module
    from geumul.server import assets as assets_module

    repo = Path(__file__).resolve().parents[2]
    spec = json.loads((repo / "schema" / "openapi.json").read_text())
    found = {
        (m.upper(), p)
        for p, ops in spec["paths"].items()
        for m, op in ops.items()
        if op.get("x-geumul-listener") != "door"
    }
    for doc in (app_module.__doc__ or "", assets_module.__doc__ or ""):
        for m in _re.finditer(r"^\s+(GET|POST|WS)\s+(/api/\S+)", doc, _re.M):
            method = "GET" if m.group(1) == "WS" else m.group(1)
            for path in m.group(2).rstrip(",").split(","):
                found.add((method, _re.sub(r":(\w+)|<(\w+)>", r"{\1\2}", path.split("?")[0])))
    return found


# The local routes a key may use through the door, as the spec names them; every other answers 404 there.
THROUGH_THE_DOOR = {
    ("POST", "/api/projects/{slug}/scenes/{scene}/set"),
    ("GET", "/api/projects/{slug}/files/{path}"),
    ("GET", "/api/projects/{slug}/assets"),
    ("GET", "/api/projects/{slug}/assets/{id}/versions"),
    ("GET", "/api/projects/{slug}/assets/{id}/v/{v}"),
    ("GET", "/api/projects/{slug}/objects/{hash}"),
    ("GET", "/api/projects/{slug}/thumbs/{hash}.webp"),
    ("GET", "/api/projects/{slug}/thumbs/{hash}.strip.webp"),
    ("GET", "/api/projects/{slug}/thumbs/scene-{key}.webp"),
    ("GET", "/api/projects/{slug}/activity"),
}


def test_only_the_allowlisted_routes_answer_through_the_door(
    web: None, shared: dict[str, Any]
) -> None:
    routes = local_routes()
    # what #80 added, and what must never come through, is among them
    for must in (
        ("POST", "/api/projects"),
        ("POST", "/api/projects/pick"),
        ("POST", "/api/projects/example"),
    ):
        assert must in routes

    fill = {
        "slug": "proj", "scene": "demo", "id": "a_00000000", "v": "1", "hash": "0" * 64,
        "key": "0" * 64, "path": "scenes/demo.scene.json", "op": "add",
    }  # fmt: skip

    def url(path: str) -> str:
        import re as _re

        return _re.sub(r"\{(\w+)\}|<(\w+)>", lambda m: fill[m.group(1) or m.group(2)], path)

    async def t(
        server: AppServer, s: aiohttp.ClientSession, door: str, auth: dict[str, str]
    ) -> None:
        answered = set()
        for method, path in sorted(routes):
            r = await s.request(method, f"{door}{url(path)}", headers=auth, json={})
            body = await r.read()
            refused = r.status == 404 and b"no such route through a shared door" in body
            if not refused:
                answered.add((method, path))
        assert answered <= THROUGH_THE_DOOR, sorted(answered - THROUGH_THE_DOOR)
        # and the ones on the list do answer (so the list isn't stale)
        assert {(m, p) for m, p in answered if "{" in p} == {
            (m, p) for m, p in THROUGH_THE_DOOR if (m, p) in routes and "{" in p
        }

    run(t)


# ---- files: only inside a shared project, however they're asked for


def test_files_come_only_from_inside_a_shared_project(
    web: None, shared: dict[str, Any], tmp_path: Path
) -> None:
    root: Path = shared["root"]
    other: Path = shared["other"]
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

    async def t(
        server: AppServer, s: aiohttp.ClientSession, door: str, auth: dict[str, str]
    ) -> None:
        async def get(path: str) -> tuple[int, bytes]:
            r = await s.get(f"{door}/api/projects/{path}", headers=auth)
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
            "an unshared project": "other/files/models/theirs.glb",
            "an unshared project's scene": "other/scenes/secret/file",
        }
        for why, path in refused.items():
            status, body = await get(path)
            assert status in (403, 404), (why, status)
            assert b"not the project's" not in body and b"another project's" not in body, why
            assert b"in .git" not in body and b"root:" not in body, why

        # writes can't land outside through a link either
        up = {**auth, "Content-Type": "application/octet-stream"}
        r = await s.post(
            f"{door}/api/projects/proj/upload?path=models/away/new.glb", data=GLB, headers=up
        )
        assert r.status == 400 and not (outside / "new.glb").exists()
        r = await s.post(
            f"{door}/api/projects/proj/upload?path=models/theirs/new.glb", data=GLB, headers=up
        )
        assert r.status == 400 and not (other / "models" / "new.glb").exists()
        r = await s.post(
            f"{door}/api/projects/proj/upload?path=models/link.glb", data=GLB, headers=up
        )
        assert r.status == 400 and (outside / "secret.glb").read_bytes() == b"not the project's"

    run(t)


def test_a_scenes_folder_outside_the_project_takes_no_new_scene(
    web: None, shared: dict[str, Any], tmp_path: Path
) -> None:
    import shutil

    root: Path = shared["root"]
    away = tmp_path / "away-scenes"
    shutil.move(root / "scenes", away)
    (root / "scenes").symlink_to(away)

    async def t(
        server: AppServer, s: aiohttp.ClientSession, door: str, auth: dict[str, str]
    ) -> None:
        r = await s.post(f"{door}/api/projects/proj/scenes", json={"name": "sneaky"}, headers=auth)
        assert r.status == 422 and not (away / "sneaky.scene.json").exists()

    run(t)
