# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""The wake helpers: `geumul ref <link>` says what a message's link names, and
`geumul render "<line>"` draws the view the message's line names."""

from __future__ import annotations

import json
import os
import shutil
import time
from pathlib import Path

import pytest

from conftest import Run
from geumul.commands.assets import size_text
from geumul.commands.render import _line_options, _linked_target
from geumul.context_line import read_context_line
from geumul.exceptions import GeumulError, UsageError
from geumul.linked import ago, render_target, scene_at

MODELS = Path(__file__).parents[2] / "parity" / "project" / "models"


@pytest.fixture
def chair(project: Path, geumul: Run) -> dict[str, str]:
    """models/chair.glb at v1 (the robot arm's bytes, with a note) and v2 (the chair's), tagged and with meta."""
    # On this machine's list, so a link to it is found from any folder.
    assert geumul("project", "add")[0] == 0
    # the person at the machine, by name: their versions say it
    assert geumul("config", "set", "user.name", "ana")[0] == 0
    (project / "models").mkdir()
    shutil.copy(MODELS / "robot-arm.glb", project / "models/chair.glb")
    assert geumul("add", "models/chair.glb", "--note", "first cut")[0] == 0
    shutil.copy(MODELS / "chair.glb", project / "models/chair.glb")
    assert geumul("add", "models/chair.glb", "--tag", "sample")[0] == 0
    assert geumul("meta", "models/chair.glb", "license=CC0")[0] == 0
    _, v1, _ = geumul("ref", "models/chair.glb", "--version", "1")
    _, v2, _ = geumul("ref", "models/chair.glb", "--version")
    return {"v1": json.loads(v1)["token"], "v2": json.loads(v2)["token"]}


def test_ref_reads_a_link_to_an_older_version(chair: dict[str, str], geumul: Run) -> None:
    code, out, err = geumul("ref", chair["v1"])
    assert code == 0, err
    got = json.loads(out)
    assert got["token"] == chair["v1"]
    assert (got["kind"], got["path"], got["project"]) == ("model", "models/chair.glb", "proj")
    assert got["id"].startswith("a_")
    v, newest = got["version"], got["newest"]
    assert (v["v"], v["of"], v["by"], v["note"]) == (1, 2, "ana", "first cut")
    assert ago(v["at"], time.time() * 1000) == "just now"
    assert (newest["v"], newest["by"]) == (2, "ana")
    assert ago(newest["at"], time.time() * 1000) == "just now"
    assert chair["v2"] == f"{got['token'].split('@')[0]}@{newest['hash'][:8]}"
    assert size_text(v["size"]) == "93 KB" and got["stats"]["triangles"] == 900
    assert [c["name"] for c in got["stats"]["clips"]] == ["Idle", "Wave", "Pick"]
    assert (got["tags"], got["meta"]) == (["sample"], {"license": "CC0"})


def test_ref_json_names_the_version_and_the_newest(chair: dict[str, str], geumul: Run) -> None:
    code, out, _ = geumul("ref", chair["v1"], "--json")
    got = json.loads(out)
    assert code == 0
    # what ref --json gave a link before, first
    assert list(got)[:4] == ["token", "id", "path", "v"]
    assert (got["token"], got["v"], got["kind"], got["project"]) == (
        chair["v1"],
        1,
        "model",
        "proj",
    )
    assert (got["version"]["of"], got["version"]["note"], got["newest"]["v"]) == (2, "first cut", 2)
    assert got["stats"]["triangles"] == 900 and got["tags"] == ["sample"]
    _, out, _ = geumul("ref", chair["v2"], "--json")
    assert "newest" not in json.loads(out)


