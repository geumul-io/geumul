# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""Robots: a URDF read as its links and joints, a scene's joint values checked
against the joints' limits, and the links posed by those values (forward
kinematics). The studio and ``render`` draw the same robot with urdf-loader
(web/src/studio/robot.ts); this side checks and reports.

URDF is z-up, as ROS is; geumul is y-up, as glTF is. A robot's root link is
turned -90° about x, so its z points up the scene's y, as the studio turns it.
Inside a robot every length is in metres and every angle in radians, as the
file writes them; a scene's joint values are converted on the way in.
"""

from __future__ import annotations

import math
import os
import re
import xml.etree.ElementTree as ET
from collections.abc import Callable
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from geumul.js import fixed, js_str
from geumul.scene.gltf import Mat4, compose, multiply
from geumul.scene.units import LENGTH_UNITS, is_finite, is_length_unit, to_metres
from geumul.scene.validate import ROBOT_KINDS

#: Joints a scene can set, and the ones it can't.
MOVING = ("revolute", "continuous", "prismatic")

_NUM = r"-?(?:[0-9]+\.?[0-9]*|\.[0-9]+)(?:e[+-]?[0-9]+)?"
_ANGLE = re.compile(rf"\s*({_NUM})\s*(deg|°|rad)\s*", re.I | re.ASCII)

#: A turn of -90° about x: URDF's z-up into geumul's y-up.
Z_UP = compose([0, 0, 0], [-math.sqrt(0.5), 0, 0, math.sqrt(0.5)], [1, 1, 1])


def is_robot(path: str) -> bool:
    return path.lower().endswith(ROBOT_KINDS)


@dataclass
class Joint:
    name: str
    type: str
    parent: str
    child: str
    xyz: list[float] = field(default_factory=lambda: [0.0, 0.0, 0.0])
    rpy: list[float] = field(default_factory=lambda: [0.0, 0.0, 0.0])
    axis: list[float] = field(default_factory=lambda: [1.0, 0.0, 0.0])
    #: Radians for revolute joints, metres for prismatic ones; None when it has none (continuous).
    lower: float | None = None
    upper: float | None = None
    #: The joint this one follows, and how: value = multiplier × theirs + offset.
    mimic: tuple[str, float, float] | None = None
    #: Made by geumul, not written in the file: MJCF's body with no joint, fixed to its parent. Not listed.
    implied: bool = False

    @property
    def angular(self) -> bool:
        return self.type in ("revolute", "continuous")

    @property
    def rest(self) -> float:
        """Where it sits when a scene doesn't set it: 0, or the nearest limit when 0 is outside them."""
        v = 0.0
        if self.lower is not None and v < self.lower:
            v = self.lower
        if self.upper is not None and v > self.upper:
            v = self.upper
        return v


@dataclass
class Visual:
    link: str
    xyz: list[float]
    rpy: list[float]
    #: box, cylinder, sphere or mesh; from MJCF also capsule and ellipsoid
    kind: str
    #: box: size; cylinder, capsule: radius, length; sphere: radius; ellipsoid: radii; mesh: scale
    dims: list[float]
    filename: str = ""
    #: Its color, red green blue alpha 0-1, when the file gives one (MJCF)
    rgba: list[float] | None = None


@dataclass
class Robot:
    name: str
    links: list[str]
    #: In file order.
    joints: dict[str, Joint]
    root: str
    #: Mesh files the links draw, as written in the file.
    meshes: list[str]
    visuals: list[Visual] = field(default_factory=list)
    warnings: list[str] = field(default_factory=list)
    #: The file it came from: URDF, or MJCF (MuJoCo; scene/mjcf.py)
    kind: str = "URDF"

    @property
    def movable(self) -> list[Joint]:
        return [j for j in self.joints.values() if j.type in MOVING and not j.mimic]

    @property
    def tips(self) -> list[str]:
        """The end links: the ones no joint hangs from."""
        parents = {j.parent for j in self.joints.values()}
        return [name for name in self.links if name not in parents]


