# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""The geumul server: the request target read as Node reads it, who may ask
for what, files and ranges, the live socket and the activity feed. The parity
suite holds it to the TypeScript server's answers; these hold what a change
here could quietly break. Each test starts a server on a free port."""

from __future__ import annotations

import asyncio
import errno
import json
import os
import threading
from collections.abc import Awaitable, Callable
from datetime import datetime
from pathlib import Path
from typing import Any

import aiohttp
import pytest

from geumul.home import register_project
from geumul.scene.files import find_scenes, log_file
from geumul.server.app import AppServer, start_app_server
from geumul.server.base import decode_uri_component
from geumul.server.http import parse_range, url_parts

SCENE = """{
  // a comment the writer keeps
  "geumul": 1,
  "objects": { "box": { "build": { "primitive": "box" }, "at": [0, 0, 0] } },
  "lights": { "key": { "type": "directional", "intensity": 3 } }
}
"""


@pytest.mark.parametrize(
    ("target", "pathname", "search"),
    [
        ("/%2e%2e/%2e%2e/package.json", "/package.json", ""),
        ("/a/%2E./b", "/b", ""),
        ("/a/./b/.", "/a/b/", ""),
        ("/a/b/..", "/a/", ""),
        ("/a\\b", "/a/b", ""),
        ("/a b?c d", "/a%20b", "?c%20d"),
        ("/x#frag", "/x", ""),
        ("/api/projects/p%2Fq/assets?q=chair", "/api/projects/p%2Fq/assets", "?q=chair"),
    ],
)
def test_the_target_is_read_as_nodes_url_parser_reads_it(
    target: str, pathname: str, search: str
) -> None:
    assert url_parts(target) == (pathname, search)


def test_decode_uri_component_refuses_what_javascript_refuses() -> None:
    assert decode_uri_component("caf%C3%A9%20x") == "café x"
    for bad in ("%", "%zz", "%C3", "%FF"):
        with pytest.raises(ValueError, match="URI malformed"):
            decode_uri_component(bad)


def test_ranges() -> None:
    assert parse_range("bytes=0-9", 100) == (0, 9)
    assert parse_range("bytes=90-", 100) == (90, 99)
    assert parse_range("bytes=-10", 100) == (90, 99)
    assert parse_range("bytes=0-500", 100) == (0, 99)
    assert parse_range("bytes=100-", 100) == "unsatisfiable"
    assert parse_range("bytes=0-1,4-5", 100) is None
    assert parse_range("items=0-1", 100) is None


# ── a running server ──────────────────────────────────────────────────────────


@pytest.fixture
def served(project: Path, tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> dict[str, Any]:
    web = tmp_path / "web"
    (web / "assets").mkdir(parents=True)
    (web / "index.html").write_text("<!doctype html><title>geumul</title>")
    (web / "assets" / "app.js").write_text("export {}")
    (tmp_path / "secret.txt").write_text("not for the page")
    monkeypatch.setenv("GEUMUL_WEB_DIR", str(web))
    (project / "scenes").mkdir()
    (project / "scenes" / "demo.scene.json").write_text(SCENE)
    (project / "models").mkdir()
    (project / "models" / "data.bin").write_bytes(bytes(range(256)) * 4)
    # the person at the machine, by name: the studio's edits are signed with it
    (project / ".geumul").mkdir(exist_ok=True)
    (project / ".geumul" / "config.toml").write_text('[user]\nname = "ana"\n')
    p = register_project(project)
    assert p
    return {"slug": p["slug"], "root": project}


def run(test: Callable[[AppServer, aiohttp.ClientSession], Awaitable[None]]) -> None:
    async def go() -> None:
        server = await start_app_server(port=0)
        try:
            async with aiohttp.ClientSession() as s:
                await test(server, s)
        finally:
            await server.close()

    asyncio.run(go())


def test_who_may_ask(served: dict[str, Any]) -> None:
    slug = served["slug"]

    async def t(server: AppServer, s: aiohttp.ClientSession) -> None:
        own = f"http://127.0.0.1:{server.port}"
        set_url = f"{server.url}api/projects/{slug}/scenes/demo/set"
        body = json.dumps({"edits": [{"path": "lights.key.intensity", "value": 4}]})
        js = {"Content-Type": "application/json"}

        r = await s.get(f"{server.url}api/health", headers={"Host": "evil.example"})
        assert (r.status, await r.text()) == (421, "wrong host\n")
        for headers in ({"Origin": "null"}, {"Origin": "https://evil.example"}, {"Sec-Fetch-Site": "cross-site"},
                        {"Origin": own, "Sec-Fetch-Site": "cross-site"}):  # fmt: skip
            r = await s.post(set_url, data=body, headers={**js, **headers})
            assert r.status == 403, headers
        r = await s.post(set_url, data=body, headers={"Content-Type": "text/plain"})
        assert r.status == 415
        # The CLI (no Origin) writes as the agent; the app's own page as the person, by name.
        r = await s.post(set_url, data=body, headers=js)
        assert r.status == 200
        assert (await r.json())["changes"][0]["to"] == 4
        r = await s.post(
            set_url,
            data=body.replace("4", "5"),
            headers={**js, "Origin": own, "Sec-Fetch-Site": "same-origin"},
        )
        assert r.status == 200
        log = (await (await s.get(f"{server.url}api/projects/{slug}/scenes/demo")).json())["log"]
        assert [e["who"] for e in log] == ["agent", "ana"]
        # Its first change made the scene USD; the JSON, its comment and all, moved aside.
        assert (served["root"] / "scenes/demo.scene.usda").exists()
        assert (
            "// a comment the writer keeps"
            in (served["root"] / ".geumul/studio/demo.scene.json").read_text()
        )
        # Forgetting a project is the app's alone.
        r = await s.post(f"{server.url}api/projects/{slug}/forget", data="{}", headers=js)
        assert r.status == 403

    run(t)


def test_replies_are_sent_as_node_sends_them(served: dict[str, Any]) -> None:
    async def t(server: AppServer, s: aiohttp.ClientSession) -> None:
        r = await s.get(f"{server.url}api/health")
        assert "Content-Length" not in r.headers
        assert r.headers["Content-Type"] == "application/json; charset=utf-8"
        assert r.headers["Cache-Control"] == "no-store"
        r = await s.post(server.url, data="{}")
        assert (r.status, r.headers["Allow"], r.headers.get("Content-Type")) == (
            405,
            "GET, HEAD",
            None,
        )
        r = await s.get(f"{server.url}api/theme")
        assert r.status == 204

    run(t)


def test_static_files_stay_in_the_web_folder(served: dict[str, Any]) -> None:
    async def t(server: AppServer, s: aiohttp.ClientSession) -> None:
        r = await s.get(f"{server.url}studio/{served['slug']}/demo")
        assert r.status == 200
        assert "geumul" in await r.text()  # a page in the app: the app
        assert r.headers["Cache-Control"] == "no-cache"
        r = await s.get(f"{server.url}assets/app.js")
        assert r.headers["Cache-Control"] == "public, max-age=31536000, immutable"
        r = await s.get(f"{server.url}missing.js")
        assert (r.status, await r.text()) == (404, "not found\n")
        # web/../secret.txt exists, but the dots resolve in the URL first: /secret.txt, in web/, isn't there.
        url = aiohttp.client.URL(f"{server.url}%2e%2e/secret.txt", encoded=True)
        r = await s.get(url)
        assert (r.status, await r.text()) == (404, "not found\n")

    run(t)


def test_project_files_and_ranges(served: dict[str, Any]) -> None:
    base = f"api/projects/{served['slug']}/files"

    async def t(server: AppServer, s: aiohttp.ClientSession) -> None:
        r = await s.get(f"{server.url}{base}/models/data.bin", headers={"Range": "bytes=10-19"})
        assert r.status == 206
        assert r.headers["Content-Range"] == "bytes 10-19/1024"
        assert await r.read() == bytes(range(10, 20))
        r = await s.get(f"{server.url}{base}/models/data.bin", headers={"Range": "bytes=2000-"})
        assert (r.status, r.headers["Content-Range"]) == (416, "bytes */1024")
        r = await s.get(
            f"{server.url}{base}/models/data.bin", headers={"Range": "bytes=0-1", "If-Range": "x"}
        )
        assert (r.status, len(await r.read())) == (200, 1024)
        r = await s.head(f"{server.url}{base}/models/data.bin")
        assert (r.status, r.headers["Content-Length"]) == (200, "1024")
        for bad in (".git/config.png", "scenes/demo.scene.json", "models/%2e%2e/%2e%2e/x.glb"):
            r = await s.get(aiohttp.client.URL(f"{server.url}{base}/{bad}", encoded=True))
            assert r.status in (403, 404), bad

    run(t)


def test_the_live_socket(served: dict[str, Any]) -> None:
    slug = served["slug"]

    async def t(server: AppServer, s: aiohttp.ClientSession) -> None:
        own = f"http://127.0.0.1:{server.port}"
        with pytest.raises(aiohttp.WSServerHandshakeError) as refused:
            await s.ws_connect(f"{server.url}api/live", origin="https://evil.example")
        assert refused.value.status == 403
        async with s.ws_connect(f"{server.url}api/live", origin=own) as ws:
            assert (await ws.receive_json(timeout=3))["type"] == "hello"
            await ws.send_json({"type": "watch", "project": slug, "scene": "demo"})
            first = await ws.receive_json(timeout=3)
            assert (first["type"], first["version"], first["errors"]) == ("scene", 1, [])
            await s.post(f"{server.url}api/projects/{slug}/scenes/demo/set",
                         json={"edits": [{"path": ["lights", "key", "intensity"], "value": 7}]})  # fmt: skip
            pushed = [await ws.receive_json(timeout=3), await ws.receive_json(timeout=3)]
            assert [m["type"] for m in pushed] == ["scene", "log"]
            assert pushed[0]["data"]["lights"]["key"]["intensity"] == 7
            # An edit by hand is seen by the watch, and logged as the agent's.
            # (the write made it USD; a directional light writes its lux as they are)
            f = served["root"] / "scenes/demo/base.usda"
            f.write_text(f.read_text().replace("inputs:intensity = 7", "inputs:intensity = 8"))
            got = [await ws.receive_json(timeout=3), await ws.receive_json(timeout=3)]
            assert {m["type"] for m in got} == {"scene", "log"}
            # a version of its own, said to be from outside geumul (scene/versions.py)
            seen = next(m for m in got if m["type"] == "log")["entries"]
            assert [(e["path"], e["to"], e["via"], e["v"]) for e in seen] == [
                ("lights.key.intensity", 8, "disk", 3)  # v1: the file
            ]
            await ws.send_json({"type": "watch", "project": slug, "scene": "nope"})
            assert (await ws.receive_json(timeout=3))["type"] == "scene-missing"

    run(t)


def test_activity_pages_back_keeping_moments_whole(served: dict[str, Any]) -> None:
    slug, root = served["slug"], served["root"]
    log = log_file(root, find_scenes(root)[0])
    log.parent.mkdir(parents=True, exist_ok=True)
    times = [
        "2026-12-01T10:00:00.000Z",
        "2026-12-01T11:00:00.000Z",
        "2026-12-01T11:00:00.000Z",
        "2026-12-01T12:00:00.000Z",
    ]
    log.write_text("".join(json.dumps({"path": f"p{i}", "from": i, "to": i + 1, "who": "agent", "at": at}) + "\n"
                           for i, at in enumerate(times)))  # fmt: skip
    # the file as geumul leaves it: written with its last change, so no on-disk event
    last = datetime.fromisoformat(times[-1]).timestamp()
    os.utime(find_scenes(root)[0].file, (last, last))

    async def t(server: AppServer, s: aiohttp.ClientSession) -> None:
        url = f"{server.url}api/projects/{slug}/activity"
        page = await (await s.get(f"{url}?limit=2")).json()
        # The two at 11:00 stay together: the page runs to three.
        assert [e["path"] for e in page["events"]] == ["p3", "p2", "p1"]
        assert page["before"] == "2026-12-01T11:00:00.000Z"
        rest = await (await s.get(f"{url}?limit=2&before={page['before']}")).json()
        assert ([e["path"] for e in rest["events"]], rest["before"]) == (["p0"], None)
        e = page["events"][0]
        assert list(e) == ["kind", "scene", "file", "at", "who", "path", "from", "to", "v"]
        # each change's version, read as `versions` reads them, though these lines have no v:
        # the two at 11:00 are one save
        rows = (
            await (await s.get(f"{server.url}api/projects/{slug}/scenes/demo/versions")).json()
        )["versions"]
        first = next(r["v"] for r in rows if r["changes"])
        got = [e["v"] for e in [*page["events"], *rest["events"]]]
        assert got == [first + 2, first + 1, first + 1, first]
        assert (await (await s.get(f"{url}?kinds=asset")).json())["events"] == []
        assert (await s.get(f"{server.url}api/projects/nope/activity")).status == 404

    run(t)


def test_the_cli_writes_through_a_running_server(
    served: dict[str, Any], monkeypatch: pytest.MonkeyPatch, geumul: Any
) -> None:
    from geumul.commands import assets as asset_commands
    from geumul.commands import scenes as scene_commands

    def refuse(*_a: object, **_k: object) -> None:
        raise AssertionError("wrote locally")

    monkeypatch.delenv("GEUMUL_WRITER")
    monkeypatch.setattr(scene_commands, "write_scene", refuse)
    monkeypatch.setattr(asset_commands, "perform", refuse)
    port = int(os.environ["GEUMUL_PORT"])
    up, stop = threading.Event(), threading.Event()

    def serve() -> None:
        async def go() -> None:
            server = await start_app_server(port=port)
            up.set()
            while not stop.is_set():
                await asyncio.sleep(0.02)
            await server.close()

        asyncio.run(go())

    thread = threading.Thread(target=serve)
    thread.start()
    try:
        assert up.wait(10)
        monkeypatch.setenv("MYCELIUM_ROOM_ID", "embodied-general")
        code, out, err = geumul("set", "demo", "lights.key.intensity=6", "--thread", "work/x")
        assert code == 0, err
        assert json.loads(out)["changes"] == [{"path": "lights.key.intensity", "from": 3, "to": 6}]
        # the server's writer records the thread the change was made in
        log = (served["root"] / ".geumul/studio/demo.log.jsonl").read_text().splitlines()
        assert json.loads(log[-1])["thread"] == {"room": "embodied-general", "task": "work/x"}
        (served["root"] / "models" / "chair.glb").write_bytes(b"glTF")
        code, out, err = geumul("add", "models/chair.glb", "--json")
        assert code == 0, err
        assert json.loads(out)["assets"][0]["result"] == "added"
    finally:
        stop.set()
        thread.join(10)


def test_a_server_restarts_on_its_port_at_once(served: dict[str, Any]) -> None:
    """A stopped server's connections linger in TIME_WAIT for a minute; the
    next one on that port must still start (SO_REUSEADDR, as Node sets it), and
    a second server must still be refused while the first is up."""

    async def go() -> None:
        first = await start_app_server(port=0)
        port = first.port
        try:
            # A keep-alive connection the server closes on the way down: its
            # side of it is left in TIME_WAIT.
            async with aiohttp.ClientSession() as s:
                async with s.get(f"{first.url}api/health") as r:
                    assert r.status == 200
                with pytest.raises(OSError) as refused:
                    await start_app_server(port=port)
                assert refused.value.errno == errno.EADDRINUSE
                await first.close()
        finally:
            await first.close()
        again = await start_app_server(port=port)
        try:
            assert again.port == port
        finally:
            await again.close()

    asyncio.run(go())


def test_a_scenes_picture_is_drawn_once_per_state_of_its_files(
    served: dict[str, Any], monkeypatch: pytest.MonkeyPatch
) -> None:
    slug, root = served["slug"], served["root"]
    drawn: list[str] = []

    async def fake(
        _engine: Any, target: Any, *, size: tuple[int, int]
    ) -> tuple[bytes, list[float]]:
        drawn.append(target.ref.name)
        await asyncio.sleep(0.05)  # long enough for the second ask to arrive meanwhile
        return b"RIFF-a-picture", [1.0, 1.0, 1.0]

    monkeypatch.setattr("geumul.server.app.render_scene_thumb", fake)

    async def t(server: AppServer, s: aiohttp.ClientSession) -> None:
        url = f"{server.url}api/projects/{slug}/scenes/demo/thumb"
        # Two at once draw it once.
        a, b = await asyncio.gather(s.get(url), s.get(url))
        first, second = await a.json(), await b.json()
        assert first == second
        assert first["size"] == [1.0, 1.0, 1.0]
        assert first["src"].startswith(f"/api/projects/{slug}/thumbs/scene-")
        assert drawn == ["demo"]
        r = await s.get(f"{server.url}{first['src'][1:]}")
        assert (r.status, await r.read()) == (200, b"RIFF-a-picture")
        assert "immutable" in r.headers["Cache-Control"]
        # Asked again, it comes from the cache, this server's or the next's.
        assert (await (await s.get(url)).json()) == first
        assert drawn == ["demo"]
        # An edit is a new picture.
        scene = root / "scenes/demo.scene.json"
        scene.write_text(scene.read_text().replace('"intensity": 3', '"intensity": 4'))
        changed = await (await s.get(url)).json()
        assert changed["src"] != first["src"]
        assert drawn == ["demo", "demo"]
        # A scene that isn't there, and a picture that was never drawn.
        assert (await s.get(f"{server.url}api/projects/{slug}/scenes/nope/thumb")).status == 404
        r = await s.get(f"{server.url}api/projects/{slug}/thumbs/scene-{'0' * 64}.webp")
        assert r.status == 404

    run(t)


def test_an_edit_can_take_a_key_out_and_the_log_says_so(served: dict[str, Any]) -> None:
    """The studio's undo of a value the file didn't have: ``{ path, remove: true }``."""
    slug, root = served["slug"], served["root"]

    async def t(server: AppServer, s: aiohttp.ClientSession) -> None:
        set_url = f"{server.url}api/projects/{slug}/scenes/demo/set"
        own = {"Origin": f"http://127.0.0.1:{server.port}", "Sec-Fetch-Site": "same-origin"}
        r = await s.post(
            set_url, json={"edits": [{"path": "look.exposure", "value": 1}]}, headers=own
        )
        assert r.status == 200
        assert '"exposure": 1' in (root / "scenes/demo.scene.json").read_text()
        r = await s.post(
            set_url, json={"edits": [{"path": "look.exposure", "remove": True}]}, headers=own
        )
        assert r.status == 200
        assert '"exposure"' not in (root / "scenes/demo.scene.json").read_text()
        changes = (await r.json())["changes"]
        assert [(c["path"], c["from"]) for c in changes] == [("look.exposure", 1)]


def test_a_visitor_leaving_doesnt_stop_a_scenes_picture(
    served: dict[str, Any], monkeypatch: pytest.MonkeyPatch
) -> None:
    slug = served["slug"]
    drawn: list[str] = []
    finished: list[str] = []

    async def fake(
        _engine: Any, target: Any, *, size: tuple[int, int]
    ) -> tuple[bytes, list[float]]:
        drawn.append(target.ref.name)
        await asyncio.sleep(0.3)
        finished.append(target.ref.name)
        return b"RIFF-a-picture", [1.0, 1.0, 1.0]

    monkeypatch.setattr("geumul.server.app.render_scene_thumb", fake)

    async def t(server: AppServer, s: aiohttp.ClientSession) -> None:
        url = f"{server.url}api/projects/{slug}/scenes/demo/thumb"

        async def ask() -> dict[str, Any]:
            async with s.get(url) as r:
                assert r.status == 200
                return await r.json()

        leaver = asyncio.ensure_future(ask())
        await asyncio.sleep(0.05)
        stayer = asyncio.ensure_future(ask())
        await asyncio.sleep(0.05)
        leaver.cancel()  # the first visitor goes away mid-draw
        got = await stayer
        assert got["size"] == [1.0, 1.0, 1.0]
        assert (drawn, finished) == (["demo"], ["demo"])
        # It was kept: asked again, it isn't drawn again.
        assert (await ask()) == got
        assert drawn == ["demo"]

    run(t)


def test_a_mujoco_model_is_served_as_urdf_and_nothing_else(served: dict[str, Any]) -> None:
    root, base = served["root"], f"api/projects/{served['slug']}/files"
    (root / "robots").mkdir()
    (root / "robots" / "arm.xml").write_text(
        "<mujoco model='arm'><worldbody><body name='b'><joint name='j' range='-45 45'/>"
        "<geom type='box' size='0.1 0.1 0.1'/></body></worldbody></mujoco>"
    )
    (root / "robots" / "notes.xml").write_text("<notes>not a robot</notes>")

    async def t(server: AppServer, s: aiohttp.ClientSession) -> None:
        r = await s.get(f"{server.url}{base}/robots/arm.xml?v=1&as=urdf")
        assert r.status == 200
        assert r.headers["Content-Type"] == "application/xml; charset=utf-8"
        text = await r.text()
        assert text.startswith('<robot name="arm">') and '<joint name="j" type="revolute">' in text
        # the XML itself isn't served, and other XML is said to be no robot
        r = await s.get(f"{server.url}{base}/robots/arm.xml")
        assert r.status == 403
        r = await s.get(f"{server.url}{base}/robots/notes.xml?as=urdf")
        assert r.status == 422
        assert "<notes>, not <mujoco>" in (await r.json())["error"]
        r = await s.get(f"{server.url}{base}/robots/gone.xml?as=urdf")
        assert r.status == 404

    run(t)


def test_a_robot_on_its_own_is_served_with_its_meshes_urls(served: dict[str, Any]) -> None:
    """The viewer's robot (#259): where to fetch it, and each mesh as the file names it."""
    root, slug = served["root"], served["slug"]
    base = f"api/projects/{slug}/files"
    (root / "robots" / "assets").mkdir(parents=True)
    (root / "robots" / "assets" / "base.obj").write_text("v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n")
    (root / "robots" / "go2.xml").write_text(
        "<mujoco model='go2'><compiler meshdir='assets'/><asset><mesh file='base.obj'/></asset>"
        "<worldbody><body name='b'><geom type='mesh' mesh='base'/></body></worldbody></mujoco>"
    )
    (root / "robots" / "notes.xml").write_text("<notes>not a robot</notes>")

    async def t(server: AppServer, s: aiohttp.ClientSession) -> None:
        r = await s.get(f"{server.url}{base}/robots/go2.xml?as=robot")
        assert r.status == 200
        got = await r.json()
        assert got["url"] == f"/{base}/robots/go2.xml"
        assert list(got["meshes"].values()) == [f"/{base}/robots/assets/base.obj"]
        # each mesh URL serves the mesh
        r = await s.get(f"{server.url}{next(iter(got['meshes'].values())).lstrip('/')}")
        assert r.status == 200
        r = await s.get(f"{server.url}{base}/robots/notes.xml?as=robot")
        assert r.status == 422
        assert "couldn't read it as a robot" in (await r.json())["error"]
        r = await s.get(f"{server.url}{base}/robots/gone.xml?as=robot")
        assert r.status == 404

    run(t)


