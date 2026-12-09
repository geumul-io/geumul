# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""Robots (#110): a URDF read, its joints set from a scene and checked against
their limits, its links posed, and the commands that take one."""

from __future__ import annotations

import json
import math
import os
import shutil
from pathlib import Path

import pytest

from conftest import Run
from geumul.scene.files import file_entry, load_scene, pushed_file, resolve_scene
from geumul.scene.gltf import transform_point
from geumul.scene.robot import (
    RobotError,
    joint_value,
    link_poses,
    mesh_path,
    parse_urdf,
    read_robot,
    robot_file,
)

ARM = Path(__file__).parent / "fixtures" / "robot" / "arm_description"
URDF = "arm_description/urdf/arm.urdf"


@pytest.fixture
def arm(project: Path) -> Path:
    shutil.copytree(ARM, project / "arm_description")
    return project / URDF


def scene(project: Path, objects: dict, units: str = "cm") -> None:
    (project / "scenes").mkdir(exist_ok=True)
    (project / "scenes" / "arm.scene.json").write_text(
        json.dumps(
            {
                "geumul": 1,
                "units": units,
                "objects": objects,
                "lights": {},
                "environment": {"hdri": "studio"},
            }
        )
    )


def near(a: list[float], b: list[float]) -> bool:
    return all(math.isclose(x, y, abs_tol=1e-6) for x, y in zip(a, b, strict=True))


def test_the_arm_reads_as_links_and_joints(arm: Path) -> None:
    r = read_robot(arm)
    assert r.name == "arm" and r.root == "base_link"
    assert [j.name for j in r.movable] == ["shoulder", "elbow", "slide", "wrist", "grip"]
    assert r.tips == ["finger_left", "finger_right", "tcp"]
    assert r.meshes == ["package://arm_description/meshes/base.stl"]
    assert r.joints["grip_mirror"].mimic == ("grip", -1.0, 0.0)
    assert r.joints["wrist"].lower is None


def test_links_pose_up_the_scenes_y(arm: Path) -> None:
    """URDF is z-up; the robot stands up y. Shoulder 90° then elbow 90° points the forearm along URDF's +y."""
    r = read_robot(arm)
    at_rest = link_poses(r, {})
    assert near(transform_point(at_rest["tcp"], [0, 0, 0]), [0, 0.89, 0])
    bent = link_poses(r, {"shoulder": math.pi / 2, "elbow": math.pi / 2})
    # URDF (0, 0.39, 0.5) is geumul's (0, 0.5, -0.39)
    assert near(transform_point(bent["tcp"], [0, 0, 0]), [0, 0.5, -0.39])
    slid = link_poses(r, {"slide": 0.1})
    assert near(transform_point(slid["tcp"], [0, 0, 0]), [0, 0.99, 0])


def test_joint_values_take_degrees_radians_and_lengths(arm: Path) -> None:
    r = read_robot(arm)
    assert joint_value(r, URDF, "shoulder", 45, "cm") == pytest.approx(math.pi / 4)
    assert joint_value(r, URDF, "shoulder", "0.4rad", "cm") == pytest.approx(0.4)
    assert joint_value(r, URDF, "shoulder", "-30deg", "cm") == pytest.approx(-math.pi / 6)
    assert joint_value(r, URDF, "slide", 5, "cm") == pytest.approx(0.05)
    assert joint_value(r, URDF, "slide", "0.08m", "cm") == pytest.approx(0.08)
    assert joint_value(r, URDF, "wrist", 720, "cm") == pytest.approx(4 * math.pi)


