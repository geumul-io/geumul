# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""A MuJoCo model (MJCF, a ``.xml`` whose top element is ``<mujoco>``) read as
the same Robot a URDF makes (scene/robot.py), so checking joints, posing and
``inspect`` are one code path. The studio draws it from the URDF that
``to_urdf`` writes of it (the files route's ``?as=urdf``), with urdf-loader.

What maps to what:

- Each body is a link. Its joints (hinge, slide) join it to its parent; a body
  with none is fixed to it. A body with two or more joints gets a link between
  each pair (``body/2``), so each turns in turn, as MuJoCo applies them.
- A joint turns about its ``pos`` in the body: the body's link sits at its last
  joint's ``pos``, and what's in the body is moved to match.
- hinge is revolute (continuous with no range), slide is prismatic; ball and
  free are drawn at rest. ``range`` is in ``<compiler angle>``, degrees unless
  it says radian.
- Geoms in groups 0 to 2 are drawn, as MuJoCo shows them; 3 and up are
  collision shapes. box, sphere, cylinder, capsule, ellipsoid, plane (one with
  a size) and mesh; ``fromto`` places a capsule, cylinder or box.
- ``<default>`` classes, ``childclass``, ``<compiler meshdir/assetdir>`` and
  every way MJCF writes an orientation (quat, euler with eulerseq, axisangle,
  xyaxes, zaxis).
- Not read, said as warnings: ``<include>``, ``<frame>``, equality constraints
  (a joint that follows another), ``<replicate>``.
"""

from __future__ import annotations

import math
import os
import xml.etree.ElementTree as ET
from typing import Any

#: Quaternions here are [x, y, z, w], as glTF and three.js write them.
Quat = list[float]


class _Error(Exception):
    pass


def _mul(a: Quat, b: Quat) -> Quat:
    ax, ay, az, aw = a
    bx, by, bz, bw = b
    return [
        aw * bx + ax * bw + ay * bz - az * by,
        aw * by - ax * bz + ay * bw + az * bx,
        aw * bz + ax * by - ay * bx + az * bw,
        aw * bw - ax * bx - ay * by - az * bz,
    ]


def _axis_angle(axis: list[float], angle: float) -> Quat:
    n = math.hypot(*axis) or 1
    s = math.sin(angle / 2) / n
    return [axis[0] * s, axis[1] * s, axis[2] * s, math.cos(angle / 2)]


def rotate(q: Quat, v: list[float]) -> list[float]:
    """``v`` turned by ``q``."""
    x, y, z, w = q
    # v + 2w(q×v) + 2q×(q×v)
    cx, cy, cz = y * v[2] - z * v[1], z * v[0] - x * v[2], x * v[1] - y * v[0]
    ccx, ccy, ccz = y * cz - z * cy, z * cx - x * cz, x * cy - y * cx
    return [v[0] + 2 * (w * cx + ccx), v[1] + 2 * (w * cy + ccy), v[2] + 2 * (w * cz + ccz)]


def _from_matrix(c0: list[float], c1: list[float], c2: list[float]) -> Quat:
    """A rotation from its matrix's columns."""
    m00, m10, m20 = c0
    m01, m11, m21 = c1
    m02, m12, m22 = c2
    tr = m00 + m11 + m22
    if tr > 0:
        s = math.sqrt(tr + 1) * 2
        return [(m21 - m12) / s, (m02 - m20) / s, (m10 - m01) / s, s / 4]
    if m00 > m11 and m00 > m22:
        s = math.sqrt(1 + m00 - m11 - m22) * 2
        return [s / 4, (m01 + m10) / s, (m02 + m20) / s, (m21 - m12) / s]
    if m11 > m22:
        s = math.sqrt(1 + m11 - m00 - m22) * 2
        return [(m01 + m10) / s, s / 4, (m12 + m21) / s, (m02 - m20) / s]
    s = math.sqrt(1 + m22 - m00 - m11) * 2
    return [(m02 + m20) / s, (m12 + m21) / s, s / 4, (m10 - m01) / s]


def rpy_of(q: Quat) -> list[float]:
    """A rotation as URDF's roll, pitch, yaw (about the fixed x, then y, then z)."""
    x, y, z, w = q
    roll = math.atan2(2 * (w * x + y * z), 1 - 2 * (x * x + y * y))
    pitch = math.asin(max(-1.0, min(1.0, 2 * (w * y - z * x))))
    yaw = math.atan2(2 * (w * z + x * y), 1 - 2 * (y * y + z * z))
    return [roll, pitch, yaw]


def _norm(v: list[float]) -> list[float]:
    n = math.hypot(*v)
    if n == 0:
        raise _Error("a direction of 0 0 0")
    return [x / n for x in v]


def _cross(a: list[float], b: list[float]) -> list[float]:
    return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]