def test_a_project_in_a_repositorys_subfolder_finds_its_models(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # issue #155: render, the studio and feed read a scene's files from the project, not the repository
    web = tmp_path / "web"
    (web / "assets").mkdir(parents=True)
    (web / "index.html").write_text("<!doctype html><title>geumul</title>")
    monkeypatch.setenv("GEUMUL_WEB_DIR", str(web))
    repo = tmp_path / "repo"
    (repo / ".git").mkdir(parents=True)
    sub = repo / "geumul"
    (sub / ".geumul").mkdir(parents=True)
    (sub / ".geumul" / "config.toml").write_text("")
    (sub / "scenes").mkdir()
    (sub / "models").mkdir()
    glb = Path(__file__).parent.parent.parent / "parity/project/models/chair.glb"
    (sub / "models" / "x.glb").write_bytes(glb.read_bytes())
    (sub / "scenes" / "a.scene.json").write_text(
        json.dumps({"geumul": 1, "objects": {"chair": {"source": "models/x.glb"}}})
    )
    # what the CLI sends for `render a -p geumul` from the repository's top
    p = register_project(sub)
    assert p and p["path"] == str(sub)

    async def t(server: AppServer, s: aiohttp.ClientSession) -> None:
        body = await (await s.get(f"{server.url}api/projects/{p['slug']}/scenes/a")).json()
        assert body["errors"] == []
        assert body["files"]["models/x.glb"]["mtime"] > 0

    run(t)


def test_a_scene_s_versions_one_as_it_was_and_a_restore(served: dict[str, Any]) -> None:
    slug = served["slug"]

    async def t(server: AppServer, s: aiohttp.ClientSession) -> None:
        own = f"http://127.0.0.1:{server.port}"
        page = {"Origin": own, "Sec-Fetch-Site": "same-origin"}
        base = f"{server.url}api/projects/{slug}"
        for n in (4, 5):
            r = await s.post(f"{base}/scenes/demo/set",
                             json={"edits": [{"path": "lights.key.intensity", "value": n}]})  # fmt: skip
            assert r.status == 200
        got = await (await s.get(f"{base}/scenes/demo/versions")).json()
        # v1: the file before its first change (the demo is a JSON scene geumul didn't make)
        assert [(v["v"], v["changes"]) for v in got["versions"]] == [(1, 0), (2, 1), (3, 1)]
        # v2, as it was: a push's shape, saying which version it is and which is newest
        then = await (await s.get(f"{base}/scenes/demo?v=2")).json()
        assert (then["v"], then["latest"], then["errors"]) == (2, 3, [])
        assert then["data"]["lights"]["key"]["intensity"] == 4
        for bad, status in (("9", 422), ("x", 400), ("0", 400)):
            r = await s.get(f"{base}/scenes/demo?v={bad}")
            assert r.status == status, bad
        assert (
            "no v9; it has 3 versions"
            in (await (await s.get(f"{base}/scenes/demo?v=9")).json())["error"]
        )
        # a restore from the page: a new version, by the person, saying what it put back
        r = await s.post(f"{base}/assets/restore", json={"scene": "demo", "v": "v2"}, headers=page)
        assert r.status == 200, await r.text()
        assert (await r.json())["restored"] == "v2"
        got = await (await s.get(f"{base}/scenes/demo/versions")).json()
        assert got["versions"][-1] | {"at": None} == {
            "v": 4, "at": None, "by": "ana", "from": "v2", "changes": 1, "through": 3,
        }  # fmt: skip
        now = await (await s.get(f"{base}/scenes/demo")).json()
        assert now["data"]["lights"]["key"]["intensity"] == 4
        r = await s.post(f"{base}/assets/restore", json={"scene": "demo", "v": 7}, headers=page)
        assert (r.status, (await r.json())["error"]) == (
            422,
            "demo: there's no v7; it has 4 versions",
        )
        r = await s.post(f"{base}/assets/restore", json={"scene": "nope", "v": 1}, headers=page)
        assert r.status == 404
        r = await s.post(f"{base}/assets/restore", json={"scene": "demo"}, headers=page)
        assert r.status == 400

    run(t)


def test_undo_takes_back_one_row_or_says_what_changed_since(served: dict[str, Any]) -> None:
    from geumul.assets.store import AssetStore

    slug, root = served["slug"], served["root"]
    model = root / "models" / "box.obj"
    store = AssetStore(root)
    model.write_text("v 0 0 0\n")
    aid = store.add([str(model)], by="agent")[0]["id"]
    model.write_text("v 1 0 0\n")
    store.add([str(model)], by="agent")

    async def t(server: AppServer, s: aiohttp.ClientSession) -> None:
        own = f"http://127.0.0.1:{server.port}"
        page = {"Origin": own, "Sec-Fetch-Site": "same-origin"}
        undo = f"{server.url}api/projects/{slug}/undo"
        set_url = f"{server.url}api/projects/{slug}/scenes/demo/set"

        async def post(body: dict[str, Any]) -> tuple[int, dict[str, Any]]:
            r = await s.post(undo, json=body, headers=page)
            return r.status, await r.json()

        # a scene: one save sets the key light, the next the fov; undoing the first takes back only its own
        scene_url = f"{server.url}api/projects/{slug}/scenes/demo"
        before = (await (await s.get(scene_url)).json())["raw"]
        for path, n in (("lights.key.intensity", 4), ("camera.fov", 30)):
            assert (
                await s.post(set_url, json={"edits": [{"path": path, "value": n}]})
            ).status == 200
        rows = (await (await s.get(f"{scene_url}/versions")).json())["versions"]
        key, fov = (r["v"] for r in rows if r["changes"])
        status, got = await post({"kind": "scene", "scene": "demo", "v": key})
        assert status == 200, got
        assert (got["scene"], got["undid"]) == ("demo", f"v{key}")
        now = (await (await s.get(scene_url)).json())["raw"]
        assert now["lights"]["key"].get("intensity") == before["lights"]["key"].get("intensity")
        assert now["camera"]["fov"] == 30
        rows = (await (await s.get(f"{scene_url}/versions")).json())["versions"]
        # by the person, by name, as a save from the page is (#188)
        assert (rows[-1]["v"], rows[-1]["undoes"], rows[-1]["by"]) == (fov + 1, f"v{key}", "ana")
        # the fov changed again after its save: refused, saying what, and nothing written
        assert (
            await s.post(set_url, json={"edits": [{"path": "camera.fov", "value": 40}]})
        ).status == 200
        status, got = await post({"kind": "scene", "scene": "demo", "v": fov})
        assert (status, got["error"]) == (
            409,
            # the demo had no camera, so its save logged the whole new camera
            f"camera changed since, in v{fov + 2}. Undoing v{fov} would lose that, so nothing was undone.",
        )
        assert (await (await s.get(scene_url)).json())["raw"]["camera"]["fov"] == 40
        # an undo of an undo puts it back
        status, got = await post({"kind": "scene", "scene": "demo", "v": fov + 1})
        assert status == 200, got
        assert (await (await s.get(scene_url)).json())["raw"]["lights"]["key"]["intensity"] == 4
        assert (await post({"kind": "scene", "scene": "demo", "v": 99}))[0] == 404
        assert (await post({"kind": "scene", "scene": "nope", "v": 2}))[0] == 404
        # a model: its newest version taken back by restoring the one before
        status, got = await post({"kind": "asset", "id": aid, "v": "v2"})
        assert status == 200, got
        assert got["undid"] == "v2" and model.read_text() == "v 0 0 0\n"
        status, got = await post({"kind": "asset", "id": aid, "v": 2})
        assert (status, got["error"]) == (
            409,
            "models/box.obj changed since, in v3. Undoing v2 would lose that, so nothing was undone.",
        )
        status, got = await post({"kind": "asset", "id": aid, "v": 1})
        assert status == 409 and "when models/box.obj was added" in got["error"]
        # a move: run backwards, as `geumul mv --undo <id>`; once only
        moved = store.move_many([str(model.relative_to(root))], "props/", "agent")
        assert (root / "props" / "box.obj").exists()
        status, got = await post({"kind": "move", "id": moved["move"]})
        assert status == 200, got
        assert (
            got["undid"] == moved["move"]
            and model.exists()
            and not (root / "props" / "box.obj").exists()
        )
        status, got = await post({"kind": "move", "id": moved["move"]})
        assert (status, got["error"]) == (409, f"the move {moved['move']} is already undone")
        assert (await post({"kind": "move", "id": "m_0000000000"}))[0] == 404
        assert (await post({"kind": "move", "v": 1}))[0] == 400
        assert (await post({"kind": "scene", "scene": "demo"}))[0] == 400

    run(t)
