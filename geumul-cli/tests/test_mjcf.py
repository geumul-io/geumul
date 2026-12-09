# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""MuJoCo models (#110, part 2): an MJCF read as the same Robot a URDF makes,
posed the way MuJoCo poses it, and written as the URDF the studio draws."""

from __future__ import annotations

import json
import math
import shutil
import xml.etree.ElementTree as ET
from pathlib import Path

import pytest

from conftest import Run
from geumul.scene.gltf import transform_point
from geumul.scene.mjcf import parse_mjcf
from geumul.scene.robot import (
    RobotError,
    joint_value,
    link_poses,
    parse_urdf,
    read_robot,
    robot_file,
    to_urdf,
)

ARM = Path(__file__).parent / "fixtures" / "robot" / "arm_description"
MJCF = "arm_description/arm.xml"


@pytest.fixture
def arm(project: Path) -> Path:
    shutil.copytree(ARM, project / "arm_description")
    return project / MJCF


def at(frames: dict, link: str) -> list[float]:
    return transform_point(frames[link], [0, 0, 0])


def near(a: list[float], b: list[float]) -> bool:
    return all(math.isclose(x, y, abs_tol=1e-6) for x, y in zip(a, b, strict=True))


def model(body: str, compiler: str = "") -> str:
    return f"<mujoco model='m'>{compiler}<worldbody>{body}</worldbody></mujoco>"


def test_the_mjcf_arm_poses_as_the_urdf_one_does(arm: Path) -> None:
    mj = read_robot(arm)
    ur = read_robot(ARM / "urdf" / "arm.urdf")
    assert mj.kind == "MJCF" and mj.name == "arm" and mj.root == "world"
    assert [j.name for j in mj.movable] == ["shoulder", "elbow", "slide", "wrist"]
    assert mj.joints["wrist"].type == "continuous"
    assert mj.joints["elbow"].upper == pytest.approx(2, abs=1e-6)
    for values in ({}, {"shoulder": 0.7, "elbow": -1.1, "slide": 0.08, "wrist": 2.5}):
        a, b = link_poses(mj, values), link_poses(ur, values)
        for link in ("upper_link", "fore_link", "tool_link", "hand", "tcp"):
            assert near(a[link], b[link]), link


def test_drawn_geoms_and_their_meshes(arm: Path, project: Path) -> None:
    r = read_robot(arm)
    # the collision box (group 3) isn't drawn
    assert [(v.link, v.kind) for v in r.visuals] == [
        ("base_link", "mesh"),
        ("upper_link", "capsule"),
        ("fore_link", "box"),
        ("tool_link", "sphere"),
    ]
    capsule = r.visuals[1]
    assert capsule.dims == pytest.approx([0.03, 0.4]) and capsule.xyz == pytest.approx([0, 0, 0.2])
    assert capsule.rgba == [0.6, 0.62, 0.65, 1]  # its material's
    assert r.visuals[2].dims == pytest.approx([0.05, 0.05, 0.3]) and r.visuals[2].rgba == [
        0.8,
        0.8,
        0.8,
        1,
    ]
    # meshdir is from the model's folder
    assert r.meshes == ["meshes/base.stl"]
    assert robot_file(project, arm).meshes == {
        "meshes/base.stl": project / "arm_description/meshes/base.stl"
    }


def test_a_joint_turns_about_its_pos() -> None:
    """A hinge halfway down its body: the body's origin swings round the hinge, not round itself."""
    r = parse_mjcf(
        model("<body name='b' pos='0 0 1'><joint name='j' pos='0 0 -0.5' axis='0 1 0'/></body>")
    )
    assert near(
        at(link_poses(r, {}), "b"), [0, 0.5, 0]
    )  # the link sits at the hinge: z 0.5, stood up y
    turned = link_poses(r, {"j": math.pi / 2})
    # the body's own origin, 0.5 above the hinge, now 0.5 along x: stood up, (0.5, 0.5, 0)
    origin = transform_point(turned["b"], [0, 0, 0.5])
    assert near(origin, [0.5, 0.5, 0])


def test_two_joints_in_one_body_turn_in_turn() -> None:
    r = parse_mjcf(
        model(
            "<body name='b'><joint name='yaw' axis='0 0 1'/><joint name='pitch' axis='0 1 0'/><body name='tip' pos='1 0 0'/></body>"
        )
    )
    assert [j.name for j in r.movable] == ["yaw", "pitch"]
    assert "b/1" in r.links
    tip = at(link_poses(r, {"yaw": math.pi / 2}), "tip")
    assert near(tip, [0, 0, -1])  # URDF (0, 1, 0) stood up
    tip = at(link_poses(r, {"yaw": math.pi / 2, "pitch": math.pi / 2}), "tip")
    assert near(tip, [0, -1, 0])  # +90° about y turns x down: URDF (0, 0, -1)


@pytest.mark.parametrize(
    ("attrs", "compiler"),
    [
        ("quat='0.7071068 0 0 0.7071068'", ""),
        ("euler='0 0 90'", ""),
        ("euler='0 0 1.5707963'", "<compiler angle='radian'/>"),
        ("axisangle='0 0 1 90'", ""),
        ("xyaxes='0 1 0 -1 0 0'", ""),
        ("euler='90 0 0'", "<compiler eulerseq='zyx'/>"),
    ],
)
def test_every_way_mjcf_writes_a_quarter_turn_about_z(attrs: str, compiler: str) -> None:
    r = parse_mjcf(model(f"<body name='b' {attrs}><body name='tip' pos='1 0 0'/></body>", compiler))
    assert near(at(link_poses(r, {}), "tip"), [0, 0, -1])


