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

from conftest import LAST, Run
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
                {
                    "a": "stage",
                    "b": "lectern",
                    "depth": 0.65,
                    "at": [2.5, 0.3, -8],
                    "push": {"axis": "y", "by": 1.15},
                },
                {
                    "a": "chair-B02",
                    "b": "chair-B03",
                    "depth": 0.0182,
                    "at": [-2.66, 0.45, -3.55],
                    "push": {"axis": "x", "by": 0.175},
                },
            ],
            "ms": 9,
        },
        "shapeless": [],
    }
    floating, overlapping = checks.word_page(found, "cm")
    assert floating["says"] == "chair-E07 is 40 cm up and touches nothing"
    assert floating["at"] == [[87.5, 40, -70]]
    assert (
        overlapping["says"]
        == "stage and lectern overlap: moving 115 cm apart along y clears them (and 1 more)"
    )
    assert overlapping["objects"] == ["stage", "lectern", "chair-B02", "chair-B03"]
    # two chairs 17.5 cm into each other: the number is the move, not the 1.82 cm depth
    chairs = overlapping["found"][1]
    assert (
        chairs["says"]
        == "chair-B02 and chair-B03 overlap: moving 17.5 cm apart along x clears them"
    )
    assert (chairs["depth"], chairs["push"]) == (1.82, {"axis": "x", "by": 17.5})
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

    async def page(hangs: list[str], jobs: list[dict[str, Any]]) -> dict[str, Any]:
        asked.append(hangs)
        gap = {"narrowest": 1.3, "a": "chair-A06", "b": "chair-A07", "at": [0, 0, -4.5], "ms": 1}
        return {
            "floating": {"found": [], "ms": 1},
            "overlapping": {"found": [], "ms": 1},
            "declared": {
                j["name"]: gap if j["kind"] == "gap" else {"found": [], "ms": 1} for j in jobs
            },
            "shapeless": [],
        }

    first = await checks.run_checks(hall, loaded.scene, loaded.files, page)
    assert (
        first["passed"],
        first["failed"],
        first["skipped"],
        first["total"],
        first["cached"],
    ) == (7, 0, 0, 7, False)
    # the always-on ones, then the hall's own in the order it declares them
    assert [c["name"] for c in first["checks"]] == [
        *checks.ALWAYS_ON,
        "seats",
        "aisle",
        "face stage",
        "see screen",
    ]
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
    got = json.loads(out)
    assert [(c["name"], c["ok"], c["says"]) for c in got["checks"]] == [
        ("sizes", True, "129 things look their real size"),
        ("floating", True, "nothing floating"),
        ("overlapping", True, "nothing overlaps"),
    ]
    assert server == [{"path": "/api/test", "root": str(hall), "target": "hall", "cwd": str(hall)}]
    assert (got["passed"], got["failed"], got["total"]) == (3, 0, 3)
    assert (LAST["command"], LAST["ok"]) == ("test", True)


def test_a_failing_check_exits_1_and_lists_what_it_found(
    hall: Path, monkeypatch: pytest.MonkeyPatch, geumul: Run, server: list[dict[str, Any]]
) -> None:
    monkeypatch.chdir(hall)
    server.append({"failing": True})
    code, out, _ = geumul("test", "hall")
    assert code == 1
    first = json.loads(out)["checks"][0]
    # ✗ sizes: 1 thing isn't its usual size, a lectern by its id
    assert (first["name"], first["ok"]) == ("sizes", False)
    assert first["found"] == [
        {
            "id": "lectern",
            "category": "lectern",
            "from": "id",
            "says": "lectern is 345 cm tall; a lectern is usually 95–135 cm",
        }
    ]
    assert LAST["ok"] is False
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
    code, _, err = geumul("test", "nope")
    assert code == 2 and 'no scene "nope" in this project' in err
    assert server == []


# ── the checks a scene declares ───────────────────────────────────────────────


def test_what_a_word_picks(hall: Path) -> None:
    from geumul.scene.select import select

    scene = _loaded(hall).scene
    assert select("lectern", scene) == (["lectern"], None)
    assert len(select("chair-A*", scene)[0]) == 12
    # a group picks every group inside it
    assert len(select("Seating / Left", scene)[0]) == 60
    assert len(select("Seating", scene)[0]) == 120
    # a category, singular or plural
    assert len(select("chairs", scene)[0]) == 120
    assert select("pillar", scene)[0] == ["pillar-1", "pillar-2"]
    assert select("organ", scene) == ([], 'nothing matches "organ"')
    scene["objects"]["chair-A01"]["visible"] = False
    assert len(select("chair-*", scene)[0]) == 119


