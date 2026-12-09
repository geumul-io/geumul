# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""A scene's layouts: how the scene declares them, checked as
the studio checks them, and held in USD as plain data another tool shows."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import pytest

pytest.importorskip("pxr")

from pxr import Usd  # noqa: E402

from geumul.scene import usd  # noqa: E402
from geumul.scene.edit import Edit  # noqa: E402
from geumul.scene.files import find_scenes, write_scene  # noqa: E402
from geumul.scene.validate import read_scene  # noqa: E402

SEATING = {
    "kind": "rows",
    "of": "chair",
    "at": [0, 0, "2m"],
    "facing": "stage",
    "rows": 12,
    "seats": 20,
    "rowPitch": "95cm",
    "seatPitch": 55,
    "aisles": [10],
    "aisleWidth": "1.2m",
    "names": "chair-{row}{seat}",
}
TABLES = {"kind": "grid", "of": "chair", "at": [0, 0, 0], "rows": 2, "columns": 3, "rowPitch": 200, "columnPitch": 200}  # fmt: skip


def hall(**layouts: Any) -> dict[str, Any]:
    return {
        "geumul": 1,
        "units": "cm",
        "objects": {
            "stage": {"build": {"primitive": "box", "size": [600, 60, 300]}, "at": [0, 30, -500]},
            "chair": {"build": {"primitive": "box", "size": [50, 90, 50]}, "visible": False},
        },
        "lights": {"key": {"type": "directional"}},
        "layouts": layouts,
    }


def problems(raw: dict[str, Any]) -> list[str]:
    return [f"{p['path']}: {p['message']}" for p in read_scene(json.dumps(raw)).problems]


# ── checked ───────────────────────────────────────────────────────────────────


def test_a_layout_reads_in_metres_with_its_names_and_group_filled_in() -> None:
    r = read_scene(json.dumps(hall(seating=SEATING, tables=TABLES)))
    assert r.problems == []
    assert r.scene is not None
    seating, tables = r.scene["layouts"]["seating"], r.scene["layouts"]["tables"]
    assert seating["at"] == [0, 0, 2]
    assert seating["rowPitch"] == pytest.approx(0.95)
    assert seating["aisleWidth"] == pytest.approx(1.2)
    assert seating["group"] == "seating"
    assert tables["names"] == "{of}-{row}{column}"


def test_a_layout_says_what_it_lacks_and_what_it_cannot_use() -> None:
    assert problems(
        hall(
            a={
                "kind": "rows",
                "of": "sofa",
                "at": [0, 0, 0],
                "rows": 1,
                "seats": 2,
                "rowPitch": 1,
                "seatPitch": 1,
            }
        )
    ) == [  # fmt: skip
        "layouts.a.facing: missing; a rows layout needs it",
        'layouts.a.of: no object named "sofa", and not a model file',
    ]
    assert problems(hall(a={**SEATING, "names": "chair-{row}"})) == [
        "layouts.a.names: must name each one apart: use {n}, or both {row} and {seat}"
    ]
    assert problems(hall(a={**SEATING, "aisles": [20]})) == [
        "layouts.a.aisles.0: must be from 1 to 19, each more than the one before"
    ]
    assert problems(hall(a={**SEATING, "rows": 1000})) == [
        "layouts.a: places 20000 objects; at most 10000"
    ]
    assert problems(hall(a={**TABLES, "radius": 2})) == [
        "layouts.a.radius: isn't a field here; expected one of kind, of, at, facing, rows, columns, rowPitch, columnPitch, aisles, aisleWidth, gap, count, names, group"  # noqa: E501
    ]


# ── in USD ────────────────────────────────────────────────────────────────────


def usd_scene(project: Path, raw: dict[str, Any]) -> Path:
    file = project / "scenes" / f"hall{usd.SUFFIX}"
    file.parent.mkdir(exist_ok=True)
    usd.convert(raw, file)
    return file


def base(file: Path) -> Usd.Stage:
    return Usd.Stage.Open(str(usd.base_path(file)))


