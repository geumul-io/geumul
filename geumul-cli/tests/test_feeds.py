# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""Feeds (#111): frames checked as they come in, runs recorded under
.geumul/feeds, the feed route (CLI only) and the pose it sends to the studio,
`geumul runs`, and what `render --at` asks the render page for."""

from __future__ import annotations

import asyncio
import json
import math
import shutil
from collections.abc import Awaitable, Callable
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import aiohttp
import pytest

from geumul.exceptions import UsageError
from geumul.home import register_project
from geumul.render.jobs import RenderInputError, Target, _pose_at
from geumul.scene.feeds import (
    FeedError,
    FeedRobot,
    RunFile,
    check_frame,
    feeds_dir,
    frames_at,
    list_runs,
    new_run_id,
    read_run,
    remove_runs,
)
from geumul.scene.files import resolve_scene
from geumul.scene.robot import read_robot
from geumul.server.app import AppServer, start_app_server

SCENE = """{
  "geumul": 1,
  "units": "cm",
  "objects": {
    "cart": { "build": { "primitive": "box" }, "at": [0, 0, 0] },
    "arm": { "build": { "primitive": "box" }, "at": [100, 0, 0] }
  }
}
"""
NAMES = {"cart", "arm"}


def test_a_frame_is_checked_and_a_quaternion_made_unit_length() -> None:
    f = check_frame({"t": 1.5, "objects": {"cart": {"at": [1, 2, 3], "rot": [0, 0, 0, 2]}}}, NAMES)
    assert f == {"t": 1.5, "objects": {"cart": {"at": [1, 2, 3], "rot": [0, 0, 0, 1]}}}
    assert check_frame({"t": 2, "objects": {"arm": {"rot": [0, 90, 0]}}}, NAMES)["objects"] == {
        "arm": {"rot": [0, 90, 0]}
    }
    # only some objects, or none, is fine
    assert check_frame({"t": 3, "objects": {}}, NAMES)["objects"] == {}


@pytest.mark.parametrize(
    ("frame", "after", "says"),
    [
        (
            {"t": 1, "objects": {"crate": {"at": [0, 0, 0]}}},
            None,
            'no object "crate" (it has arm, cart)',
        ),
        (
            {"t": 1, "objects": {"cart": {"rot": [0, 0, 0, 0]}}},
            None,
            "quaternion [x, y, z, w] of length 0",
        ),
        ({"t": 1, "objects": {"cart": {"rot": [1, 2]}}}, None, "four (a quaternion x, y, z, w)"),
        ({"t": 1, "objects": {"cart": {"at": [0, "1m", 0]}}}, None, "at must be three numbers"),
        ({"t": 1, "objects": {"cart": {"scale": [1, 1, 1]}}}, None, 'not "scale"'),
        ({"t": 1, "objects": {"cart": {}}}, None, "must have at, rot or joints"),
        ({"t": "1", "objects": {}}, None, "t must be a number"),
        ({"t": math.inf, "objects": {}}, None, "t must be a number"),
        ({"t": 1, "objects": {}}, 2, "t 1 is before the frame before it (2)"),
        ({"time": 1, "objects": {}}, None, 'not "time"'),
        ([1, 2], None, "a frame is an object"),
    ],
)
def test_a_frame_that_cant_be_used_says_why(frame: Any, after: float | None, says: str) -> None:
    with pytest.raises(FeedError, match=None) as e:
        check_frame(frame, NAMES, after)
    assert says in str(e.value)


def test_runs_started_in_the_same_second_get_their_own_ids(tmp_path: Path) -> None:
    now = datetime(2026, 12, 7, 4, 31, 5, tzinfo=UTC)
    assert new_run_id(tmp_path, "demo", now) == "2026-12-07T04-31-05Z"
    d = feeds_dir(tmp_path, "demo")
    d.mkdir(parents=True)
    (d / "2026-12-07T04-31-05Z.jsonl").touch()
    assert new_run_id(tmp_path, "demo", now) == "2026-12-07T04-31-05Z-2"
    (d / "2026-12-07T04-31-05Z-2.jsonl").touch()
    assert new_run_id(tmp_path, "demo", now) == "2026-12-07T04-31-05Z-3"
    # two RunFiles at once never share one
    a, b = RunFile(tmp_path, "other", "agent"), RunFile(tmp_path, "other", "agent")
    assert a.id != b.id
    a.close()
    b.close()


def test_a_run_is_recorded_listed_read_and_removed(tmp_path: Path) -> None:
    r = RunFile(tmp_path, "demo", "agent:sim")
    frames = [
        check_frame({"t": t, "objects": {"cart": {"at": [t, 0, 0]}}}, NAMES) for t in (0, 0.5, 1)
    ]
    r.add(frames)
    r.close()
    assert (tmp_path / ".geumul" / "feeds" / ".gitignore").read_text().endswith("*\n")
    assert read_run(tmp_path, "demo", r.id) == frames
    [listed] = list_runs(tmp_path, "demo")
    assert (listed["run"], listed["frames"], listed["t"], listed["by"]) == (
        r.id,
        3,
        [0, 1],
        "agent:sim",
    )
    assert "ended" in listed
    # a run whose summary is gone (a crash) is still listed, from its frames
    (feeds_dir(tmp_path, "demo") / f"{r.id}.json").unlink()
    assert list_runs(tmp_path, "demo")[0]["frames"] == 3
    with pytest.raises(UsageError, match='no run "2026-01-01T00-00-00Z"'):
        remove_runs(tmp_path, "demo", ["2026-01-01T00-00-00Z"])
    with pytest.raises(UsageError, match="isn't a run id"):
        read_run(tmp_path, "demo", "../../secret")
    assert remove_runs(tmp_path, "demo", [r.id]) == [r.id]
    assert list_runs(tmp_path, "demo") == []


def test_frames_at_picks_the_samples_around_a_time() -> None:
    frames = [
        {"t": 0, "objects": {"cart": {"at": [0, 0, 0]}, "arm": {"rot": [0, 0, 0]}}},
        {"t": 1, "objects": {"cart": {"at": [1, 0, 0]}}},
        {"t": 2, "objects": {"cart": {"at": [2, 0, 0]}}},
        {"t": 3, "objects": {"cart": {"at": [3, 0, 0]}, "arm": {"rot": [0, 90, 0]}}},
    ]
    assert frames_at(frames, 1.5) == [
        {"t": 0, "objects": {"arm": {"rot": [0, 0, 0]}}},
        {"t": 1, "objects": {"cart": {"at": [1, 0, 0]}}},
        {"t": 2, "objects": {"cart": {"at": [2, 0, 0]}}},
        {"t": 3, "objects": {"arm": {"rot": [0, 90, 0]}}},
    ]
    # before the first and after the last: that sample alone
    assert frames_at(frames, -1)[0] == {
        "t": 0,
        "objects": {"cart": {"at": [0, 0, 0]}, "arm": {"rot": [0, 0, 0]}},
    }
    assert frames_at(frames, 9) == [frames[3]]


def test_render_at_asks_for_the_newest_run_unless_told(tmp_path: Path) -> None:
    (tmp_path / "scenes").mkdir()
    (tmp_path / "scenes" / "demo.scene.json").write_text(SCENE)
    ref = resolve_scene(tmp_path, "demo", tmp_path)
    assert ref
    target = Target("scene", tmp_path, "p", ref)
    assert _pose_at(target, {}) == (None, None, [])
    with pytest.raises(RenderInputError, match="no runs yet"):
        _pose_at(target, {"at": 1})
    with pytest.raises(RenderInputError, match="--run needs --at"):
        _pose_at(target, {"run": "2026-12-07T04-31-05Z"})
    d = feeds_dir(tmp_path, "demo")
    d.mkdir(parents=True)
    for run, x in (("2026-12-07T04-31-05Z", 1), ("2026-12-07T05-00-00Z", 2)):
        (d / f"{run}.jsonl").write_text(
            "".join(
                json.dumps({"t": t, "objects": {"cart": {"at": [x * t, 0, 0]}}}) + "\n"
                for t in (0, 10)
            )
        )
    pose, words, warnings = _pose_at(target, {"at": 2.5})
    assert words == "run 2026-12-07T05-00-00Z at 2.5 s"
    assert pose == {"t": 2.5, "frames": [{"t": 0, "objects": {"cart": {"at": [0, 0, 0]}}},
                                         {"t": 10, "objects": {"cart": {"at": [20, 0, 0]}}}]}  # fmt: skip
    assert warnings == []
    _, words, warnings = _pose_at(target, {"at": 12, "run": "2026-12-07T04-31-05Z"})
    assert words == "run 2026-12-07T04-31-05Z at 12 s"
    assert warnings == [
        "--at 12 is outside run 2026-12-07T04-31-05Z (0 to 10 s); each object is shown at its last place"
    ]


# ── the routes, on a running server ───────────────────────────────────────────


@pytest.fixture
def served(project: Path, tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> dict[str, Any]:
    web = tmp_path / "web"
    web.mkdir()
    (web / "index.html").write_text("<!doctype html><title>geumul</title>")
    monkeypatch.setenv("GEUMUL_WEB_DIR", str(web))
    (project / "scenes").mkdir()
    (project / "scenes" / "demo.scene.json").write_text(SCENE)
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


def test_a_feed_moves_the_studio_and_is_recorded(served: dict[str, Any]) -> None:
    slug, root = served["slug"], served["root"]

    async def t(server: AppServer, s: aiohttp.ClientSession) -> None:
        own = f"http://127.0.0.1:{server.port}"
        url = f"{server.url}api/projects/{slug}/scenes/demo"
        frame = {"t": 0, "objects": {"cart": {"at": [10, 0, 0]}}}
        # Only the CLI feeds: not the app's own page, not another site.
        for headers in (
            {"Origin": own, "Sec-Fetch-Site": "same-origin"},
            {"Origin": "https://evil.example"},
        ):
            r = await s.post(f"{url}/feed", json={"frames": [frame]}, headers=headers)
            assert r.status == 403, headers
        async with s.ws_connect(f"{server.url}api/live", origin=own) as ws:
            assert (await ws.receive_json(timeout=3))["type"] == "hello"
            await ws.send_json({"type": "watch", "project": slug, "scene": "demo"})
            assert (await ws.receive_json(timeout=3))["type"] == "scene"

            r = await s.post(f"{url}/feed", json={"frames": [frame]})
            assert r.status == 200
            started = await r.json()
            run_id = started["run"]
            assert (started["frames"], started["t"]) == (1, [0, 0])
            pose = await ws.receive_json(timeout=3)
            assert pose == {"type": "pose", "project": slug, "scene": "demo", "run": run_id, "t": 0,
                            "objects": {"cart": {"at": [10, 0, 0]}}}  # fmt: skip

            # The pose holds each object's newest place: arm joins, cart stays.
            r = await s.post(f"{url}/feed", json={"run": run_id, "frames": [
                {"t": 0.5, "objects": {"arm": {"rot": [0, 0, 0, 1]}}},
            ]})  # fmt: skip
            assert (await r.json())["frames"] == 2
            pose = await ws.receive_json(timeout=3)
            assert pose["objects"] == {"cart": {"at": [10, 0, 0]}, "arm": {"rot": [0, 0, 0, 1]}}

            # The run is listed as recording, and can't be removed while it is.
            listed = (await (await s.get(f"{url}/runs")).json())["runs"]
            assert [(r["run"], r.get("recording")) for r in listed] == [(run_id, True)]
            r = await s.post(f"{url}/runs/rm", json={"runs": [run_id]})
            assert r.status == 409

            # A bad frame ends the run, after the good ones before it.
            r = await s.post(f"{url}/feed", json={"run": run_id, "frames": [
                {"t": 1, "objects": {"cart": {"at": [20, 0, 0]}}},
                {"t": 0.9, "objects": {}},
            ]})  # fmt: skip
            assert r.status == 422
            body = await r.json()
            assert (body["index"], body["frames"]) == (1, 3)
            assert "before the frame before it" in body["error"]
            # The run's end: a pose still waiting for its turn isn't sent after it.
            seen = [await ws.receive_json(timeout=3)]
            while seen[-1]["type"] != "run-end":
                seen.append(await ws.receive_json(timeout=3))
            assert seen[-1] == {"type": "run-end", "project": slug, "scene": "demo", "run": run_id}
            r = await s.post(f"{url}/feed", json={"run": run_id, "frames": [frame]})
            assert r.status == 404

        # The scene file never changed; the frames are in the run.
        assert (root / "scenes" / "demo.scene.json").read_text() == SCENE
        r = await s.get(f"{url}/runs/{run_id}")
        assert r.status == 200
        assert [json.loads(line)["t"] for line in (await r.text()).splitlines()] == [0, 0.5, 1]
        assert (await s.get(f"{url}/runs/2026-01-01T00-00-00Z")).status == 404
        r = await s.post(f"{url}/runs/rm", json={"runs": "all"})
        assert (await r.json())["removed"] == [run_id]
        assert (await (await s.get(f"{url}/runs")).json())["runs"] == []
        # An unknown object is refused by name.
        r = await s.post(
            f"{url}/feed", json={"frames": [{"t": 0, "objects": {"crate": {"at": [0, 0, 0]}}}]}
        )
        assert r.status == 422
        assert 'no object "crate"' in (await r.json())["error"]
        # A path isn't a scene's name.
        assert (await s.get(f"{server.url}api/projects/{slug}/scenes/..%2Fx/runs")).status in (
            400,
            404,
        )

    run(t)


def test_geumul_runs_lists_and_removes(project: Path, geumul: Any) -> None:
    (project / "scenes").mkdir()
    (project / "scenes" / "demo.scene.json").write_text(SCENE)
    code, out, err = geumul("runs", "demo")
    assert (code, json.loads(out)) == (0, {"runs": []})
    assert "No runs of demo yet" in err
    r = RunFile(project, "demo", "agent:sim")
    r.add([{"t": 0, "objects": {}}, {"t": 2.5, "objects": {}}])
    r.close()
    code, out, _ = geumul("runs", "demo")
    [got] = json.loads(out)["runs"]
    assert (code, got["run"], got["frames"], got["t"], got["by"]) == (
        0,
        r.id,
        2,
        [0, 2.5],
        "agent:sim",
    )
    assert not got.get("recording")
    code, _, err = geumul("runs", "demo", "--rm", r.id, "--all")
    assert code == 2
    code, out, _ = geumul("runs", "demo", "--all")
    assert (code, json.loads(out)) == (0, {"removed": [r.id]})
    assert list_runs(project, "demo") == []


def test_geumul_feed_and_render_at_check_their_input(project: Path, geumul: Any) -> None:
    (project / "scenes").mkdir()
    (project / "scenes" / "demo.scene.json").write_text(SCENE)
    code, _, err = geumul("feed", "demo")
    assert code == 2
    assert "feed reads frames from stdin" in err
    code, _, err = geumul("render", "demo", "--run", "2026-12-07T04-31-05Z")
    assert (code, "--run needs --at" in err) == (2, True)
    code, _, err = geumul("render", "demo", "--at", "soon")
    assert (code, "--at must be a time in seconds" in err) == (2, True)


# ── a robot's joints ──────────────────────────────────────────────────────────

ARM = Path(__file__).parent / "fixtures" / "robot" / "arm_description"


def _arm() -> FeedRobot:
    return FeedRobot(read_robot(ARM / "urdf" / "arm.urdf"), "arm_description/urdf/arm.urdf")


def test_joints_are_checked_as_the_scenes_own_and_recorded_as_numbers() -> None:
    robots = {"arm": _arm()}
    f = check_frame(
        {"t": 0, "objects": {"arm": {"joints": {"shoulder": 40, "elbow": "0.5rad", "slide": "5cm"}}}},
        {"arm"}, robots=robots, units="cm",
    )  # fmt: skip
    joints = f["objects"]["arm"]["joints"]
    # degrees for one that turns, the scene's units (cm here) for one that slides
    assert joints["shoulder"] == 40
    assert joints["elbow"] == pytest.approx(math.degrees(0.5))
    assert joints["slide"] == pytest.approx(5)


@pytest.mark.parametrize(
    ("joints", "says"),
    [
        ({"shoulder": 100}, "objects.arm.joints.shoulder: 100° is past the joint's limit"),
        ({"slide": "50cm"}, "objects.arm.joints.slide: "),
        ({"knee": 1}, 'objects.arm.joints: no joint "knee"'),
        ({"tool_point": 1}, "is a fixed joint"),
        ({"grip_mirror": 0}, "follows grip; set that one"),
        ({"shoulder": [1]}, "must be a number, or a string"),
    ],
)
def test_a_joint_that_cant_be_used_says_why(joints: dict[str, Any], says: str) -> None:
    with pytest.raises(FeedError) as e:
        check_frame(
            {"t": 0, "objects": {"arm": {"joints": joints}}}, {"arm"}, robots={"arm": _arm()}
        )
    assert says in str(e.value)


def test_only_a_robot_takes_joints() -> None:
    with pytest.raises(FeedError, match="objects.cart isn't a robot"):
        check_frame({"t": 0, "objects": {"cart": {"joints": {"a": 1}}}}, NAMES)


def test_frames_at_picks_each_joint_on_its_own() -> None:
    frames = [
        {"t": 0, "objects": {"arm": {"joints": {"shoulder": 0, "elbow": 0}}}},
        {"t": 1, "objects": {"arm": {"joints": {"shoulder": 10}}}},
        {"t": 2, "objects": {"arm": {"joints": {"shoulder": 20, "elbow": 40}}}},
    ]
    assert frames_at(frames, 1.5) == [
        {"t": 0, "objects": {"arm": {"joints": {"elbow": 0}}}},
        {"t": 1, "objects": {"arm": {"joints": {"shoulder": 10}}}},
        {"t": 2, "objects": {"arm": {"joints": {"shoulder": 20, "elbow": 40}}}},
    ]


def test_a_feed_moves_a_robots_joints(
    project: Path, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    web = tmp_path / "web"
    web.mkdir()
    (web / "index.html").write_text("<!doctype html><title>geumul</title>")
    monkeypatch.setenv("GEUMUL_WEB_DIR", str(web))
    shutil.copytree(ARM, project / "arm_description")
    (project / "scenes").mkdir()
    (project / "scenes" / "bench.scene.json").write_text(
        '{"geumul": 1, "objects": {"arm": {"source": "../arm_description/urdf/arm.urdf"}}}'
    )
    p = register_project(project)
    assert p
    slug = p["slug"]

    async def t(server: AppServer, s: aiohttp.ClientSession) -> None:
        own = f"http://127.0.0.1:{server.port}"
        url = f"{server.url}api/projects/{slug}/scenes/bench/feed"
        async with s.ws_connect(f"{server.url}api/live", origin=own) as ws:
            await ws.receive_json(timeout=3)
            await ws.send_json({"type": "watch", "project": slug, "scene": "bench"})
            assert (await ws.receive_json(timeout=3))["type"] == "scene"
            r = await s.post(
                url, json={"frames": [{"t": 0, "objects": {"arm": {"joints": {"shoulder": 30}}}}]}
            )
            assert r.status == 200, await r.text()
            run_id = (await r.json())["run"]
            assert (await ws.receive_json(timeout=3))["objects"] == {
                "arm": {"joints": {"shoulder": 30}}
            }
            # the pose holds each joint's newest value
            await asyncio.sleep(0.05)
            r = await s.post(
                url,
                json={
                    "run": run_id,
                    "frames": [{"t": 1, "objects": {"arm": {"joints": {"elbow": 10}}}}],
                },
            )
            assert (await ws.receive_json(timeout=3))["objects"] == {
                "arm": {"joints": {"shoulder": 30, "elbow": 10}}
            }
            # past a limit: an error on that line, like a bad name
            r = await s.post(
                url,
                json={
                    "run": run_id,
                    "frames": [{"t": 2, "objects": {"arm": {"joints": {"shoulder": 120}}}}],
                },
            )
            assert r.status == 422
            assert (await r.json())["index"] == 0
            assert "past the joint's limit" in (await r.json())["error"]

    run(t)