class RobotError(Exception):
    """A robot file geumul can't read; the message says why, in a line."""


def _floats(text: str | None, n: int, default: list[float], what: str) -> list[float]:
    if text is None:
        return list(default)
    try:
        out = [float(x) for x in text.split()]
    except ValueError:
        raise RobotError(f'{what} "{text}" isn\'t {n} numbers') from None
    if len(out) != n or not all(math.isfinite(x) for x in out):
        raise RobotError(f'{what} "{text}" isn\'t {n} numbers')
    return out


def _float(text: str | None, what: str) -> float | None:
    if text is None:
        return None
    try:
        v = float(text)
    except ValueError:
        raise RobotError(f'{what} "{text}" isn\'t a number') from None
    if not math.isfinite(v):
        raise RobotError(f'{what} "{text}" isn\'t a number')
    return v


def parse_urdf(text: str | bytes) -> Robot:
    try:
        root = ET.fromstring(text)
    except ET.ParseError as e:
        line, col = e.position
        raise RobotError(f"line {line}, column {col + 1}: isn't well-formed XML") from None
    if root.tag != "robot":
        raise RobotError(f"the top element is <{root.tag}>, not <robot> (URDF)")
    links = [str(link.get("name")) for link in root.findall("link") if link.get("name")]
    if not links:
        raise RobotError("it has no links")
    meshes: list[str] = []
    visuals: list[Visual] = []
    for link in root.findall("link"):
        for vis in link.findall("visual"):
            visuals += _visuals(str(link.get("name")), vis)
    for v in visuals:
        if v.kind == "mesh" and v.filename not in meshes:
            meshes.append(v.filename)
    joints: dict[str, Joint] = {}
    known = set(links)
    for el in root.findall("joint"):
        name = el.get("name")
        kind = el.get("type")
        parent = el.find("parent")
        child = el.find("child")
        if not name or not kind or parent is None or child is None:
            raise RobotError(
                f"joint {name or '(no name)'} needs a name, a type, a parent and a child"
            )
        what = f"joint {name}"
        j = Joint(name, kind, str(parent.get("link")), str(child.get("link")))
        for link in (j.parent, j.child):
            if link not in known:
                raise RobotError(f'{what} names a link "{link}" the file doesn\'t have')
        if (o := el.find("origin")) is not None:
            j.xyz = _floats(o.get("xyz"), 3, [0, 0, 0], f"{what}'s origin xyz")
            j.rpy = _floats(o.get("rpy"), 3, [0, 0, 0], f"{what}'s origin rpy")
        if (a := el.find("axis")) is not None:
            j.axis = _floats(a.get("xyz"), 3, [1, 0, 0], f"{what}'s axis")
            norm = math.hypot(*j.axis)
            if norm == 0:
                raise RobotError(f"{what}'s axis is 0 0 0")
            j.axis = [x / norm for x in j.axis]
        if kind in ("revolute", "prismatic"):
            lim = el.find("limit")
            if lim is None:
                raise RobotError(f"{what} is {kind} and needs a <limit>")
            j.lower = _float(lim.get("lower"), f"{what}'s lower limit") or 0.0
            j.upper = _float(lim.get("upper"), f"{what}'s upper limit") or 0.0
            if j.lower > j.upper:
                raise RobotError(f"{what}'s lower limit is above its upper limit")
        if (m := el.find("mimic")) is not None:
            j.mimic = (
                str(m.get("joint")),
                _float(m.get("multiplier"), f"{what}'s mimic multiplier") or 1.0,
                _float(m.get("offset"), f"{what}'s mimic offset") or 0.0,
            )
        if name in joints:
            raise RobotError(f"two joints are named {name}")
        joints[name] = j
    children = [j.child for j in joints.values()]
    roots = [link for link in links if link not in children]
    if len(roots) != 1:
        raise RobotError(
            "it has no root link"
            if not roots
            else f"it has {len(roots)} root links ({', '.join(roots)}); a robot has one"
        )
    if len(set(children)) != len(children):
        raise RobotError("a link hangs from two joints")
    warnings = []
    for j in joints.values():
        if j.mimic and j.mimic[0] not in joints:
            warnings.append(f'joint {j.name} mimics "{j.mimic[0]}", which the file doesn\'t have')
            j.mimic = None
        if j.type not in (*MOVING, "fixed"):
            warnings.append(f"joint {j.name} is {j.type}; Geumul draws it at rest and can't set it")
    return Robot(root.get("name") or "", links, joints, roots[0], meshes, visuals, warnings)


