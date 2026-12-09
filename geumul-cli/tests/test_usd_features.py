# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""Every scene feature on USD, 0.1.4 step 3: a torus is a mesh
other tools see, a part renamed through set keeps its place, robots and feeds
work on a USD scene as on a JSON one, and `geumul new` starts a USD scene."""

from __future__ import annotations

import asyncio
import json
import shutil
from pathlib import Path
from typing import Any

import aiohttp
import pytest

pytest.importorskip("pxr")

from pxr import Gf, Usd, UsdGeom  # noqa: E402

from geumul.home import register_project  # noqa: E402
from geumul.scene import jsonc, usd  # noqa: E402
from geumul.scene.edit import Edit  # noqa: E402
from geumul.scene.files import find_scenes, scene_name_of, write_scene  # noqa: E402
from geumul.server.app import start_app_server  # noqa: E402

REPO = Path(__file__).resolve().parents[2]
ARM = Path(__file__).parent / "fixtures" / "robot" / "arm_description"
URDF = "arm_description/urdf/arm.urdf"


def usd_scene(project: Path, name: str, raw: dict[str, Any]) -> Path:
    """``raw`` written as scenes/<name>.scene.usda, as `geumul convert` writes it."""
    file = project / "scenes" / f"{name}{usd.SUFFIX}"
    file.parent.mkdir(exist_ok=True)
    usd.convert(raw, file)
    return file


def objects_of(project: Path) -> list[str]:
    return list(usd.read(find_scenes(project)[0].file)["objects"])


# ── the torus ─────────────────────────────────────────────────────────────────

RING = {"build": {"primitive": "torus", "radius": 8, "tube": 1.6}, "at": [9, 15.6, -3], "rotate": [0, 35, 0]}  # fmt: skip


def test_a_torus_is_a_mesh_other_tools_see(project: Path) -> None:
    file = usd_scene(project, "ring", {"geumul": 1, "units": "cm", "objects": {"ring": RING}})
    stage = Usd.Stage.Open(str(file))
    prim = stage.GetPrimAtPath("/World/Objects/ring")
    mesh = UsdGeom.Mesh(prim)
    assert prim.GetTypeName() == "Mesh"
    # the studio's torus (three's TorusGeometry, 24 × 64): 3,072 triangles as quads
    assert len(mesh.GetFaceVertexCountsAttr().Get()) == 24 * 64
    assert len(mesh.GetPointsAttr().Get()) == 25 * 65
    assert mesh.GetExtentAttr().Get() == [Gf.Vec3f(-9.6, -9.6, -1.6), Gf.Vec3f(9.6, 9.6, 1.6)]
    assert usd.read(file)["objects"]["ring"] == RING


def test_a_torus_is_written_the_same_every_time(project: Path) -> None:
    raw = {"geumul": 1, "units": "cm", "objects": {"ring": RING}}
    a = usd_scene(project, "a", raw)
    b = usd_scene(project, "b", raw)
    assert usd.base_path(a).read_text() == usd.base_path(b).read_text()


def test_a_torus_moved_in_another_tool_is_still_a_torus(project: Path) -> None:
    file = usd_scene(project, "ring", {"geumul": 1, "units": "cm", "objects": {"ring": RING}})
    stage = Usd.Stage.Open(str(usd.base_path(file)))
    op = next(o for o in UsdGeom.Xformable(stage.GetPrimAtPath("/World/Objects/ring")).GetOrderedXformOps() if o.GetOpName() == "xformOp:translate")  # fmt: skip
    op.Set(Gf.Vec3d(1, 2, 3))
    stage.Save()
    ring = usd.read(file)["objects"]["ring"]
    assert ring["build"] == RING["build"]
    assert ring["at"] == [1, 2, 3]


def test_a_torus_whose_attributes_another_tool_dropped_is_still_a_torus(project: Path) -> None:
    """Its mesh is the studio's torus, so it reads back as one."""
    file = usd_scene(project, "ring", {"geumul": 1, "units": "cm", "objects": {"ring": RING}})
    stage = Usd.Stage.Open(str(usd.base_path(file)))
    prim = stage.GetPrimAtPath("/World/Objects/ring")
    for name in ("geumul:torus:radius", "geumul:torus:tube"):
        prim.RemoveProperty(name)
    stage.Save()
    assert usd.read(file)["objects"]["ring"] == RING
    # a mesh that's only near the torus's size isn't one
    mesh = UsdGeom.Mesh(prim)
    pts = mesh.GetPointsAttr().Get()
    mesh.GetPointsAttr().Set([Gf.Vec3f(p[0] * 1.1, p[1], p[2]) for p in pts])
    stage.Save()
    assert "build" not in usd.read(file)["objects"]["ring"]