def test_a_layout_is_a_prim_whose_data_is_its_fields_as_written(project: Path) -> None:
    file = usd_scene(project, hall(seating=SEATING, tables=TABLES))
    stage = base(file)
    prim = stage.GetPrimAtPath("/World/Layouts/seating")
    assert prim.GetTypeName() == "Scope"
    data = {k: v for k, v in prim.GetCustomData().items() if k != "geumul"}
    assert data["kind"] == "rows" and data["rows"] == 12 and data["rowPitch"] == "95cm"
    assert list(data["aisles"]) == [10]
    assert list(data["at"]) == ["0", "0", "2m"]  # one array type: the numbers as text
    raw = usd.read(file)
    assert raw["layouts"] == {"seating": SEATING, "tables": TABLES}
    assert list(raw) == ["geumul", "units", "objects", "lights", "layouts"]


def test_a_layout_changed_in_another_tool_reads_as_that_tool_left_it(project: Path) -> None:
    file = usd_scene(project, hall(seating=SEATING))
    stage = base(file)
    stage.GetPrimAtPath("/World/Layouts/seating").SetCustomDataByKey("rows", 8)
    stage.GetRootLayer().Save()
    assert usd.read(file)["layouts"]["seating"]["rows"] == 8


def test_editing_a_layout_rewrites_its_prim_and_removing_it_takes_it_out(project: Path) -> None:
    file = usd_scene(project, hall(seating=SEATING, tables=TABLES))
    ref = find_scenes(project)[0]
    write_scene(project, ref, [Edit(["layouts", "seating", "rows"], 14)], "tester")
    assert usd.read(file)["layouts"]["seating"] == {**SEATING, "rows": 14}
    assert base(file).GetPrimAtPath("/World/Layouts/seating").GetCustomDataByKey("rows") == 14
    write_scene(project, ref, [Edit(["layouts", "seating"], None, remove=True)], "tester")
    assert list(usd.read(file)["layouts"]) == ["tables"]
    assert not base(file).GetPrimAtPath("/World/Layouts/seating")
    write_scene(project, ref, [Edit(["layouts", "seating"], SEATING)], "tester")
    assert list(usd.read(file)["layouts"]) == ["tables", "seating"]


# ── where they go ─────────────────────────────────────────────────────────────

SMALL = {"kind": "rows", "of": "chair", "at": [0, 0, 0], "facing": "stage", "rows": 2, "seats": 4, "rowPitch": 100, "seatPitch": 50, "aisles": [2], "aisleWidth": 100, "names": "chair-{row}{seat}"}  # fmt: skip


def placed(name: str, raw: dict[str, Any]) -> dict[str, dict[str, Any]]:
    from geumul.scene.layout import plan

    r = read_scene(json.dumps(raw))
    assert r.scene is not None, r.problems
    return plan(name, raw, r.scene).objects


def test_rows_go_back_from_the_stage_seat_one_on_the_left_all_facing_it() -> None:
    chairs = placed("seating", hall(seating=SMALL))
    assert list(chairs) == [f"chair-{r}{s}" for r in "AB" for s in range(1, 5)]
    # the stage is at -z, so the left is -x; the aisle adds its width between seats 2 and 3
    assert [chairs[f"chair-A{s}"]["at"] for s in range(1, 5)] == [[-125, 0, 0], [-75, 0, 0], [75, 0, 0], [125, 0, 0]]  # fmt: skip
    assert chairs["chair-B1"]["at"] == [-125, 0, 100]
    # +z turned toward the stage, the same for every seat, as straight rows face
    assert {chairs[k]["rotate"][1] for k in chairs} == {180}
    a1 = chairs["chair-A1"]
    assert a1["build"] == {"primitive": "box", "size": [50, 90, 50]}
    assert "visible" not in a1  # a hidden original places copies that show
    assert a1["group"] == "seating"
    assert a1["meta"] == {"layout": "seating", "row": "A", "seat": 1}


def test_an_arc_curves_round_the_stage_at_its_radius() -> None:
    import math

    arc = {**SMALL, "kind": "arc", "aisles": [], "seats": 5, "seatPitch": 100}
    chairs = placed("seating", hall(seating=arc))
    middle = [0, -500]  # as far as the stage, by default
    for row, radius in (("A", 500), ("B", 600)):
        for s in range(1, 6):
            x, _, z = chairs[f"chair-{row}{s}"]["at"]
            assert math.hypot(x - middle[0], z - middle[1]) == pytest.approx(radius, abs=1e-3)
    assert chairs["chair-A3"]["at"] == [0, 0, 0]
    assert chairs["chair-A1"]["at"][0] < 0 and chairs["chair-A1"]["at"][2] < 0  # curving in
    # each faces the middle of the curve: the end seats turned in, the middle one straight
    yaws = [chairs[f"chair-A{s}"]["rotate"][1] for s in range(1, 6)]
    assert yaws[2] == 180 and yaws[0] == pytest.approx(-yaws[4]) and 0 < yaws[0] < 180