class _Reader:
    def __init__(self, root: ET.Element) -> None:
        compiler = root.find("compiler")
        c = compiler.attrib if compiler is not None else {}
        self.degrees = c.get("angle", "degree") != "radian"
        self.eulerseq = c.get("eulerseq", "xyz")
        self.meshdir = c.get("meshdir") or c.get("assetdir") or ""
        self.autolimits = c.get("autolimits", "true") == "true"
        self.warnings: list[str] = []
        #: class → (its parent's class, {element tag: its attributes})
        self.classes: dict[str, tuple[str | None, dict[str, dict[str, str]]]] = {}
        top = root.find("default")
        if top is not None:
            self._defaults(top, None)
        self.mesh_files: dict[str, tuple[str, list[float]]] = {}
        self.materials: dict[str, list[float]] = {}
        for asset in root.findall("asset"):
            for m in asset.findall("mesh"):
                a = self.attrs(m, "main")
                file = a.get("file")
                if not file:
                    continue
                name = a.get("name") or os.path.splitext(os.path.basename(file))[0]
                path = os.path.normpath(os.path.join(self.meshdir, file)).replace(os.sep, "/")
                self.mesh_files[name] = (
                    path,
                    self.floats(a.get("scale"), 3, [1, 1, 1], f"mesh {name}'s scale"),
                )
            for m in asset.findall("material"):
                a = self.attrs(m, "main")
                if a.get("name") and a.get("rgba"):
                    self.materials[a["name"]] = self.floats(
                        a["rgba"], 4, [1, 1, 1, 1], f"material {a['name']}'s rgba"
                    )
        for tag, said in (
            ("include", "<include> isn't read by geumul yet; what it adds isn't drawn"),
            (
                "equality",
                "equality constraints aren't read by geumul yet; a joint that follows another moves on its own",
            ),
            ("replicate", "<replicate> isn't read by geumul yet; the copies aren't drawn"),
        ):
            if next(root.iter(tag), None) is not None:
                self.warnings.append(said)

    def _defaults(self, el: ET.Element, parent: str | None) -> None:
        name = el.get("class", "main")
        self.classes[name] = (
            parent,
            {child.tag: dict(child.attrib) for child in el if child.tag != "default"},
        )
        for child in el.findall("default"):
            self._defaults(child, name)

    def attrs(self, el: ET.Element, cls: str) -> dict[str, str]:
        """An element's attributes over its class's defaults (and theirs, up to main)."""
        chain: list[dict[str, str]] = []
        name: str | None = el.get("class", cls)
        while name is not None and name in self.classes:
            parent, tags = self.classes[name]
            chain.append(tags.get(el.tag, {}))
            name = parent
        out: dict[str, str] = {}
        for a in reversed(chain):
            out.update(a)
        out.update(el.attrib)
        return out

    def floats(self, text: str | None, n: int, default: list[float], what: str) -> list[float]:
        if text is None:
            return list(default)
        try:
            out = [float(x) for x in text.split()]
        except ValueError:
            raise _Error(f'{what} "{text}" isn\'t numbers') from None
        if len(out) < n or not all(math.isfinite(x) for x in out):
            raise _Error(f'{what} "{text}" isn\'t {n} numbers')
        return out[:n]

    def angle(self, a: float) -> float:
        return math.radians(a) if self.degrees else a

    def orientation(self, a: dict[str, str], what: str) -> Quat:
        if "quat" in a:
            w, x, y, z = self.floats(a["quat"], 4, [1, 0, 0, 0], f"{what}'s quat")
            n = math.sqrt(w * w + x * x + y * y + z * z) or 1
            return [x / n, y / n, z / n, w / n]
        if "axisangle" in a:
            x, y, z, ang = self.floats(a["axisangle"], 4, [0, 0, 1, 0], f"{what}'s axisangle")
            return _axis_angle([x, y, z], self.angle(ang))
        if "euler" in a:
            angles = self.floats(a["euler"], 3, [0, 0, 0], f"{what}'s euler")
            q: Quat = [0, 0, 0, 1]
            for ch, ang in zip(self.eulerseq, angles, strict=False):
                axis = {"x": [1.0, 0.0, 0.0], "y": [0.0, 1.0, 0.0], "z": [0.0, 0.0, 1.0]}[
                    ch.lower()
                ]
                step = _axis_angle(axis, self.angle(ang))
                # lowercase: about the axes as they've turned; uppercase: about the fixed ones
                q = _mul(q, step) if ch.islower() else _mul(step, q)
            return q
        if "xyaxes" in a:
            v = self.floats(a["xyaxes"], 6, [1, 0, 0, 0, 1, 0], f"{what}'s xyaxes")
            x = _norm(v[:3])
            d = sum(p * q for p, q in zip(v[3:], x, strict=True))
            y = _norm([v[3 + i] - d * x[i] for i in range(3)])
            return _from_matrix(x, y, _cross(x, y))
        if "zaxis" in a:
            z = _norm(self.floats(a["zaxis"], 3, [0, 0, 1], f"{what}'s zaxis"))
            c = _cross([0, 0, 1], z)
            if math.hypot(*c) < 1e-12:
                return [0, 0, 0, 1] if z[2] > 0 else [1, 0, 0, 0]
            return _axis_angle(c, math.acos(max(-1.0, min(1.0, z[2]))))
        return [0, 0, 0, 1]