def _visuals(link: str, vis: ET.Element) -> list[Visual]:
    what = f"link {link}'s visual"
    xyz, rpy = [0.0, 0.0, 0.0], [0.0, 0.0, 0.0]
    if (o := vis.find("origin")) is not None:
        xyz = _floats(o.get("xyz"), 3, xyz, f"{what} origin xyz")
        rpy = _floats(o.get("rpy"), 3, rpy, f"{what} origin rpy")
    g = vis.find("geometry")
    shape = g[0] if g is not None and len(g) else None
    if shape is None:
        return []
    if shape.tag == "box":
        return [
            Visual(
                link, xyz, rpy, "box", _floats(shape.get("size"), 3, [0, 0, 0], f"{what} box size")
            )
        ]
    if shape.tag == "cylinder":
        r, h = (
            _float(shape.get("radius"), f"{what} radius"),
            _float(shape.get("length"), f"{what} length"),
        )
        return [Visual(link, xyz, rpy, "cylinder", [r or 0.0, h or 0.0])]
    if shape.tag == "sphere":
        return [
            Visual(link, xyz, rpy, "sphere", [_float(shape.get("radius"), f"{what} radius") or 0.0])
        ]
    if shape.tag == "mesh" and shape.get("filename"):
        scale = _floats(shape.get("scale"), 3, [1, 1, 1], f"{what} mesh scale")
        return [Visual(link, xyz, rpy, "mesh", scale, str(shape.get("filename")))]
    return []


_cache: dict[str, tuple[float, int, Robot | str]] = {}


def read_robot(file: Path | str) -> Robot:
    """A robot file, read once for each time it changes."""
    key = os.path.abspath(file)
    st = os.stat(key)
    hit = _cache.get(key)
    if hit and hit[0] == st.st_mtime and hit[1] == st.st_size:
        robot = hit[2]
    else:
        try:
            data = Path(key).read_bytes()
            if key.lower().endswith(".xml"):
                from geumul.scene.mjcf import parse_mjcf

                robot = parse_mjcf(data)
            else:
                robot = parse_urdf(data)
        except RobotError as e:
            robot = str(e)
        _cache[key] = (st.st_mtime, st.st_size, robot)
    if isinstance(robot, str):
        raise RobotError(robot)
    return robot


# ---- a robot in a project: its mesh files ----


@dataclass
class RobotFile:
    robot: Robot
    #: Each mesh as the file writes it, and where it is in the project.
    meshes: dict[str, Path]
    #: The meshes it can't find, a line each.
    warnings: list[str]


def mesh_path(root: Path, urdf: Path, filename: str) -> Path | str:
    """Where a mesh a URDF names lives, inside the project, or why it can't be found.
    ``package://name/rest`` is a folder called ``name`` at or above the URDF's
    (or one beside such a folder), never above the project's top."""
    from geumul.scene.files import inside

    if filename.startswith("package://"):
        pkg, _, rest = filename[len("package://") :].partition("/")
        d = urdf.parent
        while inside(root, d):
            for base in (d, d / pkg):
                if base.name == pkg and (base / rest).is_file() and inside(root, base / rest):
                    return base / rest
            if d == Path(root) or d.parent == d:
                break
            d = d.parent
        return f'{filename}: no package "{pkg}" in the project holds {rest}'
    if "://" in filename or os.path.isabs(filename):
        return f"{filename}: Geumul reads meshes inside the project, written from the model's folder or as package://"
    full = Path(os.path.abspath(urdf.parent / filename))
    if not inside(root, full):
        return f"{filename}: it's outside the project"
    if not full.is_file():
        return f"{filename}: no such file"
    return full