# ── renames and removals through set ──────────────────────────────────────────


@pytest.fixture
def lineup(project: Path) -> Path:
    shutil.copytree(REPO / "parity/project/models", project / "models")
    raw = jsonc.parse(
        (REPO / "parity/project/scenes/lineup.scene.json").read_text(), allow_trailing_comma=True
    )
    return usd_scene(project, "lineup", raw)


def renamed(section: dict[str, Any], old: str, new: str) -> dict[str, Any]:
    return {(new if n == old else n): v for n, v in section.items()}


def test_a_renamed_object_keeps_its_place_and_renaming_it_back_gives_the_file_back(
    project: Path, lineup: Path
) -> None:
    ref = find_scenes(project)[0]
    base = usd.base_path(lineup)
    before = base.read_text()
    objects = usd.read(lineup)["objects"]
    assert list(objects) == ["arm", "ball", "block", "floor"]
    write_scene(project, ref, [Edit(["objects"], renamed(objects, "ball", "orb"))], "tester")
    assert objects_of(project) == ["arm", "orb", "block", "floor"]
    assert Usd.Stage.Open(str(lineup)).GetPrimAtPath("/World/Objects/orb")
    write_scene(project, ref, [Edit(["objects"], objects)], "tester")
    assert base.read_text() == before


def test_a_renamed_object_in_a_group_keeps_its_place_in_it(project: Path) -> None:
    box = {"build": {"primitive": "box", "size": 1}}
    raw = {
        "geumul": 1,
        "objects": {
            "lamp": {**box, "group": "desk"},
            "rug": box,
            "chair": {**box, "group": "desk"},
            "pen": {**box, "group": "desk"},
        },
    }
    file = usd_scene(project, "room", raw)
    ref = find_scenes(project)[0]
    before = usd.base_path(file).read_text()
    write_scene(project, ref, [Edit(["objects"], renamed(raw["objects"], "lamp", "light"))], "t")
    # read in the file's order: the desk's objects, then the rug
    assert objects_of(project) == ["light", "chair", "pen", "rug"]
    stage = Usd.Stage.Open(str(file))
    desk = stage.GetPrimAtPath("/World/Objects/desk")
    assert [c.GetName() for c in desk.GetChildren()] == ["light", "chair", "pen"]
    write_scene(project, ref, [Edit(["objects"], raw["objects"])], "t")
    assert usd.base_path(file).read_text() == before


def test_a_renamed_material_or_light_keeps_its_place(project: Path, lineup: Path) -> None:
    ref = find_scenes(project)[0]
    raw = usd.read(lineup)
    users = [n for n, o in raw["objects"].items() if o.get("material") == "floor"]
    write_scene(
        project,
        ref,
        [Edit(["materials"], renamed(raw["materials"], "floor", "ground"))]
        + [Edit(["objects", n, "material"], "ground") for n in users],
        "tester",
    )
    after = usd.read(lineup)
    assert list(after["materials"]) == ["paint", "ground"]
    assert all(after["objects"][n]["material"] == "ground" for n in users)
    write_scene(project, ref, [Edit(["lights"], renamed(after["lights"], "rim", "back"))], "t")
    assert list(usd.read(lineup)["lights"]) == ["key", "back"]