def test_a_grid_facing_nothing_sits_round_its_middle_as_its_original_faces() -> None:
    raw = hall(tables=TABLES)
    raw["objects"]["chair"]["rotate"] = [0, 90, 0]
    tables = placed("tables", raw)
    assert [t["at"] for t in tables.values()] == [
        [200, 0, 100], [0, 0, 100], [-200, 0, 100], [200, 0, -100], [0, 0, -100], [-200, 0, -100],
    ]  # fmt: skip
    assert {tuple(t["rotate"]) for t in tables.values()} == {(0, 90, 0)}
    assert list(tables)[0] == "chair-A1" and tables["chair-B3"]["meta"]["column"] == 3


# ── geumul layout ─────────────────────────────────────────────────────────────


@pytest.fixture(autouse=True)
def server(monkeypatch: pytest.MonkeyPatch) -> dict[str, Any]:
    """The geumul server, stood in for: what it was asked, and which copies to say don't fit
    (``skip``: name → what each would hit). The page's side is web/src/checks/layout.test.ts."""
    from geumul.server import client

    seen: dict[str, Any] = {"asked": [], "skip": {}, "shapeless": []}

    class Chosen:
        port = 5999
        note = None
        started = False

    def call(port: int, path: str, body: dict[str, Any]) -> tuple[int, dict[str, Any]]:
        seen["asked"].append({"path": path, **body})
        skipped = [{"id": k, "by": v} for k, v in seen["skip"].items()]
        return 200, {"placed": [], "skipped": skipped, "shapeless": seen["shapeless"], "ms": 1}

    monkeypatch.setattr(client, "choose_server", lambda *a, **k: Chosen())
    monkeypatch.setattr(client, "call", call)
    return seen


def scene_file(project: Path, raw: dict[str, Any]) -> Path:
    file = project / "scenes" / "hall.scene.json"
    file.parent.mkdir(exist_ok=True)
    file.write_text(json.dumps(raw))
    return file


def objects(project: Path) -> dict[str, Any]:
    return usd.read(project / "scenes" / f"hall{usd.SUFFIX}")["objects"]


def test_placing_writes_one_version_and_placing_again_changes_nothing(
    project: Path, geumul
) -> None:
    scene_file(project, hall(seating=SMALL))
    code, out, _ = geumul("layout", "hall")
    assert code == 0
    assert json.loads(out)["layouts"] == [
        {"name": "seating", "kind": "rows", "places": 8, "placed": 0, "differ": 8}
    ]
    code, out, err = geumul("layout", "hall", "seating")
    assert code == 0, err
    got = json.loads(out)
    assert (got["layout"], got["kind"], got["placed"], got["written"]) == ("seating", "rows", 8, True)  # fmt: skip
    assert got["rule"] == SMALL  # as the scene writes it
    # rows A–B, 4 seats each, of chair
    assert [(o["row"], o["seat"]) for o in got["objects"]] == [(r, s) for r in "AB" for s in (1, 2, 3, 4)]  # fmt: skip
    assert all(c["to"]["build"] == hall()["objects"]["chair"]["build"] for c in got["changes"])
    # rows 100 cm apart, seats 50 cm apart, an aisle 100 cm wide after seat 2
    assert [o["at"] for o in got["objects"]] == [
        [x, 0, z] for z in (0, 100) for x in (-125, -75, 75, 125)
    ]
    assert len(got["added"]) == 8 and not got["changed"] and not got["removed"]
    assert len([k for k in objects(project) if k.startswith("chair-")]) == 8
    code, out, err = geumul("layout", "hall", "seating")
    again = json.loads(out)
    # every one already where it says: no change, nothing written
    assert (again["added"], again["changed"], again["removed"]) == ([], [], [])
    assert (again["written"], again["changes"]) == (False, [])
    code, out, _ = geumul("versions", "hall")
    # the conversion to USD, and the placing
    assert [v["v"] for v in json.loads(out)["versions"]] == [1, 2]