def robot_file(root: Path, file: Path) -> RobotFile:
    robot = read_robot(file)
    meshes: dict[str, Path] = {}
    warnings = list(robot.warnings)
    for m in robot.meshes:
        where = mesh_path(Path(root), Path(file), m)
        if isinstance(where, str):
            warnings.append(f"mesh {where}; that link isn't drawn")
        else:
            meshes[m] = where
    return RobotFile(robot, meshes, warnings)


# ---- a scene's joint values ----


def _deg(rad: float) -> str:
    return f"{js_str(fixed(math.degrees(rad), 2))}°"


def _len(metres: float, units: str) -> str:
    return (
        f"{js_str(fixed(metres / LENGTH_UNITS[units], 4))} {units}"
        if is_length_unit(units)
        else f"{js_str(fixed(metres, 4))} m"
    )


def shown(j: Joint, v: float, units: str = "m") -> str:
    """A joint value as a person reads it: degrees for a turning joint, the scene's unit for a sliding one."""
    return _deg(v) if j.angular else _len(v, units)


def limits(j: Joint, units: str = "m") -> str:
    """The joint's range: "-90° to 90°", or "any angle" ("any length" for a slide with none)."""
    if j.lower is None or j.upper is None:
        return "any angle" if j.angular else "any length"
    if j.angular:
        return f"{_deg(j.lower)[:-1]}° to {_deg(j.upper)}"
    unit = units if is_length_unit(units) else "m"
    return f"{_len(j.lower, unit).split()[0]} to {_len(j.upper, unit)}"


def joint_value(robot: Robot, file: str, name: str, raw: Any, units: str) -> float | str:
    """A scene's value for one joint, in the robot's own units (radians or metres),
    or a message saying what is wrong with it."""
    j = robot.joints.get(name)
    if j is None or j.implied:
        names = ", ".join(x.name for x in robot.movable) or "none that move"
        return f'no joint "{name}" in {file}; it has {names}'
    if j.type == "fixed":
        return "is a fixed joint; it doesn't move"
    if j.type not in MOVING:
        return f"is a {j.type} joint; Geumul can't set those yet"
    if j.mimic:
        return f"follows {j.mimic[0]}; set that one"
    if j.angular:
        if is_finite(raw):
            v = math.radians(raw)
        elif isinstance(raw, str) and (m := _ANGLE.fullmatch(raw)):
            v = float(m[1]) if m[2].lower() == "rad" else math.radians(float(m[1]))
        else:
            return 'must be an angle: a number of degrees, or a string such as "0.4rad"'
    else:
        m = to_metres(raw, units)
        if isinstance(m, str):
            return m
        v = m
    if j.lower is not None and j.upper is not None:
        # files round their limits (1.5708 for 90°): a value within a millionth of one is at it
        eps = 1e-6
        if v < j.lower - eps or v > j.upper + eps:
            return f"{shown(j, v, units)} is past the joint's limit, {limits(j, units)}"
        v = min(max(v, j.lower), j.upper)
    return v


def pose_values(robot: Robot, values: dict[str, float]) -> dict[str, float]:
    """Every joint's value: the ones given, the rest at rest, and mimics following theirs."""
    out = {name: values.get(name, j.rest) for name, j in robot.joints.items()}
    for name, j in robot.joints.items():
        if j.mimic:
            out[name] = j.mimic[1] * out.get(j.mimic[0], 0.0) + j.mimic[2]
    return out


# ---- forward kinematics ----