def parse_mjcf(text: str | bytes) -> Any:
    """A MuJoCo model as a Robot (scene/robot.py). Raises RobotError, a line saying why."""
    from geumul.scene.robot import Joint, Robot, RobotError, Visual

    try:
        root = ET.fromstring(text)
    except ET.ParseError as e:
        line, col = e.position
        raise RobotError(f"line {line}, column {col + 1}: isn't well-formed XML") from None
    if root.tag != "mujoco":
        raise RobotError(f"the top element is <{root.tag}>, not <mujoco> (MJCF) or <robot> (URDF)")
    world = root.find("worldbody")
    if world is None:
        raise RobotError("it has no <worldbody>")
    try:
        r = _Reader(root)
    except _Error as e:
        raise RobotError(str(e)) from None

    links: list[str] = ["world"]
    joints: dict[str, Joint] = {}
    visuals: list[Visual] = []
    meshes: list[str] = []
    counter = [0]

    def geoms(el: ET.Element, cls: str, link: str, shift: list[float]) -> None:
        for g in el.findall("geom"):
            a = r.attrs(g, cls)
            if int(float(a.get("group", "0"))) >= 3:
                continue
            kind = a.get("type", "mesh" if "mesh" in a else "sphere")
            what = f"geom {a.get('name') or 'in ' + link}"
            rgba = r.materials.get(a.get("material", ""), None) or r.floats(
                a.get("rgba"), 4, [0.5, 0.5, 0.5, 1], f"{what}'s rgba"
            )
            if rgba[3] == 0:
                continue
            size = [float(x) for x in a.get("size", "0 0 0").split()] + [0, 0, 0]
            pos = r.floats(a.get("pos"), 3, [0, 0, 0], f"{what}'s pos")
            q = r.orientation(a, what)
            if "fromto" in a and kind in ("capsule", "cylinder", "box", "ellipsoid"):
                f = r.floats(a["fromto"], 6, [0] * 6, f"{what}'s fromto")
                d = [f[3 + i] - f[i] for i in range(3)]
                half = math.hypot(*d) / 2
                pos = [(f[i] + f[3 + i]) / 2 for i in range(3)]
                q = r.orientation({"zaxis": " ".join(map(str, d))}, what) if half else [0, 0, 0, 1]
                # a capsule or cylinder: [radius, half-length]; a box or ellipsoid: [x, y, half-length]
                size = (
                    [size[0], half, 0]
                    if kind in ("capsule", "cylinder")
                    else [size[0], size[1], half]
                )
            xyz = [pos[i] - shift[i] for i in range(3)]
            rpy = rpy_of(q)
            if kind == "box":
                visuals.append(
                    Visual(
                        link, xyz, rpy, "box", [2 * size[0], 2 * size[1], 2 * size[2]], rgba=rgba
                    )
                )
            elif kind == "sphere":
                visuals.append(Visual(link, xyz, rpy, "sphere", [size[0]], rgba=rgba))
            elif kind in ("cylinder", "capsule"):
                visuals.append(Visual(link, xyz, rpy, kind, [size[0], 2 * size[1]], rgba=rgba))
            elif kind == "ellipsoid":
                visuals.append(Visual(link, xyz, rpy, "ellipsoid", size[:3], rgba=rgba))
            elif kind == "plane":
                if size[0] <= 0 or size[1] <= 0:
                    r.warnings.append(f"{what} is a plane with no size (endless); it isn't drawn")
                    continue
                visuals.append(
                    Visual(link, xyz, rpy, "box", [2 * size[0], 2 * size[1], 0.001], rgba=rgba)
                )
            elif kind == "mesh":
                name = a.get("mesh", "")
                if name not in r.mesh_files:
                    r.warnings.append(
                        f"{what} draws a mesh \"{name}\" the file's <asset> doesn't have"
                    )
                    continue
                file, scale = r.mesh_files[name]
                if file not in meshes:
                    meshes.append(file)
                visuals.append(Visual(link, xyz, rpy, "mesh", scale, file, rgba=rgba))
            else:
                r.warnings.append(f"{what} is a {kind}, which geumul doesn't draw yet")

    def body(el: ET.Element, parent: str, parent_shift: list[float], cls: str) -> None:
        cls = el.get("childclass", cls)
        counter[0] += 1
        name = el.get("name") or f"body{counter[0]}"
        if name in links:
            raise RobotError(f"two bodies are named {name}")
        a = r.attrs(el, cls)
        what = f"body {name}"
        pos = r.floats(a.get("pos"), 3, [0, 0, 0], f"{what}'s pos")
        q = r.orientation(a, what)
        js = [(j, r.attrs(j, cls)) for j in el if j.tag in ("joint", "freejoint")]
        if el.find("frame") is not None:
            r.warnings.append(
                f"{what} has a <frame>, which geumul doesn't read yet; what's in it isn't drawn"
            )
        link_parent = parent
        origin = [pos[i] - parent_shift[i] for i in range(3)]
        rpy = rpy_of(q)
        prev_anchor = [0.0, 0.0, 0.0]
        if not js:
            joints[f"{name}/fixed"] = Joint(
                f"{name}/fixed", "fixed", parent, name, origin, rpy, implied=True
            )
        for k, (j, ja) in enumerate(js):
            kind = "free" if j.tag == "freejoint" else ja.get("type", "hinge")
            jname = ja.get("name") or (name if len(js) == 1 else f"{name}/{k + 1}")
            anchor = r.floats(ja.get("pos"), 3, [0, 0, 0], f"joint {jname}'s pos")
            child = name if k == len(js) - 1 else f"{name}/{k + 1}"
            if k == 0:
                at = rotate(q, anchor)
                xyz, jrpy = [origin[i] + at[i] for i in range(3)], rpy
            else:
                xyz, jrpy = [anchor[i] - prev_anchor[i] for i in range(3)], [0.0, 0.0, 0.0]
            prev_anchor = anchor
            if child != name:
                links.append(child)
            joint_type = {
                "hinge": "revolute",
                "slide": "prismatic",
                "ball": "ball",
                "free": "floating",
            }.get(kind, kind)
            jt = Joint(jname, joint_type, link_parent, child, xyz, jrpy)
            if joint_type in ("revolute", "prismatic"):
                jt.axis = _norm(r.floats(ja.get("axis"), 3, [0, 0, 1], f"joint {jname}'s axis"))
                limited = ja.get("limited", "auto")
                has_range = "range" in ja
                if limited == "true" or (limited == "auto" and has_range and r.autolimits):
                    lo, hi = r.floats(ja.get("range"), 2, [0, 0], f"joint {jname}'s range")
                    if joint_type == "revolute":
                        lo, hi = r.angle(lo), r.angle(hi)
                    if lo > hi:
                        raise RobotError(f"joint {jname}'s range goes down: {ja.get('range')}")
                    jt.lower, jt.upper = lo, hi
                elif joint_type == "revolute":
                    jt.type = "continuous"
            if jname in joints:
                raise RobotError(f"two joints are named {jname}")
            joints[jname] = jt
            link_parent = child
        links.append(name)
        shift = prev_anchor if js else [0.0, 0.0, 0.0]
        geoms(el, cls, name, shift)
        for child_el in el.findall("body"):
            body(child_el, name, shift, cls)

    try:
        geoms(world, "main", "world", [0, 0, 0])
        for b in world.findall("body"):
            body(b, "world", [0, 0, 0], world.get("childclass", "main"))
    except _Error as e:
        raise RobotError(str(e)) from None
    warnings = list(r.warnings)
    for j in joints.values():
        if j.type in ("ball", "floating"):
            warnings.append(
                f"joint {j.name} is {'a ball' if j.type == 'ball' else 'a free'} joint; geumul draws it at rest and can't set it"
            )
    return Robot(
        root.get("model") or "", links, joints, "world", meshes, visuals, warnings, kind="MJCF"
    )