def test_placing_again_puts_back_what_moved_and_removes_what_it_no_longer_places(
    project: Path, geumul
) -> None:
    scene_file(project, hall(seating=SMALL))
    geumul("layout", "hall", "seating")
    geumul("set", "hall", "objects.chair-A1.at=[0,0,50]", "layouts.seating.rows=1")
    code, out, err = geumul("--json", "layout", "hall", "seating")
    assert code == 0, err
    got = json.loads(out)
    assert (got["changed"], got["removed"], got["written"]) == (["chair-A1"], ["chair-B1", "chair-B2", "chair-B3", "chair-B4"], True)  # fmt: skip
    assert objects(project)["chair-A1"]["at"] == [-125, 0, 0]
    assert not [k for k in objects(project) if k.startswith("chair-B")]


def test_a_dry_run_writes_nothing(project: Path, geumul) -> None:
    file = scene_file(project, hall(seating=SMALL))
    code, out, err = geumul("layout", "hall", "seating", "--dry-run")
    assert code == 0, err
    got = json.loads(out)
    assert len(got["added"]) == 8
    assert (got["written"], got["changes"]) == (False, [])  # nothing written
    assert "chair-A1" not in json.loads(file.read_text())["objects"]


def test_too_few_for_its_count_fails_and_writes_nothing(project: Path, geumul) -> None:
    file = scene_file(project, hall(seating={**SMALL, "count": 9}))
    code, _, err = geumul("layout", "hall", "seating")
    assert code == 1
    assert "seating places 8 of 8; it needs 9. Nothing was written" in err
    assert "chair-A1" not in json.loads(file.read_text())["objects"]


def test_a_name_another_object_has_is_refused(project: Path, geumul) -> None:
    raw = hall(seating=SMALL)
    raw["objects"]["chair-A2"] = {"build": {"primitive": "sphere"}}
    scene_file(project, raw)
    code, _, err = geumul("layout", "hall", "seating")
    assert code == 2
    assert "chair-A2 is already an object in the scene, not one seating placed; change names" in err
    code, out, _ = geumul("layout", "hall")
    (row,) = json.loads(out)["layouts"]
    assert row["places"] is None  # it can't be placed
    assert row["problem"].startswith("chair-A2 is already an object")
    code, _, err = geumul("layout", "hall", "nope")
    assert code == 2 and 'hall has no layout "nope"; it has seating' in err


def test_copies_that_would_hit_something_are_left_out_and_said(
    project: Path, geumul, server: dict[str, Any]
) -> None:
    scene_file(project, hall(seating=SMALL))
    geumul("layout", "hall", "seating")
    # a pillar goes up where B2 stands, and a wall comes close to A4
    server["skip"] = {
        "chair-B2": [{"id": "pillar", "depth": 0.18, "at": [0, 0, 0]}],
        "chair-A4": [
            {"id": "wall", "depth": 0, "gap": 0.15, "at": [0, 0, 0]},
            {"id": "post", "depth": 0, "gap": 0, "at": [0, 0, 0]},
        ],
    }
    code, out, err = geumul("layout", "hall", "seating")
    assert code == 0, err
    got = json.loads(out)
    (lay,) = got.get("layouts", [got])
    assert (lay["placed"], lay["of"]) == (6, 8)
    assert {s["name"]: [h["id"] for h in s["by"]] for s in lay["skipped"]} == {"chair-A4": ["wall", "post"], "chair-B2": ["pillar"]}  # fmt: skip
    assert sorted(lay["removed"]) == ["chair-A4", "chair-B2"]
    assert "chair-B2" not in objects(project) and "chair-B1" in objects(project)
    assert server["asked"][-1] == {"path": "/api/layout", "root": str(project), "target": "hall", "cwd": str(project), "layout": "seating"}  # fmt: skip
    code, out, _ = geumul("--json", "layout", "hall", "seating", "--dry-run")
    got = json.loads(out)
    assert (got["placed"], got["of"]) == (6, 8)
    assert [s["name"] for s in got["skipped"]] == ["chair-A4", "chair-B2"]