def _quat_axis(axis: list[float], angle: float) -> list[float]:
    s = math.sin(angle / 2)
    return [axis[0] * s, axis[1] * s, axis[2] * s, math.cos(angle / 2)]


def _quat_rpy(rpy: list[float]) -> list[float]:
    """URDF's roll, pitch, yaw: about the fixed x, then y, then z."""
    r, p, y = (a / 2 for a in rpy)
    cr, sr, cp, sp, cy, sy = (
        math.cos(r),
        math.sin(r),
        math.cos(p),
        math.sin(p),
        math.cos(y),
        math.sin(y),
    )
    return [
        sr * cp * cy - cr * sp * sy,
        cr * sp * cy + sr * cp * sy,
        cr * cp * sy - sr * sp * cy,
        cr * cp * cy + sr * sp * sy,
    ]


def link_poses(robot: Robot, values: dict[str, float], base: Mat4 = Z_UP) -> dict[str, Mat4]:
    """Each link's frame, from ``base`` (the root link's), with the joints at ``values``."""
    v = pose_values(robot, values)
    by_parent: dict[str, list[Joint]] = {}
    for j in robot.joints.values():
        by_parent.setdefault(j.parent, []).append(j)
    out: dict[str, Mat4] = {robot.root: base}
    todo = [robot.root]
    while todo:
        link = todo.pop()
        for j in by_parent.get(link, []):
            m = multiply(out[link], compose(j.xyz, _quat_rpy(j.rpy), [1, 1, 1]))
            if j.angular:
                m = multiply(m, compose([0, 0, 0], _quat_axis(j.axis, v[j.name]), [1, 1, 1]))
            elif j.type == "prismatic":
                m = multiply(m, compose([a * v[j.name] for a in j.axis], [0, 0, 0, 1], [1, 1, 1]))
            out[j.child] = m
            todo.append(j.child)
    return out


def euler_of(m: Mat4) -> list[float]:
    """A frame's rotation as Euler angles in degrees, X then Y then Z, as three.js reads them ("XYZ")."""
    sx, sy, sz = (math.hypot(m[c * 4], m[c * 4 + 1], m[c * 4 + 2]) or 1 for c in range(3))
    m11, m12, m13 = m[0] / sx, m[4] / sy, m[8] / sz
    m22, m23 = m[5] / sy, m[9] / sz
    m32, m33 = m[6] / sy, m[10] / sz
    m21, m31 = m[1] / sx, m[2] / sx
    y = math.asin(max(-1.0, min(1.0, m13)))
    if abs(m13) < 0.9999999:
        x, z = math.atan2(-m23, m33), math.atan2(-m12, m11)
    else:
        x, z = math.atan2(m32, m22), 0.0
    del m21, m31
    return [math.degrees(a) for a in (x, y, z)]


def robots_in(root: Path, scene_file: Path) -> Callable[[str], RobotFile | str | None]:
    """The validator's robot callback for a scene: a source as written, as its
    robot; a message when it can't be read as one; None when it isn't there."""
    from geumul.scene.files import resolve_ref

    def get(ref: str) -> RobotFile | str | None:
        file = resolve_ref(root, scene_file, ref)
        if file is None or not file.is_file():
            return None
        try:
            return robot_file(root, file)
        except RobotError as e:
            return f"couldn't read it as a robot: {e}"
        except OSError as e:
            return f"couldn't read it: {e.strerror}"

    return get


# ---- how big it is: its visuals, posed ----


def _mesh_box(file: Path) -> tuple[list[float], list[float], int] | None:
    """A mesh file's bounds in the frame its link draws it in, and its triangles,
    for the kinds geumul reads (glTF, STL, OBJ: scene/meshes.py); None for the rest (DAE)."""
    ext = file.suffix.lower()
    if ext in (".glb", ".gltf"):
        from geumul.scene.gltf import read_gltf

        g = read_gltf(file)
    elif ext in (".stl", ".obj"):
        from geumul.scene.meshes import read_mesh

        g = read_mesh(file)
    else:
        return None
    lo, hi = g["min"], g["max"]
    if ext == ".stl":
        # read_mesh stands an STL up y; a robot's link draws it as written, z-up
        lo, hi = [lo[0], -hi[2], lo[1]], [hi[0], -lo[2], hi[1]]
    return lo, hi, int(g["triangles"])


