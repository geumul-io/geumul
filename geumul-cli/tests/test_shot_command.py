# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""``geumul shot``: a scene's shots from the command line, each write a scene change."""

from __future__ import annotations

import asyncio
import json
import threading
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import aiohttp
import pytest

from conftest import LAST
from geumul.home import register_project
from geumul.server.app import start_app_server

SCENE = """{
  "geumul": 1,
  "units": "cm",
  // the chair, in centimetres
  "objects": { "chair": { "build": { "primitive": "box", "size": [40, 80, 40] } } },
  "lights": { "key": { "type": "point", "intensity": 50 } }
}
"""


@pytest.fixture
def demo(project: Path) -> Path:
    """The scene as USD, as a scene is now: its file and base layer."""
    from geumul.scene import jsonc, usd

    (project / "scenes").mkdir()
    f = project / "scenes" / "demo.scene.usda"
    usd.convert(jsonc.parse(SCENE), f, project=project)
    return f


def shots(f: Path) -> dict[str, Any]:
    from geumul.scene import usd

    return usd.read(f).get("shots", {})


def written(f: Path) -> str:
    """Both of a USD scene's files, as text: what a refused write mustn't change."""
    from geumul.scene import usd

    return f.read_text() + usd.base_path(f).read_text()


def test_adds_keys_lists_and_removes_each_as_a_scene_change(geumul: Any, demo: Path) -> None:
    code, out, err = geumul("shot", "demo", "add", "push-in", "--duration", "8")
    assert code == 0, err
    added = json.loads(out)
    assert added["path"] == str(demo)
    assert (added["shot"], added["duration"], added["fps"]) == ("push-in", 8, 24)
    assert added["changes"] == [{"path": "shots", "to": {"push-in": {"duration": 8, "tracks": {}}}}]
    assert LAST["command"] == "shot"
    assert shots(demo) == {"push-in": {"duration": 8, "tracks": {}}}

    assert (
        geumul("shot", "demo", "push-in", "key", "objects.chair.rotate", "2", "[0, 0, 0]")[0] == 0
    )
    assert geumul("shot", "demo", "push-in", "key", "objects.chair.rotate", "6", "[0,90,0]")[0] == 0
    # a key at a time that has one replaces it, and keys stay in time order
    assert geumul("shot", "demo", "push-in", "key", "objects.chair.rotate", "2", "[0,45,0]")[0] == 0
    assert geumul("shot", "demo", "push-in", "key", "lights.key.color", "1", "#ffcc88")[0] == 0
    track = shots(demo)["push-in"]["tracks"]
    assert track["objects.chair.rotate"] == [
        {"t": 2, "value": [0, 45, 0]},
        {"t": 6, "value": [0, 90, 0]},
    ]
    assert track["lights.key.color"] == [{"t": 1, "value": "#ffcc88"}]

    code, out, _ = geumul("shot", "demo")
    assert json.loads(out)["shots"] == [
        {"name": "push-in", "duration": 8, "fps": 24, "tracks": 2, "keys": 3}
    ]
    code, out, _ = geumul("--json", "shot", "demo", "push-in")
    assert json.loads(out)["tracks"]["lights.key.color"] == [{"t": 1, "value": "#ffcc88"}]

    assert geumul("shot", "demo", "push-in", "unkey", "objects.chair.rotate", "6")[0] == 0
    assert shots(demo)["push-in"]["tracks"]["objects.chair.rotate"] == [
        {"t": 2, "value": [0, 45, 0]}
    ]
    assert geumul("shot", "demo", "push-in", "unkey", "lights.key.color")[0] == 0
    assert "lights.key.color" not in shots(demo)["push-in"]["tracks"]

    code, out, _ = geumul("changes", "demo")
    assert code == 0
    assert out.count("shots.push-in") >= 5

    assert geumul("shot", "demo", "rm", "push-in")[0] == 0
    assert shots(demo) == {}


def test_a_key_without_a_value_is_the_scenes_own_in_its_units(geumul: Any, demo: Path) -> None:
    geumul("shot", "demo", "add", "move")
    # written: as written
    assert geumul("set", "demo", "camera.at=[0, 120, 400]")[0] == 0
    assert geumul("shot", "demo", "move", "key", "camera.at", "0")[0] == 0
    # not written: its default, a length in the file's units (a light stands 2 m up)
    assert geumul("shot", "demo", "move", "key", "lights.key.at", "0")[0] == 0
    assert geumul("shot", "demo", "move", "key", "camera.fov", "0")[0] == 0
    tracks = shots(demo)["move"]["tracks"]
    assert tracks["camera.at"] == [{"t": 0, "value": [0, 120, 400]}]
    assert tracks["lights.key.at"] == [{"t": 0, "value": [0, 200, 0]}]
    assert tracks["camera.fov"] == [{"t": 0, "value": 35}]


