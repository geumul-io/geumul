# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""geumul fit --seat and --tabletop: a thing's working height, its highest flat surface
covering a good share of its footprint (scene/surfaces.py)."""

from __future__ import annotations

import base64
import json
import shutil
import struct
from pathlib import Path

import pytest

from geumul.scene.gltf import read_gltf
from geumul.scene.surfaces import top_surface

REPO = Path(__file__).resolve().parents[2]


def quad(x0: float, x1: float, y: float, z0: float, z1: float) -> list[list[float]]:
    """A level rectangle at height y, facing up: two triangles, counter-clockwise from above."""
    a, b, c, d = [x0, y, z1], [x1, y, z1], [x1, y, z0], [x0, y, z0]
    return [a, b, c, a, c, d]


def wall(x0: float, x1: float, y0: float, y1: float, z: float) -> list[list[float]]:
    """An upright rectangle facing +Z."""
    a, b, c, d = [x0, y0, z], [x1, y0, z], [x1, y1, z], [x0, y1, z]
    return [a, b, c, a, c, d]


def sofa(file: Path) -> Path:
    """2 m wide, 0.9 deep: its seat at 0.45 across most of it; arms (0.65) and a back
    (0.9) higher but narrow; a front from the floor."""
    tris = (
        quad(-0.85, 0.85, 0.45, -0.25, 0.45)  # seat
        + quad(-1.0, -0.85, 0.65, -0.45, 0.45)  # arms
        + quad(0.85, 1.0, 0.65, -0.45, 0.45)
        + quad(-1.0, 1.0, 0.9, -0.45, -0.25)  # back
        + wall(-1.0, 1.0, 0.0, 0.45, 0.45)  # its front, down to the floor
    )
    data = b"".join(struct.pack("<3f", *p) for p in tris)
    lo = [min(p[k] for p in tris) for k in range(3)]
    hi = [max(p[k] for p in tris) for k in range(3)]
    doc = {
        "asset": {"version": "2.0"},
        "scenes": [{"nodes": [0]}],
        "nodes": [{"mesh": 0}],
        "meshes": [{"primitives": [{"attributes": {"POSITION": 0}}]}],
        "accessors": [{"bufferView": 0, "componentType": 5126, "count": len(tris), "type": "VEC3", "min": lo, "max": hi}],
        "bufferViews": [{"buffer": 0, "byteLength": len(data)}],
        "buffers": [{"byteLength": len(data), "uri": "data:application/octet-stream;base64," + base64.b64encode(data).decode()}],
    }  # fmt: skip
    file.write_text(json.dumps(doc))
    return file


def test_the_working_surface_is_the_highest_that_covers_enough(tmp_path: Path) -> None:
    height, share = top_surface(sofa(tmp_path / "sofa.gltf"))  # type: ignore[misc]
    assert height == pytest.approx(0.45)  # not its arms at 0.65, nor its back at 0.9
    assert 0.25 < share < 1
    stool = top_surface(REPO / "parity/project/models/chair.glb")  # a flat top, its whole height
    assert stool[0] == pytest.approx(0.505, abs=1e-6)  # type: ignore[index]


def test_a_thing_without_one_says_so(tmp_path: Path) -> None:
    f = tmp_path / "thin.gltf"
    sofa(f)
    doc = json.loads(f.read_text())
    doc["extensionsUsed"] = ["KHR_draco_mesh_compression"]
    f.write_text(json.dumps(doc))
    with pytest.raises(Exception, match="compressed .*toolkit clean"):
        top_surface(f)


@pytest.fixture
def room(project: Path) -> Path:
    (project / "models").mkdir()
    sofa(project / "models/sofa.gltf")
    (project / "scenes").mkdir()
    scene = {"geumul": 1, "units": "cm", "objects": {
        "sofa": {"source": "models/sofa.gltf", "at": [0, 0, 0], "rotate": [0, 90, 0]},
        "crate": {"build": {"primitive": "box", "size": [50, 40, 50]}, "at": [200, 20, 0]},
        "ball": {"build": {"primitive": "sphere", "radius": 20}, "at": [300, 20, 0]},
        "tipped": {"source": "models/sofa.gltf", "at": [0, 0, 300], "rotate": [90, 0, 0]},
    }}  # fmt: skip
    (project / "scenes/room.scene.json").write_text(json.dumps(scene))
    return project


def test_fit_seat_scales_each_so_its_seat_is_at_the_height(room: Path, geumul) -> None:
    code, out, err = geumul("--json", "fit", "room", "sofa", "crate", "--seat", "40cm")
    assert code == 0, err
    got = {f["name"]: f for f in json.loads(out)["fitted"]}
    assert got["sofa"]["scale"] == pytest.approx(0.4 / 0.45, rel=1e-5)
    assert got["sofa"]["seat"] == pytest.approx({"before": 45, "after": 40})
    assert got["crate"]["changed"] is False  # its top is already at 40 cm
    code, out, err = geumul("--json", "fit", "room", "sofa", "--seat", "45cm", "--stretch")
    assert code == 0, err
    sofa = json.loads(out)["fitted"][0]
    assert sofa["scale"] == pytest.approx([0.888889, 1, 0.888889])  # only its height changed
    assert sofa["seat"] == pytest.approx({"before": 40, "after": 45})


def test_fit_tabletop_on_a_model_file(room: Path, geumul) -> None:
    table = room / "models/side-table.gltf"  # the made-up sofa's shape, named as a table
    shutil.copy(room / "models/sofa.gltf", table)
    code, out, err = geumul("fit", "models/side-table.gltf", "--tabletop", "0.9")
    assert code == 0, err
    info = read_gltf(table)
    assert info["max"][1] - info["min"][1] == pytest.approx(0.9 * 0.9 / 0.45, rel=1e-5)
    assert top_surface(table)[0] == pytest.approx(0.9, rel=1e-5)  # type: ignore[index]


@pytest.mark.parametrize(
    ("argv", "says"),
    [
        (
            ["fit", "room", "ball", "--seat", "45cm"],
            "can't find its seat: a sphere has no flat top",
        ),
        (["fit", "room", "tipped", "--seat", "45cm"], "turned about x or z"),
        (
            ["fit", "room", "sofa", "--seat", "45cm", "--height", "1m"],
            "give one of: a size, --like, --seat or --tabletop",
        ),
        (["fit", "room", "sofa", "--seat", "45cm", "--tabletop", "75cm"], "give one of"),
        (["fit", "room", "sofa", "--seat", "0"], "--seat must be more than 0"),
    ],
)
def test_fit_seat_refuses(room: Path, geumul, argv: list[str], says: str) -> None:
    code, _, err = geumul(*argv)
    assert code == 2
    assert says in err


def test_seat_is_for_things_you_sit_on(room: Path, geumul) -> None:
    scene = json.loads((room / "scenes/room.scene.json").read_text())
    scene["objects"]["plant-1"] = {"build": {"primitive": "cylinder", "radius": 15, "height": 15}}
    (room / "scenes/room.scene.json").write_text(json.dumps(scene))
    code, _, err = geumul("fit", "room", "sofa", "plant-1", "--seat", "45cm")
    assert code == 2
    assert (
        "objects.plant-1: --seat is for things you sit on, and this is a plant (by its id)" in err
    )
    # a thing of no known kind is fitted: the crate
    assert geumul("fit", "room", "crate", "--seat", "45cm")[0] == 0
    shutil.copy(room / "models/sofa.gltf", room / "models/potted-plant.gltf")
    code, _, err = geumul("fit", "models/potted-plant.gltf", "--tabletop", "75cm")
    assert code == 2 and "--tabletop is for tables, desks and counters, and this is a plant" in err