def _plan(
    hall: Path, declared: dict[str, Any]
) -> tuple[list[dict[str, Any]], list[dict[str, Any]], dict[str, frozenset[str]]]:
    scene = _loaded(hall).scene
    scene["checks"] = declared
    return checks.plan_declared(scene)


def test_count_and_allow_are_worked_out_here(hall: Path) -> None:
    order, jobs, allowed = _plan(
        hall,
        {
            "seats": {"count": "chair-*", "equals": 120},
            "few": {"count": "Seating / Left", "max": 50},
            "none": {"count": "organ", "min": 1},
            "lamps": {"allow": "floating", "for": "pillar-*"},
            "big": {"allow": "sizes", "for": "lectern"},
        },
    )
    assert jobs == []
    assert [(c["name"], c["ok"], c["says"]) for c in order] == [
        ("seats", True, "120"),
        ("few", False, "60 match Seating / Left (at most 50 allowed)"),
        ("none", False, "0 match organ (at least 1 needed)"),
    ]
    assert allowed["floating"] == {"pillar-1", "pillar-2"} and allowed["sizes"] == {"lectern"}


def test_a_check_that_cant_run_says_why(hall: Path) -> None:
    order, jobs, _ = _plan(
        hall,
        {
            "a": "count chairs",
            "b": {"equals": 3},
            "c": {"count": "chair-*", "gap": "x"},
            "d": {"count": "chair-*"},
            "e": {"gap": "Seating / Left"},
            "f": {"gap": "Seating / Left", "min": "wide"},
            "g": {"sees": "organ", "from": "chair-*"},
            "h": {"faces": "chair-*", "toward": "stage", "within": "a lot"},
            "i": {"allow": "everything", "for": "chair-*"},
            "j": {"sees": "projector-screen", "from": "chair-*", "min": "150%"},
        },
    )
    assert jobs == []
    assert all(c["ok"] is None for c in order)
    assert [c["says"] for c in order] == [
        'a isn\'t a check: write one such as {"count": "chair-*", "equals": 120}',
        "b names no kind of check: give one of count, gap, faces, sees, allow",
        "c names more than one kind: give one of count, gap, faces, sees, allow",
        "d: count needs equals, min or max, a whole number",
        'e: min is missing: say how much space, such as "1m"',
        'f: min "wide" isn\'t a length; write a number, or one with a unit such as "44cm"',
        'g: sees nothing matches "organ"',
        'h: within is an angle, such as 15 or "15°"',
        "i: allow is sizes, floating, overlapping, not everything",
        'j: min is how much of it must be seen, 0–1 or "50%"',
    ]


def test_the_pages_jobs_in_meters(hall: Path) -> None:
    order, jobs, _ = _plan(
        hall,
        {
            "aisle": {"gap": "Seating / Left", "to": "Seating / Right", "min": "1m"},
            "rows": {"gap": "chair-A*", "min": 5},
            "face stage": {"faces": "chair-A0*", "toward": "stage", "within": "20°"},
            "see": {"sees": "projector-screen", "from": "chair-A01", "eye": 110, "min": "60%"},
        },
    )
    assert [c["page"] for c in order] == [True] * 4
    aisle, rows, face, see = jobs
    assert (len(aisle["a"]), len(aisle["b"]), aisle["min"]) == (60, 60, 1.0)
    # one set: between things in it
    assert rows["a"] == rows["b"] and rows["min"] == pytest.approx(0.05)
    assert (face["within"], face["toward"], set(face["fronts"].values())) == (
        20.0,
        ["stage"],
        {"+z"},
    )
    assert (see["target"], see["from"], see["eye"], see["min"]) == (
        ["projector-screen"],
        ["chair-A01"],
        pytest.approx(1.1),
        0.6,
    )


