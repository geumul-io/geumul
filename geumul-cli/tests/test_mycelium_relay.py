# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""The Mycelium relay (/api/mycelium/*) against a stand-in mycelium CLI
(fixtures/fake_mycelium.py): who may ask, the shapes it answers, and what it
posts, as the person, with what was on screen."""

from __future__ import annotations

import asyncio
import base64
import json
import os
import shlex
import sys
from collections.abc import Awaitable, Callable
from pathlib import Path

import aiohttp
import pytest

from geumul.context_line import AGENTS, context_in
from geumul.server.app import AppServer, start_app_server

FAKE = Path(__file__).parent / "fixtures" / "fake_mycelium.py"
PNG = b"\x89PNG\r\n\x1a\n" + b"\0" * 32
TOKEN = "geumul:7k2p9qxm"


@pytest.fixture
def calls(
    home: Path, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> Callable[[], list[list[str]]]:
    """Points [mycelium] cli at the stand-in; returns what it was asked, in order."""
    # a page to serve, so the server starts without a built web app (CI's python job has none)
    web = tmp_path / "web"
    web.mkdir()
    (web / "index.html").write_text("<!doctype html><title>geumul</title>")
    monkeypatch.setenv("GEUMUL_WEB_DIR", str(web))
    log = tmp_path / "mycelium-calls.jsonl"
    monkeypatch.setenv("FAKE_MYCELIUM_LOG", str(log))
    cfg = Path(os.environ["GEUMUL_HOME"])
    cfg.mkdir(parents=True, exist_ok=True)
    cli = f"{shlex.quote(sys.executable)} {shlex.quote(str(FAKE))}"
    (cfg / "config.toml").write_text(f"[mycelium]\ncli = {json.dumps(cli)}\n")

    def read() -> list[list[str]]:
        return [json.loads(x) for x in log.read_text().splitlines()] if log.exists() else []

    return read


def run(
    test: Callable[[AppServer, aiohttp.ClientSession, dict[str, str]], Awaitable[None]],
) -> None:
    async def go() -> None:
        server = await start_app_server(port=0)
        try:
            async with aiohttp.ClientSession() as s:
                page = {
                    "Origin": f"http://127.0.0.1:{server.port}",
                    "Sec-Fetch-Site": "same-origin",
                }
                await test(server, s, page)
        finally:
            await server.close()

    asyncio.run(go())


def sent(calls: list[list[str]]) -> list[list[str]]:
    return [c for c in calls if c[1:3] in (["room", "send"], ["board", "send"])]


def test_only_the_apps_own_page_may_post(calls: Callable[[], list[list[str]]]) -> None:
    async def t(server: AppServer, s: aiohttp.ClientSession, page: dict[str, str]) -> None:
        rooms = f"{server.url}api/mycelium/rooms"
        post = f"{server.url}api/mycelium/post"
        body = json.dumps({"room": "geumul", "text": "hi", "context": {"token": TOKEN}})
        js = {"Content-Type": "application/json"}
        # Another site: neither reads nor posts.
        for headers in ({"Origin": "https://evil.example"}, {"Sec-Fetch-Site": "cross-site"},
                        {"Origin": page["Origin"], "Sec-Fetch-Site": "cross-site"}):  # fmt: skip
            assert (await s.get(rooms, headers=headers)).status == 403, headers
            assert (await s.post(post, data=body, headers={**js, **headers})).status == 403, headers
        # No Origin: never a post (the CLI can't post as the person)...
        assert (await s.post(post, data=body, headers=js)).status == 403
        assert sent(calls()) == []
        # ...but a read: a same-origin GET carries no Origin, and a webview (the desktop
        # app's WebKit) may not send Sec-Fetch-Site either.
        assert (await s.get(rooms, headers={"Sec-Fetch-Site": "same-origin"})).status == 200
        assert (await s.get(rooms)).status == 200
        assert (await s.post(post, data=body, headers={**js, **page})).status == 200
        # the desktop app's window loads from the same origin; WebKit may leave out Sec-Fetch-Site
        assert (
            await s.post(post, data=body, headers={**js, "Origin": page["Origin"]})
        ).status == 200
        assert (
            await s.post(post, data=body, headers={"Content-Type": "text/plain", **page})
        ).status == 415
        assert (await s.get(f"{server.url}api/mycelium/nope", headers=page)).status == 404

    run(t)


def test_rooms_most_recently_active_first_with_their_members(
    calls: Callable[[], list[list[str]]],
) -> None:
    async def t(server: AppServer, s: aiohttp.ClientSession, page: dict[str, str]) -> None:
        r = await s.get(f"{server.url}api/mycelium/rooms", headers=page)
        got = await r.json()
        assert [x["room"] for x in got] == ["geumul", "furniture-kit"]
        assert got[0]["url"] == "http://localhost:3000/rooms/geumul"
        assert got[0]["last_activity"] == "2026-12-06T06:00:00+00:00"
        assert got[0]["members"] == [
            {"handle": "julia", "kind": "person", "working": False},
            {"handle": "lead", "kind": "agent", "working": True},
            {"handle": "coder", "kind": "agent", "working": False},
        ]

    run(t)


def test_threads_every_channel_then_each_thread_naming_the_asset(
    calls: Callable[[], list[list[str]]],
) -> None:
    async def t(server: AppServer, s: aiohttp.ClientSession, page: dict[str, str]) -> None:
        r = await s.get(f"{server.url}api/mycelium/threads?ref={TOKEN}@v3", headers=page)
        got = await r.json()
        assert [(x["room"], x["thread_id"], x["kind"], x["mentions"]) for x in got] == [
            ("geumul", "t_chair", "task", 2),
            ("geumul", None, "channel", 1),
            ("furniture-kit", None, "channel", 0),
        ]
        chair = got[0]
        assert chair["title"] == "Chair: a thinner back rail"
        assert chair["last_activity"] == "2026-12-06T06:30:00Z"
        assert chair["url"] == "http://localhost:3000/rooms/geumul/board/t_chair"
        # any version: the search is by the asset, not the version asked about
        assert next(c for c in calls() if c[1:3] == ["room", "search"])[5:7] == ["--ref", TOKEN]
        # asked again, it's kept: no second search
        searches = len([c for c in calls() if c[1:3] == ["room", "search"]])
        await s.get(f"{server.url}api/mycelium/threads?ref={TOKEN}", headers=page)
        assert len([c for c in calls() if c[1:3] == ["room", "search"]]) == searches
        for bad in ("", "?ref=chair", "?ref=geumul:x"):
            r = await s.get(f"{server.url}api/mycelium/threads{bad}", headers=page)
            assert r.status == 400, bad

    run(t)


def test_threads_for_a_scene_and_only_that_scene(calls: Callable[[], list[list[str]]]) -> None:
    async def t(server: AppServer, s: aiohttp.ClientSession, page: dict[str, str]) -> None:
        r = await s.get(
            f"{server.url}api/mycelium/threads?ref=geumul:scene/campus-hq", headers=page
        )
        assert r.status == 200
        got = await r.json()
        # campus-hq-floor-1's message isn't campus-hq's: the channel keeps its one mention
        assert [(x["thread_id"], x["mentions"]) for x in got if x["room"] == "geumul"] == [
            ("t_chair", 2),
            (None, 1),
        ]
        search = next(c for c in calls() if c[1:3] == ["room", "search"])
        assert search[5:7] == ["--ref", "geumul:scene/campus-hq"]
        for bad in ("geumul:scene/", "geumul:scene/../x", "geumul:scenes/x", "geumul:scene/a b"):
            r = await s.get(f"{server.url}api/mycelium/threads", params={"ref": bad}, headers=page)
            assert r.status == 400, bad

    run(t)


def test_posts_as_the_person_with_what_was_on_screen(calls: Callable[[], list[list[str]]]) -> None:
    async def t(server: AppServer, s: aiohttp.ClientSession, page: dict[str, str]) -> None:
        post = f"{server.url}api/mycelium/post"
        js = {"Content-Type": "application/json", **page}
        context = {
            "token": f"{TOKEN}@v3",
            "camera": {"position": [0, 1.23456, 3], "target": [0, 0.4, 0], "fov": 35},
            "selection": ["seat", "back"],
            "clip": {"name": "Wave", "time": 0.5},
            "point": [0.1, 0.2, 0.3],
        }
        snapshot = "data:image/png;base64," + base64.b64encode(PNG).decode()
        body = {
            "room": "geumul",
            "text": "can the back rail go thinner?",
            "context": context,
            "snapshot": snapshot,
        }
        r = await s.post(post, data=json.dumps(body), headers=js)
        assert r.status == 200
        assert await r.json() == {
            "room": "geumul",
            "thread": None,
            "message_id": "m-sent",
            "url": "http://localhost:3000/rooms/geumul#m-sent",
        }
        (channel,) = sent(calls())
        # as whoever the CLI is: never --as
        assert "--as" not in channel and "--handle" not in channel
        text = channel[channel.index("--body") + 1]
        # under the words, Mycelium's context block: what was on screen, and its
        # address in the app (the page's own), for the chip and for agents
        assert text.splitlines()[:-1] == [
            "can the back rail go thinner?",
            "",
            "```mycelium-context",
            "ref: geumul:7k2p9qxm@v3",
            f"url: {page['Origin']}/a/7k2p9qxm@v3",
            "selected: seat, back",
            "clip: Wave at 0.5 s",
            "view: from 0,1.235,3 to 0,0.4,0 at 35°",
            "point: 0.1,0.2,0.3",
            f"agents: {AGENTS}",
            "```",
        ]
        read = context_in(text)
        assert read and read["selection"] == ["seat", "back"] and read["point"] == [0.1, 0.2, 0.3]
        assert text.splitlines()[-1].startswith("[[uploads/geumul-view-") and text.endswith(
            ".png]]"
        )

        # in a thread: the task's thread, by its id
        body = {"room": "geumul", "thread": "t_chair", "text": "here", "context": {"token": TOKEN}}
        r = await s.post(post, data=json.dumps(body), headers=js)
        assert (await r.json())["url"] == "http://localhost:3000/rooms/geumul/board/t_chair#m-sent"
        last = sent(calls())[-1]
        # the thread id after `--`: an id starting with "-" is never read as a flag
        assert last[1:3] == ["board", "send"] and last[-2:] == ["--", "t_chair"]

        before = len(sent(calls()))
        for wrong, status in (
            ({"room": "nope", "text": "x", "context": {"token": TOKEN}}, 404),
            ({"room": "geumul", "thread": "t_nope", "text": "x", "context": {"token": TOKEN}}, 404),
            # a context is what was on screen, and names it: one without its token isn't one
            ({"room": "geumul", "text": "x", "context": {"selection": ["seat"]}}, 400),
            ({"room": "geumul", "text": "x", "context": "geumul:7k2p9qxm"}, 400),
            ({"room": "geumul", "text": "  ", "context": {"token": TOKEN}}, 400),
            (
                {
                    "room": "geumul",
                    "text": "x",
                    "context": {"token": TOKEN},
                    "snapshot": "data:image/png;base64,AAAA",
                },
                400,
            ),
            (
                {
                    "room": "geumul",
                    "text": "x",
                    "context": {"token": TOKEN},
                    "snapshot": "https://evil.example/x.png",
                },
                400,
            ),
        ):
            r = await s.post(post, data=json.dumps(wrong), headers=js)
            assert r.status == status, wrong
        assert len(sent(calls())) == before

        # nothing open on the page (Home, the Library, a channel by itself): the text alone
        r = await s.post(post, data=json.dumps({"room": "geumul", "text": "lunch?"}), headers=js)
        assert r.status == 200
        last = sent(calls())[-1]
        assert last[last.index("--body") + 1] == "lunch?"

    run(t)


def test_no_mycelium_here_is_a_503(
    calls: Callable[[], list[list[str]]], monkeypatch: pytest.MonkeyPatch
) -> None:
    async def t(server: AppServer, s: aiohttp.ClientSession, page: dict[str, str]) -> None:
        r = await s.get(f"{server.url}api/mycelium/rooms", headers=page)
        assert r.status == 503
        assert "Cannot reach the Mycelium hub" in (await r.json())["error"]

    monkeypatch.setenv("FAKE_MYCELIUM_FAIL", "1")
    run(t)
    monkeypatch.delenv("FAKE_MYCELIUM_FAIL")

    # turned off, the CLI isn't even asked
    cfg = Path(os.environ["GEUMUL_HOME"]) / "config.toml"
    cfg.write_text(cfg.read_text() + "enabled = false\n")
    before = len(calls())

    async def off(server: AppServer, s: aiohttp.ClientSession, page: dict[str, str]) -> None:
        r = await s.get(f"{server.url}api/mycelium/rooms", headers=page)
        assert r.status == 503
        assert "turned off" in (await r.json())["error"]

    run(off)
    assert len(calls()) == before

    # and a CLI that isn't there
    cfg.write_text('[mycelium]\ncli = "/no/such/mycelium"\n')
    run(t_missing)


async def t_missing(server: AppServer, s: aiohttp.ClientSession, page: dict[str, str]) -> None:
    r = await s.get(f"{server.url}api/mycelium/rooms", headers=page)
    assert r.status == 503
    assert "no Mycelium here" in (await r.json())["error"]


def test_threads_for_a_reference_with_its_project_find_the_older_form_too(
    calls: Callable[[], list[list[str]]],
) -> None:
    async def t(server: AppServer, s: aiohttp.ClientSession, page: dict[str, str]) -> None:
        r = await s.get(
            f"{server.url}api/mycelium/threads?ref=geumul:shelf/7k2p9qxm@v3", headers=page
        )
        got = await r.json()
        # each form finds its own messages (the stand-in gives each form two in t_chair, one in the channel)
        assert [(x["room"], x["thread_id"], x["mentions"]) for x in got][:2] == [
            ("geumul", "t_chair", 4),
            ("geumul", None, 2),
        ]
        refs = [c[5:7] for c in calls() if c[1:3] == ["room", "search"] and "geumul" in c]
        assert ["--ref", "geumul:shelf/7k2p9qxm"] in refs and ["--ref", TOKEN] in refs

    run(t)


def test_a_post_about_a_scene_names_its_version(
    calls: Callable[[], list[list[str]]], home: Path
) -> None:
    from geumul.home import register_project
    from geumul.scene.edit import Edit
    from geumul.scene.files import resolve_scene, write_scene

    shelf = home / "shelf"
    (shelf / ".git").mkdir(parents=True)
    (shelf / "scenes").mkdir()
    (shelf / "scenes" / "desk.scene.json").write_text('{ "geumul": 1, "objects": {} }\n')
    assert register_project(shelf)
    ref = resolve_scene(shelf, "desk", shelf)
    assert ref
    for n in (1, 2):
        write_scene(shelf, ref, [Edit(["meta", "n"], n)], "agent")

    async def t(server: AppServer, s: aiohttp.ClientSession, page: dict[str, str]) -> None:
        for token, pinned in (
            # the version on screen, as a model's ref names its hash; the page's address stays the scene's
            ("geumul:shelf/scene/desk", "geumul:shelf/scene/desk@v3"),  # v1: the file
            # an older version open in the studio: the page names it, and it stays as named
            ("geumul:shelf/scene/desk@v2", "geumul:shelf/scene/desk@v2"),
            # not on this machine's list, or the older form: no version to give
            ("geumul:elsewhere/scene/desk", "geumul:elsewhere/scene/desk"),
            ("geumul:scene/desk", "geumul:scene/desk"),
        ):
            body = {"room": "geumul", "text": "here", "context": {"token": token}}
            r = await s.post(f"{server.url}api/mycelium/post", json=body, headers=page)
            assert r.status == 200
            text = sent(calls())[-1][-1]
            # the scene's name labels it
            assert text.splitlines()[3:5] == [f"ref: {pinned}", "label: desk"]
            assert text.splitlines()[5].endswith(f"/a/{token.removeprefix('geumul:')}")
            assert not any(line.startswith("change:") for line in text.splitlines())

    run(t)


def test_a_rooms_threads_the_channel_then_every_task_newest_first(
    calls: Callable[[], list[list[str]]],
) -> None:
    async def t(server: AppServer, s: aiohttp.ClientSession, page: dict[str, str]) -> None:
        base = f"{server.url}api/mycelium/rooms/geumul/threads"
        got = await (await s.get(base, headers=page)).json()
        rows = got["threads"]
        assert [r["thread_id"] for r in rows] == [None, "t_chair", "t_lamp", "t_floor"]
        assert got["next"] is None
        channel, chair, lamp, floor = rows
        assert channel == {
            "room": "geumul",
            "thread_id": None,
            "kind": "channel",
            "title": "geumul",
            "latest": {"from": "julia", "text": "morning all", "at": "2026-12-06T06:10:00Z"},
            "last_activity": "2026-12-06T06:10:00Z",
            "url": "http://localhost:3000/rooms/geumul",
        }
        assert chair == {
            "room": "geumul",
            "thread_id": "t_chair",
            "kind": "task",
            "title": "Chair: a thinner back rail",
            "status": "working",
            "owner": "coder",
            "latest": {
                "from": "lead",
                "text": "v3 is up: one wide rail",
                "at": "2026-12-06T06:00:00Z",
            },
            "last_activity": "2026-12-06T06:00:00Z",
            "url": "http://localhost:3000/rooms/geumul/board/t_chair",
        }
        assert (lamp["status"], floor["status"]) == ("done", "blocked")
        # a thread nothing was said in lately: its row's own change time
        assert "latest" not in floor and floor["last_activity"] == "2026-12-04T09:00:00+00:00"

        # done or not, with no channel
        done = await (await s.get(f"{base}?status=done", headers=page)).json()
        assert [r["thread_id"] for r in done["threads"]] == ["t_lamp"]
        open_ = await (await s.get(f"{base}?status=open", headers=page)).json()
        assert [r["thread_id"] for r in open_["threads"]] == ["t_chair", "t_floor"]

        # what was said, or the title
        said = await (await s.get(f"{base}?q=thin", headers=page)).json()
        assert [r["thread_id"] for r in said["threads"]] == ["t_chair"]
        titled = await (await s.get(f"{base}?q=showroom", headers=page)).json()
        assert [r["thread_id"] for r in titled["threads"]] == ["t_floor"]
        swatches = await (await s.get(f"{base}?q=swatches", headers=page)).json()
        assert [r["thread_id"] for r in swatches["threads"]] == [None]

        # a page at a time: the channel heads only the first
        first = await (await s.get(f"{base}?limit=2", headers=page)).json()
        assert [r["thread_id"] for r in first["threads"]] == [None, "t_chair"]
        assert first["next"] == "2026-12-06T06:00:00Z"
        rest = await (await s.get(f"{base}?limit=2&before={first['next']}", headers=page)).json()
        assert [r["thread_id"] for r in rest["threads"]] == ["t_lamp", "t_floor"]
        assert rest["next"] is None

        assert (await s.get(f"{base}?status=mine", headers=page)).status == 400
        assert (await s.get(f"{base}?limit=0", headers=page)).status == 400
        nowhere = await s.get(f"{server.url}api/mycelium/rooms/nowhere/threads", headers=page)
        assert nowhere.status == 404

    run(t)


def test_reading_a_thread_a_page_at_a_time_oldest_first(
    calls: Callable[[], list[list[str]]],
) -> None:
    async def t(server: AppServer, s: aiohttp.ClientSession, page: dict[str, str]) -> None:
        base = f"{server.url}api/mycelium/rooms/geumul/threads"
        got = await (await s.get(f"{base}/t_chair/messages", headers=page)).json()
        assert got == {
            "messages": [
                {
                    "id": "k1",
                    "from": "coder",
                    "kind": "agent",
                    "at": "2026-12-06T05:10:00Z",
                    "text": "on it",
                },
                {
                    "id": "k2",
                    "from": "julia",
                    "kind": "person",
                    "at": "2026-12-06T05:30:00Z",
                    "text": "\n\ncan we thin the back?",
                },
                {
                    "id": "k3",
                    "from": "lead",
                    "kind": "agent",
                    "at": "2026-12-06T06:00:00Z",
                    "text": "v3 is up: one wide rail",
                },
            ],
            "next": None,
        }
        newest = await (await s.get(f"{base}/t_chair/messages?limit=2", headers=page)).json()
        assert [m["id"] for m in newest["messages"]] == ["k2", "k3"]
        assert newest["next"] == "2026-12-06T05:30:00Z"
        older = await (
            await s.get(f"{base}/t_chair/messages?limit=2&before={newest['next']}", headers=page)
        ).json()
        assert [m["id"] for m in older["messages"]] == ["k1"]
        assert older["next"] is None

        channel = await (await s.get(f"{base}/channel/messages?limit=2", headers=page)).json()
        assert [m["id"] for m in channel["messages"]] == ["c2", "c3"]
        assert channel["next"] == "2026-12-06T05:20:00Z"
        before = await (
            await s.get(f"{base}/channel/messages?before={channel['next']}", headers=page)
        ).json()
        assert [m["id"] for m in before["messages"]] == ["c1"]
        assert before["next"] is None

        assert (await s.get(f"{base}/t_gone/messages", headers=page)).status == 404

    run(t)


def test_a_new_task_as_the_person_with_what_was_on_screen(
    calls: Callable[[], list[list[str]]],
) -> None:
    async def t(server: AppServer, s: aiohttp.ClientSession, page: dict[str, str]) -> None:
        url = f"{server.url}api/mycelium/tasks"
        js = {"Content-Type": "application/json", **page}
        snapshot = "data:image/png;base64," + base64.b64encode(PNG).decode()
        body = {
            "room": "geumul",
            "title": "Thinner back rail",
            "text": "the back reads heavy",
            "for": "@design",
            "context": {"token": f"{TOKEN}@v3", "selection": ["back"]},
            "snapshot": snapshot,
        }
        r = await s.post(url, data=json.dumps(body), headers=js)
        assert r.status == 200
        got = await r.json()
        assert got == {
            "room": "geumul",
            "thread_id": "t_new",
            "kind": "task",
            "title": "Thinner back rail",
            "status": "working",
            "owner": "design",
            "last_activity": "2026-12-06T07:00:00+00:00",
            "url": "http://localhost:3000/rooms/geumul/board/t_new",
        }
        (made,) = [c for c in calls() if c[1:3] == ["board", "new"]]
        assert made[-2:] == ["--", "Thinner back rail"]
        assert made[made.index("--assign") + 1] == "@design"
        text = made[made.index("--body") + 1]
        assert text.startswith(
            "the back reads heavy\n\n```mycelium-context\nref: geumul:7k2p9qxm@v3\n"
        )
        assert f"agents: {AGENTS}\n```" in text
        assert "[[uploads/geumul-view-" in text
        # as whoever the CLI is: never --as
        assert "--as" not in made and "--handle" not in made

        # only the app's own page makes one
        cli = await s.post(url, data=json.dumps(body), headers={"Content-Type": "application/json"})
        assert cli.status == 403
        for bad in (
            {**body, "title": " "},
            {**body, "for": "not a handle"},
            {**body, "context": {}},
        ):
            assert (await s.post(url, data=json.dumps(bad), headers=js)).status == 400
        # nothing open on the page: the task's text alone, with no context block
        bare = {"room": "geumul", "title": "Tidy the shelf", "text": "the props folder"}
        assert (await s.post(url, data=json.dumps(bare), headers=js)).status == 200
        made = [c for c in calls() if c[1:3] == ["board", "new"]][-1]
        assert made[made.index("--body") + 1] == "the props folder"
        elsewhere = await s.post(url, data=json.dumps({**body, "room": "nowhere"}), headers=js)
        assert elsewhere.status == 404

    run(t)


def test_a_kept_list_is_served_at_once_while_a_fresh_one_is_asked_for(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from geumul.server import mycelium

    asked: list[int] = []

    async def fetch(room: str) -> int:
        asked.append(len(asked) + 1)
        return len(asked)

    async def go() -> None:
        relay = mycelium.Relay()
        cache: dict[str, tuple[float, object]] = {}
        assert await relay._kept(cache, "geumul", fetch) == 1  # nothing kept: waits for it
        assert await relay._kept(cache, "geumul", fetch) == 1  # fresh: no ask
        monkeypatch.setattr(mycelium, "LIST_S", 0.0)
        assert await relay._kept(cache, "geumul", fetch) == 1  # stale: served, and asked again
        await asyncio.sleep(0)
        await asyncio.sleep(0)
        assert asked == [1, 2]
        assert await relay._kept(cache, "geumul", fetch) == 2  # and asked again
        await asyncio.sleep(0)
        await asyncio.sleep(0)
        assert asked == [1, 2, 3]
        monkeypatch.setattr(mycelium, "STALE_S", 0.0)
        assert await relay._kept(cache, "geumul", fetch) == 4  # too old to serve: waits
        await asyncio.sleep(0)
        assert asked == [1, 2, 3, 4]

    asyncio.run(go())


def test_a_title_or_thread_starting_with_a_dash_is_never_a_flag(
    calls: Callable[[], list[list[str]]],
) -> None:
    async def t(server: AppServer, s: aiohttp.ClientSession, page: dict[str, str]) -> None:
        base = f"{server.url}api/mycelium/rooms/geumul/threads"
        assert (await s.get(f"{base}/--help/messages", headers=page)).status == 404
        assert (await s.get(f"{base}?q=--help", headers=page)).status == 200
        js = {"Content-Type": "application/json", **page}
        body = {"room": "geumul", "title": "--help", "text": "", "context": {"token": TOKEN}}
        r = await s.post(f"{server.url}api/mycelium/tasks", data=json.dumps(body), headers=js)
        assert (await r.json())["title"] == "--help"
        # each reached the CLI after `--`, where it can only be what it is
        for verb, value in (("messages", "--help"), ("search", "--help"), ("new", "--help")):
            (c,) = [c for c in calls() if c[2:3] == [verb] and value in c]
            assert c[c.index("--") + 1] == value

    run(t)


def test_worked_on_in_the_threads_its_versions_and_a_scenes_changes_were_made_in(
    calls: Callable[[], list[list[str]]], project: Path
) -> None:
    from geumul.assets.store import AssetStore
    from geumul.home import add_folder
    from test_server import SCENE

    add_folder(str(project))
    store = AssetStore(project)
    chair = project / "chair.glb"

    def version(data: bytes, thread: dict[str, str] | None) -> dict[str, object]:
        chair.write_bytes(data)
        return store.add([str(chair)], by="coder", thread=thread)[0]

    v1 = version(b"glTF 1", {"room": "geumul", "task": "work/chair-back-rail"})
    version(b"glTF 2", None)  # nobody said
    v3 = version(b"glTF 3", {"room": "geumul"})  # the channel
    version(b"glTF 4", {"room": "nowhere", "task": "work/x"})  # a room Mycelium hasn't
    version(b"glTF 5", {"room": "geumul", "task": "work/gone"})  # a task it no longer has
    v6 = version(b"glTF 6", {"room": "geumul", "task": "work/chair-back-rail"})
    v7 = version(b"glTF 7", {"room": "geumul", "task": "work/lamp-shade"})
    rows = store.log.versions(str(v1["id"]))
    hashes = [r["hash"] for r in rows]

    (project / "scenes").mkdir()
    (project / "scenes" / "demo.scene.json").write_text(SCENE)
    studio = project / ".geumul" / "studio"
    studio.mkdir(parents=True)
    changes = [
        {"at": "2026-12-06T08:00:00Z", "thread": {"room": "geumul", "task": "work/floor-plan"}},
        {"at": "2026-12-06T08:05:00Z"},  # a person, in the studio
        {"at": "2026-12-06T08:10:00Z", "thread": {"room": "geumul", "task": "work/floor-plan"}},
    ]
    (studio / "demo.log.jsonl").write_text(
        "".join(
            json.dumps({"who": "coder", "path": "camera.fov", "from": 1, "to": 2, **c}) + "\n"
            for c in changes
        )
    )

    async def t(server: AppServer, s: aiohttp.ClientSession, page: dict[str, str]) -> None:
        base = f"{server.url}api/projects/proj"
        r = await s.get(f"{base}/assets/{v1['id']}/worked-on", headers=page)
        assert r.status == 200
        got = await r.json()
        assert [(w["kind"], w["thread_id"]) for w in got] == [
            ("task", "t_lamp"),
            ("task", "t_chair"),
            ("channel", None),
        ]
        lamp, rail, channel = got
        assert rail == {
            "room": "geumul",
            "thread_id": "t_chair",
            "kind": "task",
            "title": "Chair: a thinner back rail",
            "status": "working",
            "versions": [hashes[5], hashes[0]],  # newest first
            "last_at": rows[5]["at"],
        }
        assert (lamp["status"], lamp["versions"]) == ("done", [hashes[6]])
        assert channel == {
            "room": "geumul",
            "thread_id": None,
            "kind": "channel",
            "title": "geumul",
            "versions": [hashes[2]],
            "last_at": rows[2]["at"],
        }
        assert (v3["hash"], v6["hash"], v7["hash"]) == (hashes[2], hashes[5], hashes[6])

        # a scene's: its change numbers
        r = await s.get(f"{base}/scenes/demo/worked-on", headers=page)
        assert await r.json() == [
            {
                "room": "geumul",
                "thread_id": "t_floor",
                "kind": "task",
                "title": "Floor plan for the showroom",
                "status": "blocked",
                "versions": ["3", "1"],
                "last_at": "2026-12-06T08:10:00Z",
            }
        ]

        for missing in ("assets/a_00000000", "scenes/no-such", "../nowhere"):
            assert (await s.get(f"{base}/{missing}/worked-on", headers=page)).status == 404
        assert (
            await s.get(f"{server.url}api/projects/nope/assets/x/worked-on", headers=page)
        ).status == 404
        # another site may not
        evil = {"Origin": "https://evil.example"}
        r = await s.get(f"{base}/assets/{v1['id']}/worked-on", headers=evil)
        assert r.status == 403

    run(t)


def test_who_posts_is_asked_once(calls: Callable[[], list[list[str]]]) -> None:
    async def t(server: AppServer, s: aiohttp.ClientSession, page: dict[str, str]) -> None:
        for _ in range(2):
            r = await s.get(f"{server.url}api/mycelium/me", headers=page)
            assert (r.status, await r.json()) == (200, {"handle": "julia"})
        assert [c for c in calls() if "whoami" in c] == [["--json", "whoami"]]
        # another site: refused, as every Mycelium route is
        r = await s.get(f"{server.url}api/mycelium/me", headers={"Origin": "https://evil.example"})
        assert r.status == 403

    run(t)


# Who is working: the page asks over its live socket, and the relay runs one
# `mycelium room watch --activity` per room (server/room_activity.py).

TURN = {
    "type": "agent_activity",
    "handle": "lead",
    "state": "responding",
    "episode": "urn:mycelium:episode:geumul:t_chair",
    "ttl_s": 90,
    "task": {"key": "work/chair-back-rail", "title": "Chair: a thinner back rail"},
}
SAID_BY_LEAD = {
    "message_type": "direct",
    "sender_handle": "lead",
    "content": "rail's thinner",
    "episode": "urn:mycelium:episode:geumul:t_chair",
}


async def _next_of(ws: aiohttp.ClientWebSocketResponse, kinds: tuple[str, ...]) -> dict:
    while True:
        m = await asyncio.wait_for(ws.receive_json(), 10)
        if m.get("type") in kinds:
            return m


def _watching(tmp_path: Path, monkeypatch: pytest.MonkeyPatch, frames: list[dict]) -> None:
    f = tmp_path / "frames.jsonl"
    f.write_text("".join(json.dumps(x) + "\n" for x in frames))
    monkeypatch.setenv("FAKE_MYCELIUM_WATCH", str(f))


def test_a_page_hears_who_is_working_in_its_room(
    calls: Callable[[], list[list[str]]], tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    _watching(tmp_path, monkeypatch, [TURN, SAID_BY_LEAD])

    async def t(server: AppServer, s: aiohttp.ClientSession, page: dict[str, str]) -> None:
        async with s.ws_connect(f"{server.url}api/live", origin=page["Origin"]) as ws:
            await ws.send_json({"type": "watch-room", "room": "geumul"})
            kinds = ("room-activity", "room-said")
            assert await _next_of(ws, kinds) == {
                "type": "room-activity",
                "room": "geumul",
                "handle": "lead",
                "state": "responding",
                "thread": "t_chair",
                "ttl_s": 90.0,
                "task": {"key": "work/chair-back-rail", "title": "Chair: a thinner back rail"},
            }
            # lead's reply is the turn ending, whatever the frames say
            assert await _next_of(ws, kinds) == {
                "type": "room-said",
                "room": "geumul",
                "handle": "lead",
                "thread": "t_chair",
            }

    run(t)
    watches = [c for c in calls() if c[1:3] == ["room", "watch"] and "--help" not in c]
    assert watches == [["--json", "room", "watch", "--room", "geumul", "--activity", "--all"]]


def test_a_page_that_comes_mid_turn_hears_it_first(
    calls: Callable[[], list[list[str]]], tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    _watching(tmp_path, monkeypatch, [TURN])

    async def t(server: AppServer, s: aiohttp.ClientSession, page: dict[str, str]) -> None:
        async with s.ws_connect(f"{server.url}api/live", origin=page["Origin"]) as one:
            await one.send_json({"type": "watch-room", "room": "geumul"})
            await _next_of(one, ("room-activity",))
            async with s.ws_connect(f"{server.url}api/live", origin=page["Origin"]) as two:
                await two.send_json({"type": "watch-room", "room": "geumul"})
                m = await _next_of(two, ("room-activity",))
                assert (m["handle"], m["state"]) == ("lead", "responding")

    run(t)
    # the two pages share one watch
    assert len([c for c in calls() if c[1:3] == ["room", "watch"] and "--help" not in c]) == 1


def test_no_watch_for_a_cli_before_activity_or_a_room_not_the_persons(
    calls: Callable[[], list[list[str]]], tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    _watching(tmp_path, monkeypatch, [TURN])

    async def t(server: AppServer, s: aiohttp.ClientSession, page: dict[str, str]) -> None:
        async with s.ws_connect(f"{server.url}api/live", origin=page["Origin"]) as ws:
            await ws.send_json({"type": "watch-room", "room": "not-mine"})
            await ws.send_json({"type": "watch-room", "room": "geumul"})
            with pytest.raises(TimeoutError):
                await _next_of(ws, ("room-activity",))

    monkeypatch.setenv("FAKE_MYCELIUM_OLD", "1")
    run(t)
    asked = [c for c in calls() if "watch" in c]
    # asked whether it has --activity, and nothing more
    assert asked == [["room", "watch", "--help"]]


def test_interrupting_a_member_with_the_persons_message(
    calls: Callable[[], list[list[str]]],
) -> None:
    async def t(server: AppServer, s: aiohttp.ClientSession, page: dict[str, str]) -> None:
        url = f"{server.url}api/mycelium/interrupt"
        body = {"room": "geumul", "message_id": "m_mine", "handle": "@lead"}
        async with s.post(url, json=body) as r:
            assert r.status == 403  # the app's own page only
        async with s.post(url, json=body, headers=page) as r:
            assert r.status == 200
            assert await r.json() == {"room": "geumul", "message_id": "m_mine", "handle": "lead"}
        async with s.post(url, json={**body, "message_id": "m_theirs"}, headers=page) as r:
            assert r.status == 409
            assert "isn't yours" in (await r.json())["error"]
        async with s.post(url, json={**body, "handle": "--all"}, headers=page) as r:
            assert r.status == 400

    run(t)
    assert [c for c in calls() if c[1:3] == ["room", "interrupt"]][0] == [
        "--json",
        "room",
        "interrupt",
        "m_mine",
        "@lead",
        "--room",
        "geumul",
    ]


def test_one_rooms_members_and_who_is_working(calls: Callable[[], list[list[str]]]) -> None:
    async def t(server: AppServer, s: aiohttp.ClientSession, page: dict[str, str]) -> None:
        url = f"{server.url}api/mycelium/rooms/geumul/members"
        async with s.get(url, headers=page) as r:
            assert r.status == 200
            assert await r.json() == [
                {"handle": "julia", "kind": "person", "working": False},
                {"handle": "lead", "kind": "agent", "working": True},
                {"handle": "coder", "kind": "agent", "working": False},
            ]
        async with s.get(f"{server.url}api/mycelium/rooms/not-mine/members", headers=page) as r:
            assert r.status == 404

    run(t)
    # that room's, and no other's
    assert [c for c in calls() if c[1:3] == ["room", "members"]] == [
        ["--json", "room", "members", "--room", "geumul"]
    ]