def test_keys_a_messages_view_in_the_files_units(geumul: Any, demo: Path) -> None:
    geumul("shot", "demo", "add", "move")
    line = "↳ geumul:proj/scene/demo · change 3 · view from 0.5,1,3 to 0,0.4,0 at 40°"
    code, out, err = geumul("shot", "demo", "move", "key", "camera", "2.5", "--from", line)
    assert code == 0, err
    got = json.loads(out)
    assert (got["shot"], got["t"], got["from"]) == ("move", 2.5, "message")
    assert got["keyed"] == ["camera.at", "camera.target", "camera.fov"]
    assert [c["path"] for c in json.loads(out)["changes"]] == [
        'shots.move.tracks["camera.at"]',
        'shots.move.tracks["camera.target"]',
        'shots.move.tracks["camera.fov"]',
    ]
    tracks = shots(demo)["move"]["tracks"]
    assert tracks["camera.at"] == [{"t": 2.5, "value": [50, 100, 300]}]
    assert tracks["camera.target"] == [{"t": 2.5, "value": [0, 40, 0]}]
    assert tracks["camera.fov"] == [{"t": 2.5, "value": 40}]


@pytest.mark.parametrize(
    ("argv", "says"),
    [
        (["shot", "demo", "add", "ls"], "can't be a shot's name"),
        (["shot", "demo", "add", "push in"], "can't be a shot's name"),
        (["shot", "demo", "nope"], 'demo has no shot "nope"'),
        (["shot", "demo", "move", "key", "camera.at", "soon"], "the time is seconds"),
        (["shot", "demo", "move", "key", "camera.at", "1"], "demo has no camera.at"),
        (["shot", "demo", "move", "key", "camera.fov", "1", "500"], "must be between 1 and 170"),
        (
            ["shot", "demo", "move", "key", "objects.stool.at", "1", "[0,0,0]"],
            'no object named "stool"',
        ),
        (["shot", "demo", "move", "key", "objects.chair.source", "1", "a.glb"], "can't be keyed"),
        (["shot", "demo", "move", "key", "camera", "1"], "key camera takes --from"),
        (
            ["shot", "demo", "move", "key", "objects.chair.at", "1", "--from", "studio"],
            "--from gives a camera",
        ),  # fmt: skip
        (["shot", "demo", "move", "unkey", "camera.fov", "1"], "has no track camera.fov"),
        (["shot", "demo", "move", "dance"], "isn't something shot does"),
    ],
)
def test_refuses_what_isnt_one_with_one_line(geumul: Any, demo: Path, argv: list[str], says: str) -> None:  # fmt: skip
    geumul("shot", "demo", "add", "move")
    before = written(demo)
    code, _, err = geumul(*argv)
    assert code == 2, err
    assert says in err
    assert written(demo) == before


@pytest.fixture
def studio(
    project: Path, demo: Path, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> Iterator[Any]:
    """The geumul app, in a thread, with the studio open on demo."""
    web = tmp_path / "web"
    web.mkdir()
    (web / "index.html").write_text("<!doctype html><title>geumul</title>")
    monkeypatch.setenv("GEUMUL_WEB_DIR", str(web))
    p = register_project(project)
    assert p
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
    server = ready["server"]

    async def look(camera: dict[str, Any] | None) -> Any:
        own = f"http://127.0.0.1:{server.port}"
        async with aiohttp.ClientSession() as s:
            if camera:
                async with s.ws_connect(f"{server.url}api/live", origin=own) as ws:
                    await ws.receive_json(timeout=3)
                    await ws.send_json({"type": "camera", "project": p["slug"], "scene": "demo", **camera})  # fmt: skip
                    await asyncio.sleep(0.2)
            r = await s.get(f"{server.url}api/projects/{p['slug']}/scenes/demo/camera")
            return r.status, await r.json()

    yield server, lambda camera=None: asyncio.run_coroutine_threadsafe(look(camera), loop).result(10)  # fmt: skip
    asyncio.run_coroutine_threadsafe(server.close(), loop).result(10)
    loop.call_soon_threadsafe(loop.stop)
    t.join(5)


def test_keys_the_studios_camera(geumul: Any, demo: Path, studio: Any, monkeypatch: pytest.MonkeyPatch) -> None:  # fmt: skip
    server, look = studio
    monkeypatch.setenv("GEUMUL_PORT", str(server.port))
    geumul("shot", "demo", "add", "move")
    # not open in the studio: nothing to key, and it says why
    assert look() == (
        404,
        {"error": "the studio isn't showing demo; open it there, then ask again"},
    )
    code, _, err = geumul("shot", "demo", "move", "key", "camera", "0", "--from", "studio")
    assert code == 2
    assert "the studio isn't showing demo" in err

    status, body = look({"position": [1.5, 1.2, 3], "target": [0, 0.5, 0], "fov": 30})
    assert (status, body) == (200, {"camera": {"position": [1.5, 1.2, 3], "target": [0, 0.5, 0], "fov": 30}})  # fmt: skip
    code, out, err = geumul("shot", "demo", "move", "key", "camera.at", "4", "--from", "studio")
    assert code == 0, err
    assert json.loads(out)["changes"] == [
        {"path": 'shots.move.tracks["camera.at"]', "to": [{"t": 4, "value": [150, 120, 300]}]}
    ]
    assert shots(demo)["move"]["tracks"] == {"camera.at": [{"t": 4, "value": [150, 120, 300]}]}