def test_a_bad_joint_value_says_what_is_wrong(arm: Path) -> None:
    r = read_robot(arm)
    assert (
        joint_value(r, URDF, "shoulder", 120, "cm") == "120° is past the joint's limit, -90° to 90°"
    )
    assert (
        joint_value(r, URDF, "slide", "50cm", "cm") == "50 cm is past the joint's limit, 0 to 10 cm"
    )
    assert joint_value(r, URDF, "slide", 0.5, "m") == "0.5 m is past the joint's limit, 0 to 0.1 m"
    assert joint_value(r, URDF, "wrist2", 0, "cm") == (
        'no joint "wrist2" in arm_description/urdf/arm.urdf; it has shoulder, elbow, slide, wrist, grip'
    )
    assert joint_value(r, URDF, "tool_point", 0, "cm") == "is a fixed joint; it doesn't move"
    assert joint_value(r, URDF, "grip_mirror", 0, "cm") == "follows grip; set that one"
    assert joint_value(r, URDF, "shoulder", "0.4", "cm") == (
        'must be an angle: a number of degrees, or a string such as "0.4rad"'
    )
    assert "isn't a length" in str(joint_value(r, URDF, "slide", "far", "cm"))


def test_a_joint_left_out_rests_at_0_or_its_nearest_limit() -> None:
    r = parse_urdf(
        """<robot name="r"><link name="a"/><link name="b"/>
        <joint name="lift" type="prismatic"><parent link="a"/><child link="b"/>
        <limit lower="0.2" upper="0.5"/></joint></robot>"""
    )
    assert r.joints["lift"].rest == 0.2
    assert near(transform_point(link_poses(r, {})["b"], [0, 0, 0]), [0.2, 0, 0])


@pytest.mark.parametrize(
    ("text", "message"),
    [
        ("<robot", "line 1, column 1: isn't well-formed XML"),
        ("<mujoco/>", "the top element is <mujoco>, not <robot> (URDF)"),
        ('<robot name="r"/>', "it has no links"),
        (
            '<robot name="r"><link name="a"/><link name="b"/></robot>',
            "it has 2 root links (a, b); a robot has one",
        ),
        (
            '<robot name="r"><link name="a"/><link name="b"/><joint name="j" type="revolute">'
            '<parent link="a"/><child link="b"/></joint></robot>',
            "joint j is revolute and needs a <limit>",
        ),
        (
            '<robot name="r"><link name="a"/><joint name="j" type="fixed">'
            '<parent link="a"/><child link="c"/></joint></robot>',
            'joint j names a link "c" the file doesn\'t have',
        ),
    ],
)
def test_a_file_that_isnt_a_robot_says_why(text: str, message: str) -> None:
    with pytest.raises(RobotError) as e:
        parse_urdf(text)
    assert str(e.value) == message


def test_meshes_are_found_inside_the_project_only(project: Path, arm: Path, tmp_path: Path) -> None:
    assert mesh_path(project, arm, "package://arm_description/meshes/base.stl") == (
        project / "arm_description/meshes/base.stl"
    )
    assert (
        mesh_path(project, arm, "../meshes/base.stl") == project / "arm_description/meshes/base.stl"
    )
    assert mesh_path(project, arm, "package://gripper/meshes/finger.stl") == (
        'package://gripper/meshes/finger.stl: no package "gripper" in the project holds meshes/finger.stl'
    )
    # a package beside the project isn't looked in
    (tmp_path / "gripper" / "meshes").mkdir(parents=True)
    (tmp_path / "gripper" / "meshes" / "finger.stl").write_bytes(b"solid x\nendsolid x\n")
    assert "no package" in str(mesh_path(project, arm, "package://gripper/meshes/finger.stl"))
    assert mesh_path(project, arm, "../../../gripper/meshes/finger.stl") == (
        "../../../gripper/meshes/finger.stl: it's outside the project"
    )
    assert "inside the project" in str(mesh_path(project, arm, "/etc/x.stl"))
    assert "inside the project" in str(mesh_path(project, arm, "file:///etc/x.stl"))