def test_a_removed_object_goes_and_one_a_variant_names_is_refused(
    project: Path, lineup: Path
) -> None:
    ref = find_scenes(project)[0]
    write_scene(project, ref, [Edit(["objects", "ball"], None, remove=True)], "tester")
    assert objects_of(project) == ["arm", "block", "floor"]
    assert not Usd.Stage.Open(str(lineup)).GetPrimAtPath("/World/Objects/ball")
    with pytest.raises(Exception, match='the base scene has no object named "arm"'):
        write_scene(project, ref, [Edit(["objects", "arm"], None, remove=True)], "tester")


# ── robots ────────────────────────────────────────────────────────────────────


@pytest.fixture
def arm(project: Path) -> Path:
    shutil.copytree(ARM, project / "arm_description")
    return project / URDF


def robot_scene(project: Path, robot: dict[str, Any]) -> Path:
    raw = {"geumul": 1, "units": "cm", "objects": {"robot": robot}, "lights": {}, "environment": {"hdri": "studio"}}  # fmt: skip
    return usd_scene(project, "arm", raw)


def test_a_usd_scene_checks_joints_against_the_robot(project: Path, arm: Path, geumul) -> None:
    robot_scene(project, {"source": URDF, "joints": {"shoulder": 120, "elbow": "0.5rad", "tool_point": 0}})  # fmt: skip
    code, _, err = geumul("inspect", "arm")
    assert code == 2
    assert [x for x in err.splitlines() if "error" in x] == [
        "[geumul] error: scenes/arm.scene.usda objects.robot.joints.shoulder: 120° is past the joint's limit, -90° to 90°",
        "[geumul] error: scenes/arm.scene.usda objects.robot.joints.tool_point: is a fixed joint; it doesn't move",
    ]


def test_inspect_a_usd_scene_gives_the_robots_pose(project: Path, arm: Path, geumul) -> None:
    robot_scene(project, {"source": URDF, "at": [10, 0, 0], "joints": {"shoulder": 90, "elbow": 90}})  # fmt: skip
    code, out, _ = geumul("inspect", "arm")
    assert code == 0, out
    (robot,) = json.loads(out)["objects"]
    tcp = next(t for t in robot["ends"] if t["link"] == "tcp")
    assert tcp["at"] == pytest.approx([0.1, 0.5, -0.39], abs=5e-5)
    assert tcp["rotate"] == pytest.approx([-180, 0, 90], abs=0.05)


def test_set_on_a_usd_scene_refuses_a_joint_past_its_limit(
    project: Path, arm: Path, geumul
) -> None:
    file = robot_scene(project, {"source": URDF})
    before = usd.base_path(file).read_text()
    code, _, err = geumul("set", "arm", "objects.robot.joints.shoulder=100", "--port", "1")
    assert code != 0
    assert "objects.robot.joints.shoulder: 100° is past the joint's limit, -90° to 90°" in err
    assert usd.base_path(file).read_text() == before
    code, _, err = geumul("set", "arm", "objects.robot.joints.shoulder=40", "--port", "1")
    assert code == 0, err
    assert usd.read(file)["objects"]["robot"]["joints"] == {"shoulder": 40}