@dataclass
class Posed:
    #: Each link's frame.
    links: dict[str, Mat4]
    box: dict[str, list[float]]
    triangles: int
    #: Mesh files whose size isn't counted (a kind not read here, or unreadable).
    uncounted: list[str]


def posed(rf: RobotFile, values: dict[str, float], base: Mat4 = Z_UP) -> Posed:
    """The robot at ``values``: its links' frames, and the box round its visuals."""
    from geumul.scene.gltf import empty_box, expand_by_corners

    frames = link_poses(rf.robot, values, base)
    box = empty_box()
    tris = 0
    uncounted: list[str] = []
    for v in rf.robot.visuals:
        frame = frames.get(v.link)
        if frame is None:
            continue
        m = multiply(frame, compose(v.xyz, _quat_rpy(v.rpy), [1, 1, 1]))
        if v.kind == "box":
            h = [d / 2 for d in v.dims]
            expand_by_corners(box, [-x for x in h], h, m)
            tris += 12
        elif v.kind == "cylinder":
            r, half = v.dims[0], v.dims[1] / 2
            expand_by_corners(box, [-r, -r, -half], [r, r, half], m)
            tris += 120  # three.js CylinderGeometry(1, 1, 1, 30), as urdf-loader makes it
        elif v.kind == "capsule":
            r, half = v.dims[0], v.dims[1] / 2 + v.dims[0]
            expand_by_corners(box, [-r, -r, -half], [r, r, half], m)
            tris += 120 + 2 * 1740  # a cylinder and a sphere at each end, as to_urdf draws it
        elif v.kind == "ellipsoid":
            expand_by_corners(box, [-d for d in v.dims], list(v.dims), m)
            tris += 1740
        elif v.kind == "sphere":
            r = v.dims[0]
            expand_by_corners(box, [-r, -r, -r], [r, r, r], m)
            tris += 1740  # SphereGeometry(1, 30, 30)
        else:
            file = rf.meshes.get(v.filename)
            try:
                got = _mesh_box(file) if file else None
            except Exception:  # noqa: BLE001 - an unreadable mesh is left out of the count
                got = None
            if got is None:
                if file is not None and v.filename not in uncounted:
                    uncounted.append(v.filename)
                continue
            lo, hi, n = got
            expand_by_corners(box, lo, hi, multiply(m, compose([0, 0, 0], [0, 0, 0, 1], v.dims)))
            tris += n
    return Posed(frames, box, tris, uncounted)


def robot_values(rf: RobotFile, joints: dict[str, Any], units: str) -> dict[str, float]:
    """A scene object's joint values, in the robot's units; any that don't check out are left at rest."""
    out: dict[str, float] = {}
    for name, raw in joints.items():
        v = joint_value(rf.robot, "", name, raw, units)
        if not isinstance(v, str):
            out[name] = v
    return out


# ---- a robot as URDF, for the page ----

#: A mesh the page makes itself rather than fetches: a unit sphere, scaled into an ellipsoid.
SPHERE_MESH = "geumul:sphere"
#: The name of an MJCF geom's color: the page lays it over every mesh, as MuJoCo does (an OBJ's own MTL isn't its look there).
MJCF_COLOR = "geumul:mjcf"