def test_the_page_checks_worded() -> None:
    gap = {"name": "aisle", "kind": "gap", "min": 1.0}
    narrow = {
        "narrowest": 0.825,
        "a": "chair-D06",
        "b": "chair-D07",
        "at": [-0.24, 0, -1.65],
        "ms": 2,
    }
    worded = checks.word_declared(gap, narrow, {}, "cm")
    assert (worded["ok"], worded["says"], worded["objects"]) == (
        False,
        "82.5 cm at its narrowest, between chair-D06 and chair-D07 (100 cm needed)",
        ["chair-D06", "chair-D07"],
    )
    assert (
        checks.word_declared(gap, {**narrow, "narrowest": 1.3}, {}, "cm")["says"]
        == "130 cm at its narrowest (100 cm needed)"
    )
    assert checks.word_declared(gap, {"narrowest": None, "ms": 0}, {}, "cm")["ok"] is None

    faces = {"name": "face stage", "kind": "faces", "within": 45.0}
    off = {
        "found": [
            {"id": "chair-A01", "off": 42.2, "at": [-3.6, 0.4, -4.5]},
            {"id": "chair-F03", "off": 54.4, "at": [-2, 0.4, 0]},
        ],
        "ms": 1,
    }
    w = checks.word_declared(faces, off, {"toward": "stage"}, "cm")
    assert (w["ok"], w["says"], w["objects"]) == (
        False,
        "chair-F03 is 54° off (45° allowed)",
        ["chair-F03"],
    )
    ok = checks.word_declared(
        faces, {"found": off["found"][:1], "ms": 1}, {"toward": "stage"}, "cm"
    )
    assert ok["says"] == "all 1 face stage (within 45°)"

    sees = {"name": "see screen", "kind": "sees", "min": 0.5}
    blind = {
        "found": [
            {
                "id": "chair-A04",
                "seen": 0.458,
                "blockedBy": ["pillar-2"],
                "at": [-1.975, 1.2, -4.5],
            },
            {"id": "chair-A05", "seen": 0.9, "blockedBy": ["pillar-2"], "at": [-1.425, 1.2, -4.5]},
        ],
        "ms": 20,
    }
    w = checks.word_declared(sees, blind, {"sees": "projector-screen"}, "cm")
    assert w["says"] == "1 of 2 can't see projector-screen: chair-A04 (pillar-2 is in the way)"
    assert w["found"][0]["says"] == "chair-A04 sees 46% of projector-screen (pillar-2 in the way)"
    assert w["found"][0]["at"] == [-197.5, 120, -450]
    # not run: skipped, not passed
    assert checks.word_declared(sees, {}, {"sees": "x"}, "cm")["ok"] is None


# ── in USD ────────────────────────────────────────────────────────────────────


def test_each_check_is_a_prim_whose_data_is_its_fields(hall: Path) -> None:
    pytest.importorskip("pxr")
    from pxr import Usd

    from geumul.scene import usd
    from geumul.scene.edit import Edit
    from geumul.scene.files import find_scenes, write_scene

    raw = _loaded(hall).scene
    file = hall / "scenes" / f"hall{usd.SUFFIX}"
    usd.convert(raw, file)

    stages: list[Any] = []  # a prim lasts as long as its stage

    def prim(name: str) -> Any:
        stages.append(Usd.Stage.Open(str(usd.base_path(file))))
        stages[-1].Reload()
        return stages[-1].GetPrimAtPath(f"/World/Checks/{usd.prim_name(name)}")

    seats = prim("seats")
    assert seats.GetTypeName() == "Scope"
    assert {k: seats.GetCustomDataByKey(k) for k in ("count", "equals")} == {
        "count": "chair-*",
        "equals": 120,
    }
    assert prim("face stage").GetCustomDataByKey("toward") == "stage"
    assert usd.read(file)["checks"] == raw["checks"]

    # changed in another tool: read as that tool left it
    stage = Usd.Stage.Open(str(usd.base_path(file)))
    stage.GetPrimAtPath("/World/Checks/seats").SetCustomDataByKey("equals", 119)
    stage.GetRootLayer().Save()
    assert usd.read(file)["checks"]["seats"] == {"count": "chair-*", "equals": 119}

    # removed with geumul set: its prim goes too
    ref = next(r for r in find_scenes(hall) if r.file == file)
    write_scene(hall, ref, [Edit(["checks", "aisle"], None, remove=True)], "tester")
    assert list(usd.read(file)["checks"]) == ["seats", "face stage", "see screen"]
    assert not prim("aisle")

    # a check written wrong is still the scene's: it reads back as written, for geumul test to report
    write_scene(hall, ref, [Edit(["checks", "odd"], "count the chairs")], "tester")
    assert usd.read(file)["checks"]["odd"] == "count the chairs"
    assert prim("odd").GetTypeName() == "Scope"