def test_a_scene_checks_joints_against_the_robot(project: Path, arm: Path, geumul: Run) -> None:
    scene(
        project,
        {
            "robot": {
                "source": URDF,
                "joints": {"shoulder": 120, "elbow": "0.5rad", "tool_point": 0},
            }
        },
    )
    code, out, err = geumul("inspect", "arm")
    assert code == 2
    assert [x for x in err.splitlines() if "error" in x] == [
        "[geumul] error: scenes/arm.scene.json objects.robot.joints.shoulder: 120° is past the joint's limit, -90° to 90°",
        "[geumul] error: scenes/arm.scene.json objects.robot.joints.tool_point: is a fixed joint; it doesn't move",
    ]


def test_set_refuses_a_value_past_a_limit_and_takes_one_within(
    project: Path, arm: Path, geumul: Run
) -> None:
    scene(project, {"robot": {"source": URDF}})
    before = (project / "scenes/arm.scene.json").read_text()
    code, _, err = geumul("set", "arm", "objects.robot.joints.shoulder=100", "--port", "1")
    assert code != 0
    assert "objects.robot.joints.shoulder: 100° is past the joint's limit, -90° to 90°" in err
    assert (project / "scenes/arm.scene.json").read_text() == before
    code, _, err = geumul("set", "arm", "objects.robot.joints.shoulder=40", "--port", "1")
    assert code == 0, err
    # the JSON scene's first change made it USD
    from geumul.scene import usd

    assert usd.read(project / "scenes/arm.scene.usda")["objects"]["robot"]["joints"] == {
        "shoulder": 40
    }


def test_only_a_robot_has_joints(project: Path, geumul: Run) -> None:
    (project / "chair.glb").write_bytes(b"")
    scene(project, {"chair": {"source": "chair.glb", "joints": {"a": 1}}})
    code, _, err = geumul("inspect", "arm")
    assert code == 2
    assert (
        "objects.chair.joints: only a robot has joints: its source must be a .urdf or a MuJoCo .xml file"
        in err
    )


def test_a_robot_that_wont_read_is_an_error_on_its_source(project: Path, geumul: Run) -> None:
    (project / "bad.urdf").write_text("<robot")
    scene(project, {"robot": {"source": "bad.urdf"}})
    code, _, err = geumul("inspect", "arm")
    assert code == 2
    assert (
        "objects.robot.source: couldn't read it as a robot: line 1, column 1: isn't well-formed XML"
        in err
    )


def test_a_missing_mesh_is_a_warning(project: Path, arm: Path, geumul: Run) -> None:
    (project / "arm_description/meshes/base.stl").unlink()
    scene(project, {"robot": {"source": URDF}})
    code, out, _ = geumul("inspect", "arm")
    assert code == 0
    assert (
        "objects.robot.source: mesh package://arm_description/meshes/base.stl: "
        'no package "arm_description" in the project holds meshes/base.stl; that link isn\'t drawn'
    ) in json.loads(out)["warnings"]


def test_inspect_a_robot(project: Path, arm: Path, geumul: Run) -> None:
    code, out, _ = geumul("inspect", URDF)
    assert code == 0
    data = json.loads(out)
    assert (data["kind"], data["file"], data["name"]) == (
        "robot",
        "arm_description/urdf/arm.urdf",
        "arm",
    )
    assert data["size"] == pytest.approx([0.2, 0.89, 0.2], abs=5e-5)
    assert (data["triangles"], len(data["links"]), len(data["joints"])) == (1908, 8, 7)
    assert sum("value" in j and "mimic" not in j for j in data["joints"]) == 5  # move
    assert len(data["meshes"]) == 1
    joints = {j["name"]: j for j in data["joints"]}
    shoulder = joints["shoulder"]
    assert shoulder["type"] == "revolute" and shoulder["value"] == 0
    assert shoulder["limits"] == pytest.approx([-90, 90]) and shoulder["axis"] == [0, 0, 1]
    mirror = joints["grip_mirror"]
    assert mirror["type"] == "revolute" and mirror["value"] == 0
    assert mirror["limits"] == pytest.approx([-28.65, 0], abs=5e-3)
    assert mirror["mimic"]["joint"] == "grip"
    tcp = next(t for t in data["ends"] if t["link"] == "tcp")
    assert tcp["rotate"] == pytest.approx([-90, 0, 0], abs=0.05)
    assert near(next(t for t in data["ends"] if t["link"] == "tcp")["at"], [0, 0.89, 0])