def to_urdf(robot: Robot) -> str:
    """The robot as a URDF, as urdf-loader reads it: how the studio draws an MJCF
    model. Links, joints and visuals as they are; a capsule as a cylinder with a
    sphere at each end, an ellipsoid as a scaled sphere (SPHERE_MESH). A ball or
    free joint is fixed, at rest. Mesh files are named as the model writes them,
    for the page to look up among the URLs the server gives it."""
    from geumul.scene.mjcf import rotate

    def n(x: float) -> str:
        return repr(float(x))

    def vec(v: list[float]) -> str:
        return " ".join(n(x) for x in v)

    def esc(s: str) -> str:
        return s.replace("&", "&amp;").replace('"', "&quot;").replace("<", "&lt;")

    def origin(xyz: list[float], rpy: list[float]) -> str:
        return f'<origin xyz="{vec(xyz)}" rpy="{vec(rpy)}"/>'

    by_link: dict[str, list[Visual]] = {}
    for v in robot.visuals:
        by_link.setdefault(v.link, []).append(v)
    out = [f'<robot name="{esc(robot.name or "robot")}">']
    for link in robot.links:
        out.append(f'  <link name="{esc(link)}">')
        for v in by_link.get(link, []):
            color = (
                f'<material name="{MJCF_COLOR}"><color rgba="{vec(v.rgba)}"/></material>'
                if v.rgba
                else ""
            )
            shapes: list[tuple[list[float], list[float], str]] = []
            if v.kind == "box":
                shapes.append((v.xyz, v.rpy, f'<box size="{vec(v.dims)}"/>'))
            elif v.kind == "sphere":
                shapes.append((v.xyz, v.rpy, f'<sphere radius="{n(v.dims[0])}"/>'))
            elif v.kind == "cylinder":
                shapes.append(
                    (v.xyz, v.rpy, f'<cylinder radius="{n(v.dims[0])}" length="{n(v.dims[1])}"/>')
                )
            elif v.kind == "capsule":
                r, half = v.dims[0], v.dims[1] / 2
                shapes.append(
                    (v.xyz, v.rpy, f'<cylinder radius="{n(r)}" length="{n(v.dims[1])}"/>')
                )
                # the ends, along the capsule's own z
                q = _quat_rpy(v.rpy)
                for end in (half, -half):
                    off = rotate(q, [0, 0, end])
                    shapes.append(
                        ([v.xyz[i] + off[i] for i in range(3)], v.rpy, f'<sphere radius="{n(r)}"/>')
                    )
            elif v.kind == "ellipsoid":
                shapes.append(
                    (v.xyz, v.rpy, f'<mesh filename="{SPHERE_MESH}" scale="{vec(v.dims)}"/>')
                )
            elif v.kind == "mesh":
                shapes.append(
                    (v.xyz, v.rpy, f'<mesh filename="{esc(v.filename)}" scale="{vec(v.dims)}"/>')
                )
            for xyz, rpy, geometry in shapes:
                out.append(
                    f"    <visual>{origin(xyz, rpy)}<geometry>{geometry}</geometry>{color}</visual>"
                )
        out.append("  </link>")
    for j in robot.joints.values():
        kind = j.type if j.type in (*MOVING, "fixed") else "fixed"
        parts = [
            f'  <joint name="{esc(j.name)}" type="{kind}">',
            f'<parent link="{esc(j.parent)}"/><child link="{esc(j.child)}"/>',
            origin(j.xyz, j.rpy),
        ]
        if kind != "fixed":
            parts.append(f'<axis xyz="{vec(j.axis)}"/>')
        if kind in ("revolute", "prismatic"):
            # a slide with no range: urdf-loader needs one, so it's one it never reaches
            lo, hi = (
                (j.lower, j.upper) if j.lower is not None and j.upper is not None else (-1e6, 1e6)
            )
            parts.append(f'<limit lower="{n(lo)}" upper="{n(hi)}" effort="0" velocity="0"/>')
        if j.mimic:
            parts.append(
                f'<mimic joint="{esc(j.mimic[0])}" multiplier="{n(j.mimic[1])}" offset="{n(j.mimic[2])}"/>'
            )
        out.append("".join(parts) + "</joint>")
    out.append("</robot>")
    return "\n".join(out) + "\n"
