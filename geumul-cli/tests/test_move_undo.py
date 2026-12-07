# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""`geumul mv --undo`: a whole move runs backwards (files, assets, scenes, the
folders it made), as a move of its own, and is refused, with nothing moved, if
anything it did has changed since."""

from __future__ import annotations

import json
import shutil
from pathlib import Path

import pytest

from geumul.assets.moving import moves
from geumul.assets.store import AssetStore
from geumul.scene.files import find_scenes, read_log

REPO = Path(__file__).resolve().parents[2]


@pytest.fixture
def lineup(project: Path, geumul) -> Path:
    shutil.copytree(REPO / "parity/project/models", project / "models")
    (project / "scenes").mkdir()
    shutil.copy(REPO / "parity/project/scenes/lineup.scene.json", project / "scenes")
    assert geumul("add", "models")[0] == 0
    return project


def ids(project: Path) -> dict[str, str]:
    return {a.path: a.id for a in AssetStore(project).log.in_use()}


def test_a_folder_move_is_undone_whole(lineup: Path, geumul) -> None:
    before = ids(lineup)
    scene = (lineup / "scenes/lineup.scene.json").read_text()
    code, out, err = geumul("--json", "mv", "models", "kit/props/")
    assert code == 0, err
    mid = json.loads(out)["move"]
    code, out, err = geumul("--json", "mv", "--undo")
    assert code == 0, err
    got = json.loads(out)
    assert got["undoes"] == mid and got["move"] != mid
    assert ids(lineup) == before
    assert (lineup / "scenes/lineup.scene.json").read_text() == scene
    assert not (lineup / "kit").exists()  # the folders the move made, empty again, go too
    # each step is in the scene's log, with its move
    log = read_log(lineup, find_scenes(lineup)[0])
    assert [e["move"] for e in log[-4:]] == [mid, mid, got["move"], got["move"]]
    # and in the record of moves, the undo naming what it undid
    assert [(m["id"], m.get("undoes")) for m in moves(AssetStore(lineup))] == [
        (mid, None),
        (got["move"], mid),
    ]


def test_undo_takes_your_last_move_not_undone(lineup: Path, geumul) -> None:
    assert geumul("mv", "models/ball.glb", "props/")[0] == 0
    assert geumul("mv", "models/chair.glb", "props/")[0] == 0
    assert geumul("mv", "--undo")[0] == 0
    assert (lineup / "models/chair.glb").exists() and (lineup / "props/ball.glb").exists()
    assert geumul("mv", "--undo")[0] == 0
    assert (lineup / "models/ball.glb").exists() and not (lineup / "props").exists()
    code, _, err = geumul("mv", "--undo")
    assert code != 0 and "no move of yours to undo" in err


def test_undo_by_id_and_only_once(lineup: Path, geumul) -> None:
    code, out, _ = geumul("--json", "mv", "models/ball.glb", "props/")
    mid = json.loads(out)["move"]
    assert geumul("mv", "models/chair.glb", "props/")[0] == 0
    assert geumul("mv", "--undo", mid)[0] == 0
    assert (lineup / "models/ball.glb").exists() and (lineup / "props/chair.glb").exists()
    code, _, err = geumul("mv", "--undo", mid)
    assert code != 0 and "already undone" in err
    code, _, err = geumul("mv", "--undo", "m_nope")
    assert code != 0 and "no move m_nope" in err


@pytest.mark.parametrize(
    ("then", "says"),
    [
        (["mv", "props/ball.glb", "elsewhere/"], "props/ball.glb has moved or gone since"),
        (["add", "models/ball.glb"], "models/ball.glb is taken now"),
        (
            ["set", "lineup", 'objects.ball.source="models/chair.glb"'],
            "changed objects.ball.source",
        ),
    ],
)
def test_undo_is_refused_when_something_changed_since(
    lineup: Path, geumul, then: list[str], says: str
) -> None:
    code, out, _ = geumul("--json", "mv", "models/ball.glb", "props/")
    mid = json.loads(out)["move"]
    if then[0] == "add":
        shutil.copy(lineup / "props/ball.glb", lineup / "models/ball.glb")
    assert geumul(*then)[0] == 0
    files = sorted(
        p.relative_to(lineup).as_posix() for p in lineup.rglob("*") if ".geumul" not in p.parts
    )
    code, _, err = geumul("mv", "--undo", mid)
    assert code != 0 and says in err and "nothing was undone" in err
    assert (
        sorted(
            p.relative_to(lineup).as_posix() for p in lineup.rglob("*") if ".geumul" not in p.parts
        )
        == files
    )


def test_mv_says_its_move_id(lineup: Path, geumul) -> None:
    code, out, _ = geumul("--json", "mv", "models/ball.glb", "models/toys/")
    got = json.loads(out)
    assert got["move"].startswith("m_") and got["path"] == "models/toys/ball.glb"
    rows = [json.loads(line) for line in (lineup / ".geumul/assets.jsonl").read_text().splitlines()]
    assert rows[-1]["move"] == got["move"]


def test_activity_shows_a_move_as_one_event(lineup: Path, geumul) -> None:
    from geumul.server.activity import activity

    code, out, _ = geumul("--json", "mv", "models", "kit/")
    mid = json.loads(out)["move"]
    assert geumul("mv", "--undo")[0] == 0
    events = activity(AssetStore(lineup), "p", "?limit=200")["events"]
    moved = [e for e in events if e["kind"] == "move"]
    assert [(e.get("undoes"), e["moved"]) for e in moved] == [
        (mid, [{"from": "kit/models", "path": "models"}]),
        (None, [{"from": "models", "path": "kit/models"}]),
    ]
    files = len([p for p in (lineup / "models").rglob("*") if p.is_file()])
    assert moved[1]["files"] == files
    # the rows and scene changes the moves wrote aren't events of their own
    assert not [e for e in events if e["kind"] == "asset" and e["op"] in ("move", "rename")]
    assert not [e for e in events if e["kind"] == "scene"]