def test_ranges_follow_the_compilers_angle() -> None:
    deg = parse_mjcf(model("<body name='b'><joint name='j' range='-45 45'/></body>"))
    rad = parse_mjcf(
        model(
            "<body name='b'><joint name='j' range='-0.5 0.5'/></body>", "<compiler angle='radian'/>"
        )
    )
    assert deg.joints["j"].upper == pytest.approx(math.pi / 4)
    assert rad.joints["j"].upper == pytest.approx(0.5)
    free = parse_mjcf(model("<body name='b'><joint name='j' type='slide'/></body>"))
    assert free.joints["j"].lower is None
    assert joint_value(free, "m.xml", "j", 3, "m") == pytest.approx(3)
    off = parse_mjcf(
        model("<body name='b'><joint name='j' range='-45 45' limited='false'/></body>")
    )
    assert off.joints["j"].type == "continuous"


def test_what_isnt_drawn_or_set_is_said() -> None:
    r = parse_mjcf(
        "<mujoco><include file='x.xml'/><equality><joint joint1='a' joint2='b'/></equality>"
        "<worldbody><geom type='plane' size='0 0 1'/><body name='b'><freejoint/>"
        "<geom type='mesh' mesh='nope'/><geom type='hfield'/></body></worldbody></mujoco>"
    )
    assert r.warnings == [
        "<include> isn't read by Geumul yet; what it adds isn't drawn",
        "equality constraints aren't read by Geumul yet; a joint that follows another moves on its own",
        "geom in world is a plane with no size (endless); it isn't drawn",
        "geom in b draws a mesh \"nope\" the file's <asset> doesn't have",
        "geom in b is a hfield, which Geumul doesn't draw yet",
        "joint b is a free joint; Geumul draws it at rest and can't set it",
    ]
    assert joint_value(r, "m.xml", "b", 0, "m") == "is a floating joint; Geumul can't set those yet"


@pytest.mark.parametrize(
    ("text", "message"),
    [
        ("<robot name='r'/>", "it has no links"),
        ("<scene/>", "the top element is <scene>, not <mujoco> (MJCF) or <robot> (URDF)"),
        ("<mujoco/>", "it has no <worldbody>"),
        (model("<body name='a'/><body name='a'/>"), "two bodies are named a"),
        (model("<body name='a' pos='1 x 2'/>"), "body a's pos \"1 x 2\" isn't numbers"),
        (model("<body name='a'><joint range='1 -1'/></body>"), "joint a's range goes down: 1 -1"),
    ],
)
def test_a_model_that_wont_read_says_why(tmp_path: Path, text: str, message: str) -> None:
    f = tmp_path / "m.xml"
    f.write_text(text)
    if text.startswith("<robot"):
        # a URDF in a .xml is read as MJCF: its top element says it isn't one
        message = "the top element is <robot>, not <mujoco> (MJCF) or <robot> (URDF)"
    with pytest.raises(RobotError) as e:
        read_robot(f)
    assert str(e.value) == message


def test_to_urdf_reads_back_as_the_same_robot(arm: Path) -> None:
    r = read_robot(arm)
    text = to_urdf(r)
    ET.fromstring(text)
    back = parse_urdf(text)
    assert [j.name for j in back.movable] == [j.name for j in r.movable]
    values = {"shoulder": 0.4, "elbow": 1.0, "slide": 0.05, "wrist": -3}
    a, b = link_poses(r, values), link_poses(back, values)
    for link in r.links:
        assert near(a[link], b[link]), link
    # a capsule is a cylinder with a sphere at each end; colors ride along
    assert text.count("<cylinder") == 1 and text.count("<sphere") == 3
    assert '<material name="geumul:mjcf"><color rgba="0.6 0.62 0.65 1.0"/></material>' in text
    assert '<mesh filename="meshes/base.stl" scale="1.0 1.0 1.0"/>' in text
    ellipsoid = to_urdf(
        parse_mjcf(model("<body name='b'><geom type='ellipsoid' size='0.1 0.2 0.3'/></body>"))
    )
    assert '<mesh filename="geumul:sphere" scale="0.1 0.2 0.3"/>' in ellipsoid


def test_a_scene_sets_an_mjcf_robots_joints(project: Path, arm: Path, geumul: Run) -> None:
    (project / "scenes").mkdir()
    (project / "scenes/cell.scene.json").write_text(
        json.dumps(
            {
                "geumul": 1,
                "units": "cm",
                "objects": {"arm": {"source": MJCF, "joints": {"shoulder": 90, "elbow": 90}}},
                "lights": {},
                "environment": {"hdri": "studio"},
            }
        )
    )
    code, out, err = geumul("inspect", "cell")
    assert code == 0, err
    (arm_object,) = json.loads(out)["objects"]
    tcp = next(t for t in arm_object["ends"] if t["link"] == "tcp")
    assert tcp["at"] == pytest.approx([0, 0.5, -0.39], abs=5e-5)
    assert tcp["rotate"] == pytest.approx([-180, 0, 90], abs=0.05)
    code, _, err = geumul("set", "cell", "objects.arm.joints.shoulder=100", "--port", "1")
    assert (
        code != 0
        and "objects.arm.joints.shoulder: 100° is past the joint's limit, -90° to 90°" in err
    )
    code, _, err = geumul("set", "cell", "objects.arm.joints.base_link/fixed=0", "--port", "1")
    assert code != 0 and 'no joint "base_link/fixed" in arm_description/arm.xml' in err


def test_new_from_an_mjcf_model(project: Path, arm: Path, geumul: Run) -> None:
    code, _, err = geumul("new", "cell", "--from", MJCF)
    assert code == 0, err
    from geumul.scene import usd

    raw = usd.read(project / "scenes/cell.scene.usda")
    assert [o["source"] for o in raw["objects"].values()] == ["arm_description/arm.xml"]
