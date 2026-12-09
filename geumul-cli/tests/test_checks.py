# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""``geumul test`` (issue #215): real-world sizes (scene/sizes.py), the result's wording and
saving (scene/checks.py), and the command. The shape checks themselves (floating, overlapping)
run in the render page and are tested there (web/src/checks/shapes.test.ts); here the page is
stood in for."""

from __future__ import annotations

import asyncio
import json
import shutil
from pathlib import Path
from typing import Any

import pytest

from conftest import Run
from geumul.scene import checks, sizes
from geumul.scene.files import load_scene, resolve_scene
from geumul.scene.measure import own_size
from geumul.server import client

HALL = Path(__file__).parent / "fixtures/hall"


# ── sizes ─────────────────────────────────────────────────────────────────────


@pytest.mark.parametrize(
    ("name", "obj", "want"),
    [
        ("chair-B07", {}, ("chair", "id")),
        ("Chairs", {}, ("chair", "id")),
        ("OfficeChair_02", {}, ("office chair", "id")),
        ("barstool", {}, ("stool", "id")),
        ("F12", {"source": "models/office_chair.glb"}, ("office chair", "model")),
        ("x", {"meta": {"category": "Door"}}, ("door", "meta")),
        # a category the table doesn't have is the answer: no size check
        ("chair-3", {"meta": {"category": "tabletop"}}, ("tabletop", "meta")),
        # a part of one isn't one
        ("Table top", {}, (None, "")),
        ("chair-leg-2", {}, (None, "")),
        ("seat-cushion", {}, (None, "")),
        ("thing", {"build": {"primitive": "box"}}, (None, "")),
    ],
)
def test_what_a_thing_is(name: str, obj: dict[str, Any], want: tuple[str | None, str]) -> None:
    assert sizes.category_of(name, obj) == want


def test_judging_a_size() -> None:
    assert sizes.judge("chair", [0.5, 0.9, 0.55]) == sizes.Verdict(True)
    # facing any way: width and depth are the longer and the shorter
    assert sizes.judge("bench", [0.4, 0.45, 1.8]).ok  # type: ignore[union-attr]
    three = sizes.judge("chair", [0.5, 3.0, 0.5])
    assert three is not None and not three.ok
    assert (three.what, three.size, three.usual, three.units) == ("tall", 3.0, (0.75, 1.1), None)
    # a quarter outside the range is still a chair: a tall bar chair
    assert sizes.judge("chair", [0.5, 1.3, 0.5]).ok  # type: ignore[union-attr]
    # made in other units: said, with the scale that fixes it
    cm = sizes.judge("chair", [45, 87, 45])
    assert cm is not None and (cm.units, cm.scale) == ("centimeters", 0.01)
    mm = sizes.judge("door", [900, 2100, 40])
    assert mm is not None and (mm.units, mm.scale) == ("millimeters", 0.001)
    assert sizes.judge("tabletop", [1, 1, 1]) is None


def test_the_table_is_well_formed() -> None:
    t = sizes.table()
    assert isinstance(t["version"], int)
    words: dict[str, str] = {}
    for name, c in t["categories"].items():
        for k in ("height", "long", "short"):
            lo, hi = c[k]
            assert 0 < lo < hi, (name, k)
        assert c["long"][1] >= c["short"][0], name
        for w in c["words"]:
            assert w == w.lower() and w.strip() == w, (name, w)
            # one word, one category: else a guess depends on the order of the file
            assert words.setdefault(w, name) == name, (w, words[w], name)


# ── the hall ──────────────────────────────────────────────────────────────────


@pytest.fixture
def hall(tmp_path: Path) -> Path:
    p = tmp_path / "hall"
    shutil.copytree(HALL, p)
    (p / ".git").mkdir()
    return p


def _loaded(root: Path) -> Any:
    ref = resolve_scene(root, "hall", root)
    assert ref is not None
    return load_scene(root, ref)


def test_the_hall_is_its_real_size(hall: Path) -> None:
    loaded = _loaded(hall)
    check, hangs = checks.check_sizes(hall, loaded.scene, loaded.files)
    assert check["ok"] is True, check["says"]
    # every thing but the floor is one it knows: 120 chairs, the stage, lectern, screen, pillars, lamps
    assert check["checked"] == 129
    assert check["says"] == "129 things look their real size"
    assert sorted(hangs) == ["pendant-1", "pendant-2", "pendant-3", "pendant-4", "projector-screen"]


def test_a_model_that_doesnt_read_has_no_size(hall: Path) -> None:
    (hall / "models/chair.glb").write_bytes(b"not a model")
    loaded = _loaded(hall)
    assert own_size(hall, loaded.files, loaded.scene["objects"]["chair-A01"], "cm") is None
    # and the check goes on without it: the chairs aren't measured, the rest are
    check, _ = checks.check_sizes(hall, loaded.scene, loaded.files)
    assert check["ok"] is True and check["checked"] == 9


def test_a_thing_the_wrong_size_says_so_in_the_scenes_units(hall: Path) -> None:
    loaded = _loaded(hall)
    scene = loaded.scene
    scene["objects"]["lectern"]["scale"] = [3, 3, 3]
    scene["objects"]["chair-C04"]["scale"] = [100, 100, 100]
    check, _ = checks.check_sizes(hall, scene, loaded.files)
    assert check["ok"] is False
    assert check["objects"] == ["chair-C04", "lectern"]
    assert check["says"] == (
        "chair-C04 is 8700 cm tall; a chair is usually 75–110 cm (made in centimeters? scale 0.01) (and 1 more)"
    )
    lectern = check["found"][1]
    assert lectern | {"says": None} == {
        "id": "lectern",
        "category": "lectern",
        "from": "id",
        "size": [180, 345, 150],
        "what": "tall",
        "usual": [95, 135],
        "at": [250, 117.5, -800],
        "says": None,
    }


def test_the_pages_finds_worded() -> None:
    found = {
        "floating": {
            "found": [{"id": "chair-E07", "height": 0.4, "at": [0.875, 0.4, -0.7]}],
            "ms": 3,
        },
        "overlapping": {
            "found": [
                {"a": "stage", "b": "lectern", "depth": 0.65, "at": [2.5, 0.3, -8]},
                {"a": "chair-B02", "b": "chair-B03", "depth": 0.0182, "at": [-2.66, 0.45, -3.55]},
            ],
            "ms": 9,
        },
        "shapeless": [],
    }
    floating, overlapping = checks.word_page(found, "cm")
    assert floating["says"] == "chair-E07 is 40 cm up and touches nothing"
    assert floating["at"] == [[87.5, 40, -70]]
    assert overlapping["says"] == "stage and lectern pass 65 cm into each other (and 1 more)"
    assert overlapping["objects"] == ["stage", "lectern", "chair-B02", "chair-B03"]
    assert overlapping["found"][1]["says"] == "chair-B02 and chair-B03 pass 1.82 cm into each other"
    clean = checks.word_page(
        {**found, "floating": {"found": [], "ms": 0}, "overlapping": {"found": [], "ms": 0}}, "m"
    )
    assert [(c["ok"], c["says"]) for c in clean] == [
        (True, "nothing floating"),
        (True, "nothing overlaps"),
    ]


def test_a_result_is_saved_and_read_back_while_nothing_changes(hall: Path) -> None:
    asyncio.run(_saved_and_read_back(hall))


async def _saved_and_read_back(hall: Path) -> None:
    loaded = _loaded(hall)
    asked: list[list[str]] = []

    async def page(hangs: list[str]) -> dict[str, Any]:
        asked.append(hangs)
        return {
            "floating": {"found": [], "ms": 1},
            "overlapping": {"found": [], "ms": 1},
            "shapeless": [],
        }

    first = await checks.run_checks(hall, loaded.scene, loaded.files, page)
    assert (
        first["passed"],
        first["failed"],
        first["skipped"],
        first["total"],
        first["cached"],
    ) == (3, 0, 0, 3, False)
    assert [c["name"] for c in first["checks"]] == list(checks.ALWAYS_ON)
    assert len(asked) == 1 and "pendant-1" in asked[0]
    assert (hall / ".geumul/checks" / f"{first['key']}.json").is_file()

    again = await checks.run_checks(hall, loaded.scene, loaded.files, page)
    assert again["cached"] is True and len(asked) == 1
    assert again["checks"] == first["checks"]

    # --check: one of them; --fresh: run again
    only = await checks.run_checks(
        hall, loaded.scene, loaded.files, page, only="floating", fresh=True
    )
    assert [c["name"] for c in only["checks"]] == ["floating"] and only["total"] == 1
    assert len(asked) == 2

    # a changed scene is a new key
    loaded.scene["objects"]["lectern"]["at"] = [0, 117.5, -800]
    moved = await checks.run_checks(hall, loaded.scene, loaded.files, page)
    assert moved["key"] != first["key"] and moved["cached"] is False

    # a changed model file is too
    (hall / "models/chair.glb").write_bytes((hall / "models/chair.glb").read_bytes() + b"\0\0\0\0")
    assert checks.result_key(loaded.scene, _loaded(hall).files) != moved["key"]


# ── the command ───────────────────────────────────────────────────────────────


def _answer(failing: bool) -> dict[str, Any]:
    sized = {
        "name": "sizes",
        "kind": "sizes",
        "ok": not failing,
        "says": "129 things look their real size",
        "objects": [],
        "at": [],
        "found": [],
        "checked": 129,
    }
    if failing:
        sized |= {
            "says": "lectern is 345 cm tall; a lectern is usually 95–135 cm",
            "objects": ["lectern"],
            "at": [[250, 117.5, -800]],
            "found": [
                {
                    "id": "lectern",
                    "category": "lectern",
                    "from": "id",
                    "says": "lectern is 345 cm tall; a lectern is usually 95–135 cm",
                }
            ],
        }
    rest = [
        {"name": "floating", "kind": "floating", "ok": True, "says": "nothing floating", "objects": [], "at": [], "found": [], "ms": 1},
        {"name": "overlapping", "kind": "overlapping", "ok": True, "says": "nothing overlaps", "objects": [], "at": [], "found": [], "ms": 1},
    ]  # fmt: skip
    return {
        "scene": "hall",
        "file": "scenes/hall.scene.json",
        "passed": 2 if failing else 3,
        "failed": 1 if failing else 0,
        "skipped": 0,
        "total": 3,
        "checks": [sized, *rest],
        "shapeless": [],
        "units": "cm",
        "cached": False,
        "key": "k",
        "warnings": [],
        "cold": False,
        "ms": 5,
        "browser": "chromium",
    }


@pytest.fixture
def server(monkeypatch: pytest.MonkeyPatch) -> list[dict[str, Any]]:
    """The geumul server, stood in for: what it was asked, and an answer (failing when asked to be)."""
    asked: list[dict[str, Any]] = []

    class Chosen:
        port = 5999
        note = None
        started = False

    def call(port: int, path: str, body: dict[str, Any]) -> tuple[int, dict[str, Any]]:
        asked.append({"path": path, **body})
        return 200, _answer(
            failing=body.get("check") != "floating" and bool(asked[0].get("failing"))
        )

    monkeypatch.setattr(client, "choose_server", lambda *a, **k: Chosen())
    monkeypatch.setattr(client, "call", call)
    return asked


def test_test_passes_and_exits_0(
    hall: Path, monkeypatch: pytest.MonkeyPatch, geumul: Run, server: list[dict[str, Any]]
) -> None:
    monkeypatch.chdir(hall)
    code, out, err = geumul("test", "hall")
    assert code == 0, err
    assert out.splitlines() == [
        "✓ sizes        129 things look their real size",
        "✓ floating     nothing floating",
        "✓ overlapping  nothing overlaps",
    ]
    assert server == [{"path": "/api/test", "root": str(hall), "target": "hall", "cwd": str(hall)}]
    assert "3 of 3 passed" in err.strip().splitlines()[-1]


def test_a_failing_check_exits_1_and_lists_what_it_found(
    hall: Path, monkeypatch: pytest.MonkeyPatch, geumul: Run, server: list[dict[str, Any]]
) -> None:
    monkeypatch.chdir(hall)
    server.append({"failing": True})
    code, out, _ = geumul("test", "hall")
    assert code == 1
    assert out.splitlines()[:2] == [
        "✗ sizes        1 thing isn't its usual size",
        "    lectern is 345 cm tall; a lectern is usually 95–135 cm · a lectern by its id",
    ]
    code, out, _ = geumul("--json", "test", "hall", "--fresh")
    assert code == 1
    got = json.loads(out)
    assert (got["passed"], got["failed"], got["total"]) == (2, 1, 3)
    assert got["checks"][0]["says"] == "lectern is 345 cm tall; a lectern is usually 95–135 cm"
    assert "browser" not in got and "key" not in got
    assert server[-1]["fresh"] is True


def test_what_test_refuses(
    hall: Path, monkeypatch: pytest.MonkeyPatch, geumul: Run, server: list[dict[str, Any]]
) -> None:
    monkeypatch.chdir(hall)
    code, _, err = geumul("test", "hall", "--check", "gap")
    assert code == 2 and "--check is sizes, floating or overlapping, not gap" in err
    code, _, err = geumul("test", "nope")
    assert code == 2 and 'no scene "nope" in this project' in err
    assert server == []
