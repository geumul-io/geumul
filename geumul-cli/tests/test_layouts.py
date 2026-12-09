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