def test_too_few_fit_for_its_count_fails_and_says_why(
    project: Path, geumul, server: dict[str, Any]
) -> None:
    file = scene_file(project, hall(seating={**SMALL, "count": 8}))
    server["skip"] = {"chair-A1": [{"id": "pillar", "depth": 0.2, "at": [0, 0, 0]}]}
    code, _, err = geumul("layout", "hall", "seating")
    assert code == 1
    assert "seating places 7 of 8; it needs 8; skipped 1 that would hit something: chair-A1 (pillar). Nothing was written" in err  # fmt: skip
    assert "chair-B1" not in json.loads(file.read_text())["objects"]


# ── along a path, and scattered ──────────────────────────────────────────────

LAMPS = {"kind": "along-path", "of": "chair", "path": [[0, 0, 0], ["4m", 0, 0], ["4m", 0, "3m"]], "pitch": "1.5m", "names": "lamp-{n}"}  # fmt: skip
PLANTS = {"kind": "scatter", "of": "chair", "at": [0, 0, 500], "area": ["8m", "4m"], "copies": 20, "spacing": 90, "seed": 7}  # fmt: skip


def test_along_a_path_one_every_pitch_measured_along_it_round_its_corners() -> None:
    lamps = placed("lamps", hall(lamps=LAMPS))
    # 7 m long: at 0, 1.5, 3, then 0.5 m past the corner at 4 m, 2 and 3.5 m past it
    assert {k: v["at"] for k, v in lamps.items()} == {
        "lamp-1": [0, 0, 0],
        "lamp-2": [150, 0, 0],
        "lamp-3": [300, 0, 0],
        "lamp-4": [400, 0, 50],
        "lamp-5": [400, 0, 200],
    }
    assert lamps["lamp-1"]["meta"] == {"layout": "lamps", "n": 1}
    assert "rotate" not in lamps["lamp-1"]  # facing nothing: as the chair faces
    faced = placed("lamps", hall(lamps={**LAMPS, "facing": "stage"}))
    # each on its own: lamp-1 straight back at the stage, lamp-3 turned in toward it
    assert faced["lamp-1"]["rotate"][1] == 180
    assert faced["lamp-3"]["rotate"][1] == pytest.approx(-149.036)


def test_scattered_none_closer_than_its_spacing_and_the_same_seed_places_the_same() -> None:
    import math

    plants = placed("plants", hall(plants=PLANTS))
    assert len(plants) == 20 and list(plants)[0] == "chair-1"
    pts = [v["at"] for v in plants.values()]
    assert all(-400 <= x <= 400 and 300 <= z <= 700 and y == 0 for x, y, z in pts)
    assert min(math.dist(a, b) for i, a in enumerate(pts) for b in pts[i + 1 :]) >= 90
    assert placed("plants", hall(plants=PLANTS)) == plants
    other = placed("plants", hall(plants={**PLANTS, "seed": 8}))
    assert [v["at"] for v in other.values()] != pts


def test_a_scatter_with_no_room_for_all_says_how_many_fit(project: Path, geumul) -> None:
    crowded = {**PLANTS, "area": ["2m", "2m"], "copies": 30, "spacing": "1m"}
    scene_file(project, hall(plants={**crowded, "count": 30}))
    code, _, err = geumul("layout", "hall", "plants")
    assert code == 1 and "plants places " in err and "Nothing was written" in err
    n = int(err.split("plants places ")[1].split(" of ")[0])
    assert 4 <= n < 30
    assert f"plants places {n} of 30; it needs 30; no room for {30 - n} more at that spacing." in err  # fmt: skip
    scene_file(project, hall(plants=crowded))
    code, out, err = geumul("layout", "hall", "plants")
    assert code == 0, err
    got = json.loads(out)
    (lay,) = got.get("layouts", [got])
    assert (lay["placed"], lay["of"], lay["noRoom"], lay["skipped"]) == (n, 30, 30 - n, [])


def test_a_path_reads_back_from_usd_as_written(project: Path) -> None:
    file = usd_scene(project, hall(lamps=LAMPS, plants=PLANTS))
    assert usd.read(file)["layouts"] == {"lamps": LAMPS, "plants": PLANTS}