def test_inspect_a_scene_gives_the_pose(project: Path, arm: Path, geumul: Run) -> None:
    scene(
        project,
        {"robot": {"source": URDF, "at": [10, 0, 0], "joints": {"shoulder": 90, "elbow": 90}}},
    )
    code, out, _ = geumul("inspect", "arm")
    assert code == 0, out
    robot = json.loads(out)["objects"][0]
    assert next(j for j in robot["joints"] if j["name"] == "elbow")["value"] == pytest.approx(90)
    tcp = next(t for t in robot["ends"] if t["link"] == "tcp")
    assert near(tcp["at"], [0.1, 0.5, -0.39])
    assert tcp["rotate"] == pytest.approx([-180, 0, 90], abs=0.05)


def test_new_from_a_robot(project: Path, arm: Path, geumul: Run) -> None:
    code, _, err = geumul("new", "cell", "--from", URDF)
    assert code == 0, err
    from geumul.scene import usd

    assert usd.read(project / "scenes/cell.scene.usda")["objects"]["arm"]["source"] == URDF
    assert geumul("inspect", "cell")[0] == 0


def test_the_page_gets_a_robots_mesh_urls(project: Path, arm: Path) -> None:
    scene(project, {"robot": {"source": URDF}})
    ref = resolve_scene(project, "arm")
    assert ref is not None
    loaded = load_scene(project, ref)
    f = next(f for f in loaded.files if f["ref"] == URDF)
    stl = project / "arm_description/meshes/base.stl"
    assert f["meshes"] == {"package://arm_description/meshes/base.stl": stl}
    # a mesh newer than the .urdf makes the robot's mtime, so changing it reloads the robot
    os.utime(stl, (os.stat(arm).st_mtime + 60,) * 2)
    assert file_entry(project, URDF, arm)["mtime"] > f["mtime"]
    pushed = pushed_file("proj", project, f)
    assert pushed["url"] == "/api/projects/proj/files/arm_description/urdf/arm.urdf"
    assert pushed["meshes"] == {
        "package://arm_description/meshes/base.stl": "/api/projects/proj/files/arm_description/meshes/base.stl"
    }
    assert robot_file(project, arm).warnings == []


def test_a_robots_card_picture_is_drawn_again_when_a_mesh_changes(
    project: Path, geumul: Run
) -> None:
    """The Library's card (server/assets.py robot_look): a robot has a picture while its file on
    disk is its newest version, keyed by it and its meshes; anything else that's .xml has none."""
    from geumul.assets.store import AssetStore
    from geumul.server.assets import robot_look

    shutil.copytree(ARM, project / "arm_description")
    (project / "notes.xml").write_text("<notes/>")
    assert geumul("add", URDF, "arm_description/arm.xml", "notes.xml")[0] == 0
    rows = {r["path"]: r for r in AssetStore(project).listing()}
    first = robot_look(project, rows[URDF])
    assert first and robot_look(project, rows["arm_description/arm.xml"])
    assert robot_look(project, rows["notes.xml"]) is None
    assert robot_look(project, rows[URDF]) == first
    mesh = project / "arm_description/meshes/base.stl"
    mesh.write_bytes(mesh.read_bytes() + b"\0")
    assert robot_look(project, rows[URDF]) not in (None, first)
    # the file on disk isn't the newest version: no picture
    (project / URDF).write_text((project / URDF).read_text() + "\n<!-- edited -->\n")
    rows = {r["path"]: r for r in AssetStore(project).listing()}
    assert robot_look(project, rows[URDF]) is None


def test_inspect_says_a_robots_format(project: Path, arm: Path, geumul: Run) -> None:
    code, out, err = geumul("inspect", URDF)
    assert code == 0, err
    data = json.loads(out)
    assert (data["kind"], data["format"]) == ("robot", "URDF")