def test_a_feed_moves_a_robot_in_a_usd_scene(
    project: Path, arm: Path, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    web = tmp_path / "web"
    web.mkdir()
    (web / "index.html").write_text("<!doctype html><title>geumul</title>")
    monkeypatch.setenv("GEUMUL_WEB_DIR", str(web))
    usd_scene(project, "bench", {"geumul": 1, "objects": {"arm": {"source": f"../{URDF}"}}})
    p = register_project(project)
    assert p

    async def go() -> None:
        server = await start_app_server(port=0)
        try:
            async with aiohttp.ClientSession() as s:
                own = f"http://127.0.0.1:{server.port}"
                url = f"{server.url}api/projects/{p['slug']}/scenes/bench/feed"
                async with s.ws_connect(f"{server.url}api/live", origin=own) as ws:
                    await ws.receive_json(timeout=3)
                    await ws.send_json({"type": "watch", "project": p["slug"], "scene": "bench"})
                    assert (await ws.receive_json(timeout=3))["type"] == "scene"
                    frame = {"t": 0, "objects": {"arm": {"joints": {"shoulder": 30}}}}
                    r = await s.post(url, json={"frames": [frame]})
                    assert r.status == 200, await r.text()
                    assert (await ws.receive_json(timeout=3))["objects"] == {
                        "arm": {"joints": {"shoulder": 30}}
                    }
                    # a joint past its limit is checked against the robot, as on a JSON scene
                    run_id = (await r.json())["run"]
                    past = {"t": 1, "objects": {"arm": {"joints": {"shoulder": 120}}}}
                    r = await s.post(url, json={"run": run_id, "frames": [past]})
                    assert r.status == 422
                    assert "past the joint's limit" in (await r.json())["error"]
        finally:
            await server.close()

    asyncio.run(go())


def test_a_scene_is_named_without_either_ending() -> None:
    assert scene_name_of("lineup.scene.json") == "lineup"
    assert scene_name_of("lineup.scene.usda") == "lineup"
    assert scene_name_of("lineup") == "lineup"


# ── geumul new ────────────────────────────────────────────────────────────────


def test_new_starts_a_usd_scene(project: Path, geumul) -> None:
    code, out, err = geumul("new", "desk")
    assert code == 0, err
    assert json.loads(out)["path"] == str(project / "scenes/desk.scene.usda")
    assert (project / "scenes/desk/base.usda").exists()
    assert not (project / "scenes/desk.scene.json").exists()
    raw = usd.read(project / "scenes/desk.scene.usda")
    assert raw["objects"]["cube"]["build"] == {"primitive": "box", "size": "20cm"}
    assert list(raw["lights"]) == ["key"]
    assert geumul("inspect", "desk")[0] == 0


def test_new_refuses_a_name_a_json_or_usd_scene_has(project: Path, geumul) -> None:
    (project / "scenes").mkdir()
    (project / "scenes/old.scene.json").write_text('{"geumul": 1}')
    code, _, err = geumul("new", "old")
    assert code != 0 and "scenes/old.scene.json already exists" in err
    assert geumul("new", "desk")[0] == 0
    code, _, err = geumul("new", "desk")
    assert code != 0 and "scenes/desk.scene.usda already exists" in err


def test_new_from_a_robot_starts_a_usd_scene(project: Path, arm: Path, geumul) -> None:
    code, _, err = geumul("new", "cell", "--from", URDF)
    assert code == 0, err
    assert usd.read(project / "scenes/cell.scene.usda")["objects"]["arm"]["source"] == URDF
    assert geumul("inspect", "cell")[0] == 0


def test_a_renamed_shot_or_variant_keeps_its_place(project: Path, lineup: Path) -> None:
    ref = find_scenes(project)[0]
    shot = {"duration": 4, "tracks": {"camera.at": [{"t": 0, "value": [2, 1.5, 3]}, {"t": 4, "value": [-2, 1.5, 3]}]}}  # fmt: skip
    write_scene(project, ref, [Edit(["shots", "orbit"], shot), Edit(["shots", "push"], shot)], "t")
    shots = usd.read(lineup)["shots"]
    write_scene(project, ref, [Edit(["shots"], renamed(shots, "orbit", "circle"))], "t")
    assert list(usd.read(lineup)["shots"]) == ["circle", "push"]
    variants = usd.read(lineup)["variants"]
    assert list(variants) == ["red", "night", "no-arm"]
    write_scene(project, ref, [Edit(["variants"], renamed(variants, "night", "dusk"))], "t")
    after = usd.read(lineup)
    assert list(after["variants"]) == ["red", "dusk", "no-arm"]
    assert after["variants"]["dusk"] == variants["night"]


def test_a_usd_scene_by_its_path_is_a_scene_not_a_model(
    project: Path, lineup: Path, geumul
) -> None:
    code, out, err = geumul("--json", "inspect", "scenes/lineup.scene.usda")
    assert code == 0, err
    data = json.loads(out)
    assert data["kind"] == "scene"
    assert data == json.loads(geumul("--json", "inspect", "lineup")[1])