def test_ref_reads_the_whole_line_from_anywhere(
    chair: dict[str, str], geumul: Run, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    line = f"↳ {chair['v1']} · clip Wave at 0.5 s · view from 1.2,0.9,2 to 0,0.4,0 at 45°"
    elsewhere = tmp_path / "elsewhere"
    elsewhere.mkdir()
    monkeypatch.chdir(elsewhere)
    code, out, err = geumul("ref", line)
    assert code == 0, err
    assert json.loads(out)["token"] == chair["v1"]
    code, out, _ = geumul("ref", line, "--json")
    assert json.loads(out)["line"] == {
        "clip": {"name": "Wave", "time": 0.5},
        "camera": {"position": [1.2, 0.9, 2], "target": [0, 0.4, 0], "fov": 45},
    }
    # a project this machine doesn't have
    code, _, err = geumul("ref", chair["v1"].replace("proj/", "nope/"))
    assert code != 0 and 'no project "nope" on this machine' in err
    # nor one only made links in, never added
    assert geumul("project", "rm", "proj")[0] == 0
    code, _, err = geumul("ref", line)
    assert code != 0 and 'no project "proj" on this machine' in err


def test_ref_reads_a_whole_message_with_its_context_block(
    chair: dict[str, str], geumul: Run
) -> None:
    from geumul.context_line import context_block

    block = context_block(
        {"token": chair["v1"], "clip": {"name": "Wave", "time": 0.5}},
        label="chair.glb",
        url="http://127.0.0.1:5180/a/x",
    )
    message = f"can the back rail go thinner?\n\n{block}\n[[uploads/geumul-view-1.png]]"
    code, out, err = geumul("ref", message)
    assert code == 0, err
    got = json.loads(out)
    assert got["token"] == chair["v1"] and got["line"] == {"clip": {"name": "Wave", "time": 0.5}}


def test_ref_reads_a_message_by_its_id(
    chair: dict[str, str], geumul: Run, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """In the agent's room (MYCELIUM_ROOM_ID), through a stand-in mycelium."""
    from geumul.context_line import context_block
    from geumul.server.mycelium import place_label

    block = context_block({"token": chair["v1"], "selection": ["seat"]}, label="chair.glb")
    said = {
        "28853885": f"the seat's too deep\n\n{block}",
        "930ecf2c": "no context here",
    }
    stand_in = tmp_path / "mycelium"
    stand_in.write_text(
        "#!/usr/bin/env python3\nimport json, sys\n"
        f"said = {said!r}\n"
        "a = sys.argv[1:]\n"
        "assert a[:3] == ['--json', 'room', 'messages'] and a[3] == 'geumul', a\n"
        "m = said.get(a[a.index('--id') + 1])\n"
        "print(json.dumps({'messages': [{'content': m}] if m else []}))\n"
    )
    stand_in.chmod(0o755)
    monkeypatch.setenv("PATH", f"{tmp_path}{os.pathsep}{os.environ['PATH']}")
    monkeypatch.setenv("MYCELIUM_ROOM_ID", "geumul")
    code, out, err = geumul("ref", "28853885", "--json")
    assert code == 0, err
    assert json.loads(out)["line"] == {"selection": ["seat"]}
    code, _, err = geumul("ref", "930ecf2c")
    assert code == 2 and "message 930ecf2c doesn't say where in geumul it was sent from" in err
    # an id the room doesn't have is read as anything else ref takes
    code, _, err = geumul("ref", "0badc0de")
    assert code != 0 and "doesn't say where" not in err
    # the chip's label for a model: its file's name
    assert place_label(chair["v1"]) == "chair.glb"


def test_ref_still_makes_links(chair: dict[str, str], geumul: Run) -> None:
    code, out, _ = geumul("ref", chair["v1"], "--version")
    assert (code, json.loads(out)["token"]) == (0, chair["v2"])


def test_ref_reads_a_scene_link(project: Path, geumul: Run) -> None:
    assert geumul("new", "kitchen")[0] == 0
    assert geumul("set", "kitchen", "lights.key.intensity=4")[0] == 0
    assert geumul("set", "kitchen", "lights.key.intensity=5")[0] == 0
    code, out, err = geumul("ref", "↳ geumul:proj/scene/kitchen · change 1 · selected: key")
    assert code == 0, err
    got = json.loads(out)
    assert got["token"] == "geumul:proj/scene/kitchen"
    assert (got["kind"], got["path"], got["project"]) == (
        "scene",
        "scenes/kitchen.scene.usda",
        "proj",
    )
    assert (got["changes"], got["last"]["who"]) == (2, "agent")
    assert ago(got["last"]["at"], time.time() * 1000) == "just now"
    # the message saw change 1; 1 change came after
    assert got["seen"] == 1
    assert got["line"]["selection"] == ["key"]
    # a shot, and the playhead in it
    code, out, err = geumul("ref", "↳ geumul:proj/scene/kitchen · shot push-in at 2.5 s")
    assert code == 0, err
    assert json.loads(out)["line"]["shot"] == {"name": "push-in", "time": 2.5}
    code, _, err = geumul("ref", "geumul:proj/scene/hall")
    assert code != 0 and 'no scene "hall"' in err


def test_ref_reads_a_scene_link_that_names_a_version(project: Path, geumul: Run) -> None:
    assert geumul("new", "kitchen")[0] == 0  # v1
    assert geumul("set", "kitchen", "lights.key.intensity=4")[0] == 0  # v2
    assert geumul("set", "kitchen", "lights.key.intensity=5")[0] == 0  # v3
    code, out, err = geumul("ref", "geumul:proj/scene/kitchen@v2")
    assert code == 0, err
    # the message saw v2; 1 version came after
    assert (json.loads(out)["version"], json.loads(out)["latest"]) == (2, 3)
    code, out, _ = geumul("ref", "geumul:proj/scene/kitchen@v3", "--json")
    assert (json.loads(out)["version"], json.loads(out)["latest"]) == (3, 3)
    code, _, err = geumul("ref", "geumul:proj/scene/kitchen@v9")
    assert code != 0 and "kitchen has no v9; it has 3 versions" in err


def test_a_link_to_a_json_scene_still_opens_once_a_change_made_it_usd(
    project: Path, geumul: Run
) -> None:
    # a scene from 0.1.3: JSON, two changes already logged, and a message that saw change 1
    (project / "scenes").mkdir()
    (project / "scenes/kitchen.scene.json").write_text(
        json.dumps({"geumul": 1, "lights": {"key": {"type": "point", "intensity": 2}}})
    )
    log = project / ".geumul/studio/kitchen.log.jsonl"
    log.parent.mkdir(parents=True)
    log.write_text(
        "".join(
            json.dumps(
                {"path": "lights.key.intensity", "from": a, "to": b, "who": "agent", "at": t}
            )
            + "\n"
            for a, b, t in ((1, 3, "2026-12-01T10:00:00.000Z"), (3, 2, "2026-12-01T11:00:00.000Z"))
        )
    )
    line = "↳ geumul:proj/scene/kitchen · change 1 · selected: key"
    code, err = geumul("set", "kitchen", "lights.key.intensity=5")[::2]
    assert code == 0, err
    assert (
        "kitchen is now scenes/kitchen.scene.usda; its JSON moved to .geumul/studio/kitchen.scene.json"
        in err
    )
    code, out, err = geumul("ref", line)
    assert code == 0, err
    got = json.loads(out)
    assert (got["path"], got["project"]) == ("scenes/kitchen.scene.usda", "proj")
    # the message saw change 1; 2 changes came after
    assert (got["seen"], got["changes"]) == (1, 3)
    # and what change 1 left the scene as: the change log goes by the scene's name
    code, out, err = geumul("changes", "kitchen")
    assert code == 0, err
    assert len([c for c in json.loads(out)["changes"] if c["path"] == "lights.key.intensity"]) == 3


def test_ago() -> None:
    from datetime import UTC, datetime, timedelta

    now = datetime(2026, 12, 7, 12, tzinfo=UTC)
    iso = [
        (now - timedelta(seconds=s)).isoformat().replace("+00:00", "Z")
        for s in (5, 300, 7200, 3 * 86400, 60 * 86400)
    ]
    assert [ago(t, now.timestamp() * 1000) for t in iso] == [
        "just now",
        "5m ago",
        "2h ago",
        "3d ago",
        "2026-10-08",
    ]


def test_render_draws_the_linked_version(chair: dict[str, str], project: Path) -> None:
    # the newest, which the working file holds: the file itself
    assert render_target(project, chair["v2"]) == ("models/chair.glb", [])
    # an older one: its bytes, under .geumul, by the version's hash
    rel, said = render_target(project, chair["v1"])
    assert rel.startswith(".geumul/renders/versions/") and rel.endswith("/chair.glb") and not said
    assert (project / rel).read_bytes() == (MODELS / "robot-arm.glb").read_bytes()
    with pytest.raises(GeumulError, match="has no version 00000000"):
        render_target(project, chair["v1"].split("@")[0] + "@00000000")


def test_a_scene_is_rebuilt_as_the_message_saw_it(project: Path, geumul: Run) -> None:
    from geumul.scene.files import load_scene, read_log, resolve_scene

    assert geumul("new", "kitchen")[0] == 0
    assert geumul("set", "kitchen", "lights.key.intensity=4")[0] == 0  # change 1
    assert geumul("set", "kitchen", "lights.fill.type=point")[0] == 0  # change 2: a light added
    assert geumul("set", "kitchen", "lights.key.intensity=9")[0] == 0  # change 3
    assert render_target(project, "geumul:proj/scene/kitchen") == ("kitchen", [])
    ref = resolve_scene(project, "kitchen", project)
    assert ref
    raw, log = load_scene(project, ref).raw, read_log(project, ref)
    at1 = scene_at(raw, log, 1)
    assert at1["lights"]["key"]["intensity"] == 4 and "fill" not in at1["lights"]
    assert scene_at(raw, log, 2)["lights"]["fill"] == {"type": "point"}
    assert scene_at(raw, log, 3) == raw
    first = scene_at(raw, log, 0)
    assert first["lights"]["key"]["intensity"] != 4 and "fill" not in first["lights"]
    # edited by hand after the log: it can't be rebuilt
    edited = {**raw, "lights": {**raw["lights"], "key": {**raw["lights"]["key"], "intensity": 2}}}
    assert scene_at(edited, log, 1) is None


def test_render_takes_the_lines_view_clip_and_change() -> None:
    line = read_context_line(
        "↳ geumul:shop/7k2p9qxm@3fa9c1d2 · change 4 · clip Wave at 0.5 s · view from 1,2,3 to 0,0.5,0 at 45°"
    )
    assert line
    assert _linked_target(line, {}, []) == "geumul:shop/7k2p9qxm@3fa9c1d2"
    assert _line_options(line) == {
        "look": {"position": [1, 2, 3], "target": [0, 0.5, 0], "fov": 45},
        "clip": {"name": "Wave", "time": 0.5},
        "seen": 4,
    }
    with pytest.raises(UsageError, match="so does --view"):
        _linked_target(line, {}, ["front"])
    # a scene's shot: the line's time is the shot's
    shot = read_context_line("↳ geumul:shop/scene/x · shot push-in at 2.5 s")
    assert shot
    assert _line_options(shot) == {"shot": "push-in", "at": 2.5}
    torn = read_context_line("↳ geumul:shop/scene/x · view from 1,?,3 to 0,0,0 at 45°")
    assert torn
    with pytest.raises(UsageError, match="isn't whole"):
        _line_options(torn)
