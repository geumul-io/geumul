# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""Reads a scene file's text into a Scene, with one Problem per thing wrong.
A port of web/src/scene/validate.ts: the same messages, in the same order, and the
same Scene, as plain dicts and lists with the keys in the TypeScript's order.
File checks (does ``parts/seat.glb`` exist?) come in as a callback.

Where the TypeScript tells undefined (no such key) from null, so does this:
a missing key is ``MISSING`` here, and JSON's null is None. A key the
TypeScript sets to undefined (an object's ``source`` when it's wrong) is left
out, as JSON.stringify leaves it out.
"""

from __future__ import annotations

import math
import re
from collections.abc import Callable, Sequence
from dataclasses import dataclass, field
from typing import Any, TypeGuard

from geumul.js import js_str
from geumul.scene.jsonc import ParseError, parse, print_parse_error_code
from geumul.scene.paths import MISSING, Path, format_path, js_keys, parse_path, set_at
from geumul.scene.units import is_finite, is_length_unit, is_number, to_metres

Exists = Callable[[str], bool]
#: A robot source as its joints (robot.RobotFile), a message when it can't be
#: read as one, or None to skip the check. Joint limits are checked only with it.
Robots = Callable[[str], Any]
Problem = dict[str, str]  # {"path", "message", "level"}; level is "error" or "warn"
Scene = dict[str, Any]


#: The environments built in: the studio's room light, three HDRIs shipped with
#: the app (web/public/hdri/, from Poly Haven, CC0; see NOTICE) and none.
BUILT_IN_HDRIS = ("studio", "overcast", "sunset", "warehouse", "none")
#: A project's own environment file.
HDRI_KINDS = (".hdr", ".exr")


@dataclass
class ReadResult:
    #: The file as JSON, before defaults and units; None if it doesn't parse.
    raw: Any
    #: None when there is any error.
    scene: Scene | None = None
    problems: list[Problem] = field(default_factory=list)


_HEX = re.compile(r"#(?:[0-9a-f]{3}|[0-9a-f]{6})", re.I | re.ASCII)
_URL = re.compile(r"[a-z]+:", re.I | re.ASCII)
VIEWS = ("front", "back", "left", "right", "top", "iso")
PRIMITIVES = ("box", "sphere", "cylinder", "cone", "torus", "plane")
#: An object's source: a model, or a robot (scene/robot.py).
ROBOT_KINDS = (".urdf", ".xml")
#: A USD file: shown in the studio as the USDZ usd-core flattens it into (assets/display.py).
USD_KINDS = (".usd", ".usda", ".usdc", ".usdz")
SOURCE_KINDS = (".glb", ".gltf", *USD_KINDS, *ROBOT_KINDS)
#: A layout's fields, by its kind (``layouts`` in a scene).
LAYOUT_FIELDS = {
    "rows": ["kind", "of", "at", "facing", "rows", "seats", "rowPitch", "seatPitch", "aisles", "aisleWidth", "gap", "count", "names", "group"],
    "arc": ["kind", "of", "at", "facing", "radius", "rows", "seats", "rowPitch", "seatPitch", "aisles", "aisleWidth", "gap", "count", "names", "group"],
    "grid": ["kind", "of", "at", "facing", "rows", "columns", "rowPitch", "columnPitch", "aisles", "aisleWidth", "gap", "count", "names", "group"],
    "along-path": ["kind", "of", "path", "pitch", "facing", "gap", "count", "names", "group"],
    "scatter": ["kind", "of", "at", "area", "copies", "spacing", "seed", "facing", "gap", "count", "names", "group"],
}  # fmt: skip
#: What each kind of layout needs.
LAYOUT_NEEDS = {
    "rows": ["of", "at", "rows", "seats", "rowPitch", "seatPitch", "facing"],
    "arc": ["of", "at", "rows", "seats", "rowPitch", "seatPitch", "facing"],
    "grid": ["of", "at", "rows", "columns", "rowPitch", "columnPitch"],
    "along-path": ["of", "path", "pitch"],
    "scatter": ["of", "at", "area", "copies", "spacing"],
}  # fmt: skip
#: The most one layout places.
MAX_PLACED = 10000
_PLACEHOLDER = re.compile(r"\{([^{}]*)\}")
#: A file a scene's object can take as its source (SOURCE_KINDS).
SOURCE_FILE = re.compile(r"\.(glb|gltf|usd|usda|usdc|usdz|urdf|xml)$", re.I)
TOP_LEVEL = frozenset({"geumul", "units", "up", "objects", "materials", "lights", "environment", "look", "camera", "shots", "variants", "checks", "layouts", "$schema"})  # fmt: skip

#: What a shot's track can key: the whole field, by its owner. Not what changes
#: what's loaded (a source, a build) or the frame's size.
KEYABLE: dict[str, tuple[str, ...]] = {
    "camera": ("at", "target", "fov", "background"),
    "objects": ("at", "rotate", "scale", "visible", "material"),
    "lights": ("color", "intensity", "at", "direction", "target", "angle"),
    "materials": ("baseColor", "roughness", "metallic", "emissive", "emissiveStrength", "opacity"),
    "environment": ("intensity", "rotate"),
    "look": ("exposure",),
}
#: Owners keyed by name: objects.<name>.at.
_NAMED = ("objects", "lights", "materials")
_OWNER_WORDS = {"camera": "the camera's", "objects": "an object's", "lights": "a light's", "materials": "a material's", "environment": "the environment's", "look": "the look's"}  # fmt: skip
#: geumul shot's own words, which no shot can be called.
SHOT_WORDS = ("add", "ls", "rm", "key", "unkey")
#: A shot's name: as a scene's, since it goes in links and file names.
SHOT_NAME = re.compile(r"[A-Za-z0-9][A-Za-z0-9_-]*", re.ASCII)
#: Number.MIN_VALUE, the least number above 0.
MIN_VALUE = 5e-324
#: Object.prototype's properties: ``record[name]`` finds them on any object.
_PROTO = frozenset({"constructor", "__defineGetter__", "__defineSetter__", "hasOwnProperty", "__lookupGetter__", "__lookupSetter__", "isPrototypeOf", "propertyIsEnumerable", "toString", "valueOf", "__proto__", "toLocaleString"})  # fmt: skip

DEFAULT_MATERIAL: dict[str, Any] = {
    "baseColor": "#cccccc",
    "roughness": 0.5,
    "metallic": 0,
    "emissive": "#000000",
    "emissiveStrength": 1,
    "opacity": 1,
}

_PLAIN_MESSAGES = {
    "ValueExpected": "expected a value",
    "ColonExpected": "expected a colon",
    "PropertyNameExpected": "expected a property name in quotes",
    "CommaExpected": "expected a comma",
    "CloseBraceExpected": "expected a }",
    "CloseBracketExpected": "expected a ]",
    "EndOfFileExpected": "expected the end of the file",
    "UnexpectedEndOfComment": "a comment isn't closed",
    "UnexpectedEndOfString": "a string isn't closed",
    "InvalidSymbol": "unexpected character",
}


def read_scene(text: str, exists: Exists | None = None, robots: Robots | None = None) -> ReadResult:
    errors: list[ParseError] = []
    raw = parse(text, errors, allow_trailing_comma=True)
    if errors:
        return ReadResult(
            raw=None,
            problems=[
                # In this order, as validate.ts builds these.
                {
                    "path": "",
                    "level": "error",
                    "message": f"{_position(text, e.offset)}: {_parse_message(e)}",
                }  # fmt: skip
                for e in errors
            ],
        )
    return check_scene(raw, exists, robots)


def check_scene(raw: Any, exists: Exists | None = None, robots: Robots | None = None) -> ReadResult:
    """Checks parsed JSON; used on its own for a variant merged over its base."""
    c = _Checker(exists, robots)
    scene = c.scene(raw)
    has_error = any(p["level"] == "error" for p in c.problems)
    return ReadResult(raw=raw, scene=None if has_error else scene, problems=c.problems)


def variant_scene(
    raw: Any, name: str, exists: Exists | None = None, robots: Robots | None = None
) -> ReadResult | None:
    """A variant as a scene of its own: its overrides laid over the base file, and
    read like any scene. None when the base has no such variant."""
    variants = raw.get("variants") if _is_obj(raw) else None
    overrides = variants.get(name) if _is_obj(variants) else None
    if not _is_obj(overrides):
        return None
    merged: Any = raw
    for p, value in _leaves(overrides):
        merged = set_at(merged, p, value)
    return check_scene(_without_variants(merged), exists, robots)


def _without_variants(o: dict[str, Any]) -> dict[str, Any]:
    """``{ ...o, variants: undefined }``: as JSON sees it, and as the checker does."""
    return {k: v for k, v in o.items() if k != "variants"}


def _position(text: str, offset: int) -> str:
    before = text[:offset].split("\n")
    # JavaScript counts a column in UTF-16 units.
    column = len(before[-1].encode("utf-16-le")) // 2
    return f"line {len(before)}, column {column + 1}"


def _parse_message(e: ParseError) -> str:
    code = print_parse_error_code(e.error)
    return _PLAIN_MESSAGES.get(code, code)


def _is_obj(v: Any) -> TypeGuard[dict[str, Any]]:
    return isinstance(v, dict)


def _get(o: dict[str, Any], key: str) -> Any:
    """``o[key]``, with MISSING for undefined."""
    return o.get(key, MISSING)


def _has(record: dict[str, Any], name: str) -> bool:
    """``!!record[name]`` on a record of checked values (all truthy objects)."""
    return name in record or name in _PROTO


class _Checker:
    def __init__(self, exists: Exists | None, robots: Robots | None = None) -> None:
        self.problems: list[Problem] = []
        self.units = "m"
        self.exists = exists
        self.robots = robots

    def error(self, path: Path, message: str) -> None:
        self.problems.append({"path": format_path(path), "message": message, "level": "error"})

    def warn(self, path: Path, message: str) -> None:
        self.problems.append({"path": format_path(path), "message": message, "level": "warn"})

    def scene(self, raw: Any) -> Scene | None:
        if not _is_obj(raw):
            self.error([], "the scene must be a JSON object")
            return None
        geumul = _get(raw, "geumul")
        if not (is_number(geumul) and geumul == 1):
            self.error(
                ["geumul"],
                'missing; the first line should be "geumul": 1'
                if geumul is MISSING
                else "must be 1, the only version so far",
            )
        units = _get(raw, "units")
        if units is not MISSING:
            if is_length_unit(units):
                self.units = units
            else:
                self.error(["units"], "must be one of mm, cm, m, km, in, ft")
        up = _get(raw, "up")
        if up is not MISSING and up != "+y":
            self.error(["up"], 'must be "+y", glTF\'s convention; Geumul converts imports to it')
        for key in js_keys(raw):
            if key not in TOP_LEVEL:
                self.warn([key], "isn't a scene field; Geumul ignores it")

        materials = self._record(raw, "materials", self._material)
        objects = self._record(raw, "objects", self._object)
        lights = self._record(raw, "lights", self._light)

        for name, o in objects.items():
            if o.get("material") and not _has(materials, o["material"]):
                self.error(["objects", name, "material"], f'no material named "{o["material"]}" in materials')  # fmt: skip
        for name, light in lights.items():
            target = light.get("target")
            if isinstance(target, str) and not _has(objects, target):
                self.error(["lights", name, "target"], f'no object named "{target}"')
        environment = _get(raw, "environment")
        if not lights and environment is MISSING:
            self.warn(["lights"], "the scene has no lights and no environment, so it will render dark")  # fmt: skip

        layouts = self._record(raw, "layouts", lambda v, p: self._layout(v, p, objects))
        checks = _get(raw, "checks")
        scene: Scene = {
            "geumul": 1,
            "units": self.units,
            "up": "+y",
            "objects": objects,
            "materials": materials,
            "lights": lights,
            "environment": self._environment(environment, ["environment"]),
            "look": self._look(_get(raw, "look"), ["look"]),
            "camera": self._camera(_get(raw, "camera"), ["camera"]),
            "shots": {},
            "variants": {},
            "checks": checks if _is_obj(checks) else {},
            "layouts": layouts,
        }
        if checks is not MISSING and not _is_obj(checks):
            self.error(["checks"], "must be an object")
        scene["shots"] = self._shots(raw, scene)
        scene["variants"] = self._variants(raw, scene)
        return scene

    def _record(
        self, raw: dict[str, Any], key: str, read: Callable[[Any, Path], Any]
    ) -> dict[str, Any]:
        out: dict[str, Any] = {}
        value = _get(raw, key)
        if value is MISSING:
            return out
        if not _is_obj(value):
            self.error([key], "must be an object keyed by name")
            return out
        for name in js_keys(value):
            read1 = read(value[name], [key, name])
            if read1 is not None:
                out[name] = read1
        return out

    def _fields(self, v: Any, path: Path, known: list[str]) -> bool:
        if not _is_obj(v):
            self.error(path, "must be an object")
            return False
        for key in js_keys(v):
            if key not in known:
                self.warn([*path, key], f"isn't a field here; expected one of {', '.join(known)}")
        return True

    def _length(self, v: Any, path: Path, positive: bool = False) -> float | None:
        m = to_metres(v, self.units)
        if isinstance(m, str):
            self.error(path, m)
            return None
        if positive and m <= 0:
            self.error(path, "must be more than 0")
            return None
        return m

    def _positive_length(self, v: Any, path: Path) -> float | None:
        return self._length(v, path, positive=True)

    def _number(
        self, v: Any, path: Path, lo: float = -math.inf, hi: float = math.inf
    ) -> float | None:
        if not is_finite(v):
            self.error(path, "must be a number")
            return None
        if v < lo or v > hi:
            self.error(
                path,
                "must be more than 0"  # MIN_VALUE: the schema's exclusiveMinimum 0
                if lo == MIN_VALUE and hi == math.inf
                else f"must be at least {js_str(lo)}"
                if hi == math.inf
                else f"must be between {js_str(lo)} and {js_str(hi)}",
            )
            return None
        return v

    def _vec3(self, v: Any, path: Path, each: Callable[[Any, Path], Any]) -> list[Any] | None:
        if not isinstance(v, list) or len(v) != 3:
            self.error(path, "must be a list of three: [x, y, z]")
            return None
        out = [each(x, [*path, i]) for i, x in enumerate(v)]
        return out if all(x is not None for x in out) else None

    def _color(self, v: Any, path: Path) -> str | None:
        if not isinstance(v, str) or not _HEX.fullmatch(v):
            self.error(path, 'must be a hex color such as "#d9d9d9"')
            return None
        return (f"#{v[1]}{v[1]}{v[2]}{v[2]}{v[3]}{v[3]}" if len(v) == 4 else v).lower()

    def _file(self, v: Any, path: Path, kinds: Sequence[str]) -> str | None:
        if not isinstance(v, str) or not v:
            self.error(path, "must be a file path")
            return None
        if v.startswith("/") or _URL.match(v):
            self.error(path, "must be a path inside the project, not an absolute path or URL")
            return None
        if not any(v.lower().endswith(k) for k in kinds):
            self.error(path, f"must be a {_either(kinds)} file")
            return None
        if self.exists and not self.exists(v):
            self.error(path, f"no such file {v}")
            return None
        return v

    def _object(self, v: Any, path: Path) -> dict[str, Any] | None:
        if not self._fields(v, path, ["source", "build", "at", "rotate", "scale", "material", "visible", "group", "joints", "meta"]):  # fmt: skip
            return None
        o: dict[str, Any] = {"at": [0, 0, 0], "rotate": [0, 0, 0], "scale": [1, 1, 1], "visible": True}  # fmt: skip
        source, build = _get(v, "source"), _get(v, "build")
        if source is not MISSING and build is not MISSING:
            self.error(path, "has both source and build; give it one")
        elif source is MISSING and build is MISSING:
            self.error(path, 'needs a source (a .glb file) or a build (such as { "primitive": "box" })')  # fmt: skip
        if source is not MISSING:
            _put(o, "source", self._file(source, [*path, "source"], SOURCE_KINDS))
        if build is not MISSING:
            _put(o, "build", self._build(build, [*path, "build"]))
        if (at := _get(v, "at")) is not MISSING:
            o["at"] = self._vec3(at, [*path, "at"], self._length) or o["at"]
        if (rotate := _get(v, "rotate")) is not MISSING:
            o["rotate"] = self._vec3(rotate, [*path, "rotate"], self._number) or o["rotate"]
        if (scale := _get(v, "scale")) is not MISSING:
            if is_number(scale):
                ok = self._number(scale, [*path, "scale"], MIN_VALUE) is not None
                o["scale"] = [scale, scale, scale] if ok else o["scale"]
            else:
                o["scale"] = self._vec3(scale, [*path, "scale"], lambda x, p: self._number(x, p, MIN_VALUE)) or o["scale"]  # fmt: skip
        if (material := _get(v, "material")) is not MISSING:
            if isinstance(material, str):
                o["material"] = material
            else:
                self.error([*path, "material"], "must be the name of a material")
        if (visible := _get(v, "visible")) is not MISSING:
            if isinstance(visible, bool):
                o["visible"] = visible
            else:
                self.error([*path, "visible"], "must be true or false")
        if (group := _get(v, "group")) is not MISSING:
            if isinstance(group, str) and all(p.strip() for p in group.split("/")):
                o["group"] = group
            else:
                self.error(
                    [*path, "group"], 'must be a path like "Floor 2/Kitchen", with no empty part'
                )
        if (meta := _get(v, "meta")) is not MISSING:
            _put(o, "meta", self._meta(meta, [*path, "meta"]))
        robot = self._robot(o.get("source"), [*path, "source"])
        if (joints := _get(v, "joints")) is not MISSING:
            _put(o, "joints", self._joints(joints, [*path, "joints"], source, robot))
        return o

    def _meta(self, v: Any, path: Path) -> dict[str, Any] | None:
        """An object's own data, kept as written: in USD its prim's customData (scene/usd.py),
        so only what that holds: text, numbers, true/false, objects of those, and lists of
        only text or only numbers."""
        if not _is_obj(v):
            self.error(path, "must be an object of your own keys and values")
            return None
        if "geumul" in v and path[-1] == "meta":
            self.error([*path, "geumul"], "is Geumul's own key; give it another name")
            return None
        ok = True
        for key in js_keys(v):
            x = v[key]
            if _is_obj(x):
                ok = self._meta(x, [*path, key]) is not None and ok
            elif isinstance(x, list):
                if not (all(isinstance(y, str) for y in x) or all(is_number(y) for y in x)):
                    self.error([*path, key], "must be a list of only text or only numbers")
                    ok = False
            elif not (isinstance(x, (str, bool)) or is_number(x)):
                self.error(
                    [*path, key], "must be text, a number, true or false, an object or a list"
                )
                ok = False
        return dict(v) if ok else None

    def _robot(self, source: str | None, path: Path) -> Any:
        """A robot source as its joints, with what's wrong with it said; None when it isn't one or isn't read."""
        if not source or not source.lower().endswith(ROBOT_KINDS) or self.robots is None:
            return None
        robot = self.robots(source)
        if isinstance(robot, str):
            self.error(path, robot)
            return None
        for w in robot.warnings if robot else []:
            self.warn(path, w)
        return robot

    def _joints(self, v: Any, path: Path, written: Any, robot: Any) -> dict[str, Any] | None:
        """A robot's joint values, as written: degrees or "0.4rad" for a turning
        joint, a length for a sliding one. Checked against the joints themselves
        when the robot can be read (self.robots)."""
        if not _is_obj(v):
            self.error(path, 'must be an object of joint values, such as { "shoulder": 40 }')
            return None
        if isinstance(written, str) and not written.lower().endswith(ROBOT_KINDS):
            self.error(
                path, "only a robot has joints: its source must be a .urdf or a MuJoCo .xml file"
            )
            return None
        out: dict[str, Any] = {}
        for name in js_keys(v):
            x = v[name]
            if is_finite(x) or isinstance(x, str):
                out[name] = x
            else:
                self.error([*path, name], 'must be a number, or a string such as "0.4rad" or "5cm"')
        if robot is None:
            return out
        from geumul.scene.robot import joint_value

        for name, x in out.items():
            got = joint_value(robot.robot, written, name, x, self.units)
            if isinstance(got, str):
                self.error([*path, name], got)
        return out

    def _build(self, v: Any, path: Path) -> dict[str, Any] | None:
        if not _is_obj(v):
            self.error(path, "must be an object")
            return None
        if "script" in v:
            self.warn([*path, "script"], "scripts run in Blender, which v0 doesn't drive yet; this object is left out")  # fmt: skip
            return None
        p = _get(v, "primitive")
        if not (isinstance(p, str) and p in PRIMITIVES):
            self.error([*path, "primitive"], f"must be one of {', '.join(PRIMITIVES)}")
            return None

        def length(key: str, dflt: float) -> float | None:
            return dflt if key not in v else self._positive_length(v[key], [*path, key])

        known = {
            "box": ["size"],
            "sphere": ["radius"],
            "cylinder": ["radius", "height"],
            "cone": ["radius", "height"],
            "torus": ["radius", "tube"],
            "plane": ["size"],
        }
        for key in js_keys(v):
            if key != "primitive" and key not in known[p]:
                self.warn([*path, key], f"isn't a {p} field; expected {', '.join(known[p])}")
        if p == "box":
            size: Any
            if "size" not in v:
                size = [1, 1, 1]
            elif (
                not isinstance(v["size"], dict | list) and v["size"] is not None
            ):  # typeof !== "object"
                size = length("size", 1)
            else:
                size = self._vec3(v["size"], [*path, "size"], self._positive_length)
            if size is None:
                return None
            return {"primitive": "box", "size": size if isinstance(size, list) else [size, size, size]}  # fmt: skip
        if p == "sphere":
            radius = length("radius", 0.5)
            return None if radius is None else {"primitive": "sphere", "radius": radius}
        if p in ("cylinder", "cone"):
            radius = length("radius", 0.5)
            height = length("height", 1)
            if radius is None or height is None:
                return None
            return {"primitive": p, "radius": radius, "height": height}
        if p == "torus":
            radius = length("radius", 0.5)
            tube = length("tube", 0.15)
            if radius is None or tube is None:
                return None
            return {"primitive": "torus", "radius": radius, "tube": tube}
        # plane
        if "size" not in v:
            return {"primitive": "plane", "size": [1, 1]}
        if not isinstance(v["size"], list) or len(v["size"]) != 2:
            self.error([*path, "size"], "must be [width, depth]")
            return None
        w = self._positive_length(v["size"][0], [*path, "size", 0])
        d = self._positive_length(v["size"][1], [*path, "size", 1])
        return None if w is None or d is None else {"primitive": "plane", "size": [w, d]}

    def _material(self, v: Any, path: Path) -> dict[str, Any] | None:
        if not self._fields(v, path, ["baseColor", "roughness", "metallic", "emissive", "emissiveStrength", "opacity", "baseColorTexture"]):  # fmt: skip
            return None
        m = dict(DEFAULT_MATERIAL)
        if "baseColor" in v:
            m["baseColor"] = _or(self._color(v["baseColor"], [*path, "baseColor"]), m["baseColor"])
        if "roughness" in v:
            m["roughness"] = _or(self._number(v["roughness"], [*path, "roughness"], 0, 1), m["roughness"])  # fmt: skip
        if "metallic" in v:
            m["metallic"] = _or(self._number(v["metallic"], [*path, "metallic"], 0, 1), m["metallic"])  # fmt: skip
            if 0.1 < m["metallic"] < 0.9:
                self.warn([*path, "metallic"], "is between 0.1 and 0.9; real materials are metal (1) or not (0)")  # fmt: skip
        if "emissive" in v:
            m["emissive"] = _or(self._color(v["emissive"], [*path, "emissive"]), m["emissive"])
        if "emissiveStrength" in v:
            m["emissiveStrength"] = _or(self._number(v["emissiveStrength"], [*path, "emissiveStrength"], 0), m["emissiveStrength"])  # fmt: skip
        if "opacity" in v:
            m["opacity"] = _or(self._number(v["opacity"], [*path, "opacity"], 0, 1), m["opacity"])
        if "baseColorTexture" in v:
            _put(m, "baseColorTexture", self._file(v["baseColorTexture"], [*path, "baseColorTexture"], [".png", ".jpg", ".jpeg", ".webp"]))  # fmt: skip
        return m

    def _light(self, v: Any, path: Path) -> dict[str, Any] | None:
        if not self._fields(v, path, ["type", "color", "intensity", "at", "direction", "target", "angle", "shadow"]):  # fmt: skip
            return None
        kind = _get(v, "type")
        if not isinstance(kind, str) or kind not in ("point", "spot", "directional"):
            self.error([*path, "type"], 'must be "point", "spot" or "directional" (glTF\'s light types)')  # fmt: skip
            return None
        light: dict[str, Any] = {
            "type": kind,
            "color": "#ffffff",
            "intensity": 3 if kind == "directional" else 100,
            "at": [0, 2, 0],
            "direction": [-0.4, -1, -0.3],
            "angle": 30,
            "shadow": False,
        }
        if "color" in v:
            light["color"] = _or(self._color(v["color"], [*path, "color"]), light["color"])
        if "intensity" in v:
            light["intensity"] = _or(self._number(v["intensity"], [*path, "intensity"], 0), light["intensity"])  # fmt: skip
        if "at" in v:
            if kind == "directional":
                self.warn([*path, "at"], "a directional light has no position; use direction")
            light["at"] = self._vec3(v["at"], [*path, "at"], self._length) or light["at"]
        if "direction" in v:
            if kind != "directional":
                self.warn([*path, "direction"], "only directional lights take a direction; aim a spot light with target")  # fmt: skip
            d = self._vec3(v["direction"], [*path, "direction"], self._number)
            if d and all(x == 0 for x in d):
                self.error([*path, "direction"], "can't be [0, 0, 0]")
            elif d:
                light["direction"] = d
        if "target" in v:
            if isinstance(v["target"], str):
                light["target"] = v["target"]
            else:
                _put(light, "target", self._vec3(v["target"], [*path, "target"], self._length))
        if "angle" in v:
            light["angle"] = _or(self._number(v["angle"], [*path, "angle"], 0.1, 90), light["angle"])  # fmt: skip
        if "shadow" in v:
            if isinstance(v["shadow"], bool):
                light["shadow"] = v["shadow"]
            else:
                self.error([*path, "shadow"], "must be true or false")
        return light

    def _layout(self, v: Any, path: Path, objects: dict[str, Any]) -> dict[str, Any] | None:
        """A rule that places copies of one thing: in rows, a grid or an arc, along a path,
        or scattered over an area."""
        if not _is_obj(v):
            self.error(path, "must be an object")
            return None
        kind = _get(v, "kind")
        if not isinstance(kind, str) or kind not in LAYOUT_FIELDS:
            self.error([*path, "kind"], 'must be "rows", "grid", "arc", "along-path" or "scatter"')
            return None
        known = LAYOUT_FIELDS[kind]
        self._fields(v, path, known)
        seated = kind in ("rows", "arc", "grid")
        an = "an" if kind[0] in "aeiou" else "a"
        across = "columns" if kind == "grid" else "seats"
        pitch = "columnPitch" if kind == "grid" else "seatPitch"
        for key in LAYOUT_NEEDS[kind]:
            if _get(v, key) is MISSING:
                self.error([*path, key], f"missing; {an} {kind} layout needs it")
        out: dict[str, Any] = {"kind": kind}
        if (of := _get(v, "of")) is not MISSING:
            if isinstance(of, str) and _has(objects, of):
                out["of"] = of
            elif isinstance(of, str) and not any(of.lower().endswith(k) for k in SOURCE_KINDS):
                self.error([*path, "of"], f'no object named "{of}", and not a model file')
            else:
                _put(out, "of", self._file(of, [*path, "of"], SOURCE_KINDS))
        if kind != "along-path" and (at := _get(v, "at")) is not MISSING:
            _put(out, "at", self._vec3(at, [*path, "at"], self._length))
        if (facing := _get(v, "facing")) is not MISSING:
            if isinstance(facing, str):
                if _has(objects, facing):
                    out["facing"] = facing
                else:
                    self.error([*path, "facing"], f'no object named "{facing}"')
            else:
                _put(out, "facing", self._vec3(facing, [*path, "facing"], self._length))
        if not seated:
            self._loose(v, path, kind, out)
        for key in ("rows", across) if seated else ():
            if (n := _get(v, key)) is not MISSING:
                _put(out, key, self._count(n, [*path, key]))
        if "rows" in out and across in out and out["rows"] * out[across] > MAX_PLACED:
            self.error(path, f"places {js_str(out['rows'] * out[across])} objects; at most {js_str(MAX_PLACED)}")  # fmt: skip
        sized = ("rowPitch", pitch, "aisleWidth", *(("radius",) if kind == "arc" else ()))
        for key in sized if seated else ():
            if (n := _get(v, key)) is not MISSING:
                _put(out, key, self._positive_length(n, [*path, key]))
        aisles = _get(v, "aisles") if seated else MISSING
        if aisles is not MISSING:
            if not isinstance(aisles, list) or not all(_is_integer(x) for x in aisles):
                self.error(
                    [*path, "aisles"], f"must be a list of {across[:-1]} numbers, such as [10]"
                )
            else:
                last = out.get(across)
                for i, x in enumerate(aisles):
                    if x < 1 or (last is not None and x >= last) or (i and x <= aisles[i - 1]):
                        self.error([*path, "aisles", i], f"must be from 1 to {js_str(last - 1) if last else 'the last but one'}, each more than the one before")  # fmt: skip
                        break
                else:
                    out["aisles"] = [int(x) for x in aisles]
                if aisles and _get(v, "aisleWidth") is MISSING:
                    self.error([*path, "aisleWidth"], "missing; aisles need a width")
        if (gap := _get(v, "gap")) is not MISSING:
            _put(out, "gap", self._length(gap, [*path, "gap"]))
            if out.get("gap", 0) < 0:
                self.error([*path, "gap"], "can't be less than 0")
                del out["gap"]
        if (count := _get(v, "count")) is not MISSING:
            _put(out, "count", self._count(count, [*path, "count"]))
        names = v.get("names", f"{{of}}-{{row}}{{{across[:-1]}}}" if seated else "{of}-{n}")
        if not seated:
            bad = [w for w in _PLACEHOLDER.findall(names) if w not in ("of", "n")] if isinstance(names, str) else []  # fmt: skip
            if not isinstance(names, str) or "{n}" not in names:
                self.error([*path, "names"], "must be a name with {n} in it")
            elif bad:
                self.error([*path, "names"], f"has {{{bad[0]}}}; {an} {kind} layout's names take {{of}} and {{n}}")  # fmt: skip
            else:
                out["names"] = names
        elif not isinstance(names, str) or not names:
            self.error([*path, "names"], "must be a name with {row}, {" + across[:-1] + "} or {n} in it")  # fmt: skip
        elif bad := [w for w in _PLACEHOLDER.findall(names) if w not in ("of", "row", across[:-1], "n")]:  # fmt: skip
            self.error([*path, "names"], f"has {{{bad[0]}}}; {an} {kind} layout's names take {{of}}, {{row}}, {{{across[:-1]}}} and {{n}}")  # fmt: skip
        elif "{n}" not in names and not ("{row}" in names and f"{{{across[:-1]}}}" in names):
            self.error([*path, "names"], f"must name each one apart: use {{n}}, or both {{row}} and {{{across[:-1]}}}")  # fmt: skip
        else:
            out["names"] = names
        group = v.get("group", path[-1])
        if isinstance(group, str) and all(p.strip() for p in group.split("/")):
            out["group"] = group
        else:
            self.error(
                [*path, "group"], 'must be a path like "Floor 2/Kitchen", with no empty part'
            )
        return out

    def _loose(self, v: Any, path: Path, kind: str, out: dict[str, Any]) -> None:
        """An along-path or scatter layout's own fields, into ``out``."""
        if kind == "along-path":
            points = _get(v, "path")
            if points is not MISSING:
                if not isinstance(points, list) or len(points) < 2:
                    self.error([*path, "path"], "must be a list of two or more points, such as [[0, 0, 0], [10, 0, 0]]")  # fmt: skip
                else:
                    got = [self._vec3(p, [*path, "path", i], self._length) for i, p in enumerate(points)]  # fmt: skip
                    if all(g is not None for g in got):
                        out["path"] = got
            if (n := _get(v, "pitch")) is not MISSING:
                _put(out, "pitch", self._positive_length(n, [*path, "pitch"]))
            if "path" in out and "pitch" in out:
                pts: list[Any] = out["path"]
                total = sum(math.hypot(*(q[k] - p[k] for k in range(3))) for p, q in zip(pts, pts[1:], strict=False))  # fmt: skip
                n = math.floor(total / out["pitch"] + 1e-9) + 1
                if n > MAX_PLACED:
                    self.error(path, f"places {js_str(n)} objects; at most {js_str(MAX_PLACED)}")
            return
        area = _get(v, "area")
        if area is not MISSING:
            if not isinstance(area, list) or len(area) != 2:
                self.error([*path, "area"], 'must be a width and a depth, such as ["8m", "5m"]')
            else:
                got = [self._positive_length(x, [*path, "area", i]) for i, x in enumerate(area)]
                if all(g is not None for g in got):
                    out["area"] = got
        if (n := _get(v, "copies")) is not MISSING:
            _put(out, "copies", self._count(n, [*path, "copies"]))
            if out.get("copies", 0) > MAX_PLACED:
                self.error([*path, "copies"], f"at most {js_str(MAX_PLACED)}")
                del out["copies"]
        if (n := _get(v, "spacing")) is not MISSING:
            _put(out, "spacing", self._positive_length(n, [*path, "spacing"]))
        seed = _get(v, "seed")
        if seed is MISSING:
            out["seed"] = 0
        elif _is_integer(seed) and seed >= 0:
            out["seed"] = int(seed)
        else:
            self.error([*path, "seed"], "must be a whole number, 0 or more")

    def _count(self, v: Any, path: Path) -> int | None:
        if not _is_integer(v) or v < 1:
            self.error(path, "must be a whole number, at least 1")
            return None
        return int(v)

    def _environment(self, v: Any, path: Path) -> dict[str, Any]:
        env: dict[str, Any] = {"hdri": "studio", "intensity": 1, "rotate": 0}
        if v is MISSING:
            return env
        if not self._fields(v, path, ["hdri", "intensity", "rotate"]):
            return env
        if "hdri" in v:
            if isinstance(v["hdri"], str) and v["hdri"] in BUILT_IN_HDRIS:
                env["hdri"] = v["hdri"]
            else:
                env["hdri"] = _or(self._file(v["hdri"], [*path, "hdri"], HDRI_KINDS), env["hdri"])
        if "intensity" in v:
            env["intensity"] = _or(self._number(v["intensity"], [*path, "intensity"], 0), env["intensity"])  # fmt: skip
        if "rotate" in v:
            env["rotate"] = _or(self._number(v["rotate"], [*path, "rotate"]), env["rotate"])
        return env

    def _look(self, v: Any, path: Path) -> dict[str, Any]:
        look: dict[str, Any] = {"toneMapping": "pbr-neutral", "exposure": 0}
        if v is MISSING:
            return look
        if not self._fields(v, path, ["toneMapping", "exposure"]):
            return look
        if "toneMapping" in v:
            if isinstance(v["toneMapping"], str) and v["toneMapping"] in ("pbr-neutral", "none"):
                look["toneMapping"] = v["toneMapping"]
            else:
                self.error([*path, "toneMapping"], 'must be "pbr-neutral" (Khronos PBR Neutral, on both renderers) or "none"')  # fmt: skip
        if "exposure" in v:
            look["exposure"] = _or(self._number(v["exposure"], [*path, "exposure"], -10, 10), look["exposure"])  # fmt: skip
        return look

    def _camera(self, v: Any, path: Path) -> dict[str, Any]:
        cam: dict[str, Any] = {"view": "iso", "fit": 0.8, "fov": 35, "size": [1600, 1200], "background": "transparent"}  # fmt: skip
        if v is MISSING:
            return cam
        if not self._fields(v, path, ["view", "fit", "fov", "size", "background", "at", "target"]):
            return cam
        if "view" in v:
            view = v["view"]
            named = isinstance(view, str) and view in VIEWS
            if named or (isinstance(view, list) and len(view) == 2 and all(map(is_number, view))):
                cam["view"] = view
            else:
                self.error([*path, "view"], f"must be one of {', '.join(VIEWS)}, or [azimuth, elevation] in degrees")  # fmt: skip
        if "fit" in v:
            cam["fit"] = _or(self._number(v["fit"], [*path, "fit"], 0.05, 1), cam["fit"])
        if "fov" in v:
            cam["fov"] = _or(self._number(v["fov"], [*path, "fov"], 1, 170), cam["fov"])
        if "size" in v:
            size = v["size"]
            if isinstance(size, list) and len(size) == 2 and all(_is_integer(x) and 0 < x <= 8192 for x in size):  # fmt: skip
                cam["size"] = size
            else:
                self.error([*path, "size"], "must be [width, height] in pixels, up to 8192")
        if "background" in v:
            if v["background"] == "transparent" and isinstance(v["background"], str):
                cam["background"] = "transparent"
            else:
                cam["background"] = _or(self._color(v["background"], [*path, "background"]), cam["background"])  # fmt: skip
        # where it stands and what it looks at: a render stands there; view and fit
        # still frame what's rendered by angle (--view, a sheet, a turntable)
        if "at" in v:
            _put(cam, "at", self._vec3(v["at"], [*path, "at"], self._length))
        if "target" in v:
            _put(cam, "target", self._vec3(v["target"], [*path, "target"], self._length))
            if "at" not in v:
                self.warn([*path, "target"], "does nothing without camera.at")
        return cam

    def _shots(self, raw: dict[str, Any], base: Scene) -> dict[str, Any]:
        """Each shot: its length, its frame rate, its markers, and keys on fields the scene has."""
        v = _get(raw, "shots")
        out: dict[str, Any] = {}
        if v is MISSING:
            return out
        if not _is_obj(v):
            self.error(["shots"], "must be an object keyed by shot name")
            return out
        for name in js_keys(v):
            path: Path = ["shots", name]
            if not SHOT_NAME.fullmatch(name):
                self.error(path, "isn't a shot name: letters, digits, - and _, starting with a letter or digit")  # fmt: skip
            elif name in SHOT_WORDS:
                self.error(path, f"is one of geumul shot's own words ({', '.join(SHOT_WORDS)}); call the shot something else")  # fmt: skip
            else:
                _put(out, name, self._shot(v[name], path, raw, base))
        return out

    def _shot(self, v: Any, path: Path, raw: dict[str, Any], base: Scene) -> dict[str, Any] | None:
        if not self._fields(v, path, ["duration", "fps", "markers", "tracks"]):
            return None
        shot: dict[str, Any] = {"duration": 0, "fps": 24, "markers": [], "tracks": {}}
        duration: float | None = None
        if "duration" not in v:
            self.error([*path, "duration"], "missing; how long the shot is, in seconds")
        elif not is_finite(v["duration"]) or not 0 < v["duration"] <= 3600:
            self.error([*path, "duration"], "must be a number of seconds, more than 0 and up to 3600")  # fmt: skip
        else:
            duration = shot["duration"] = v["duration"]
        if "fps" in v:
            if _is_integer(v["fps"]) and 1 <= v["fps"] <= 120:
                shot["fps"] = v["fps"]
            else:
                self.error([*path, "fps"], "must be a whole number of frames a second, from 1 to 120")  # fmt: skip
        if "markers" in v:
            if not isinstance(v["markers"], list):
                self.error([*path, "markers"], 'must be a list, such as [{ "t": 0.8, "label": "lands" }]')  # fmt: skip
            else:
                for i, m in enumerate(v["markers"]):
                    mp: Path = [*path, "markers", i]
                    if not self._fields(m, mp, ["t", "label"]):
                        continue
                    t = self._time(_get(m, "t"), [*mp, "t"], duration)
                    label = _get(m, "label")
                    if not isinstance(label, str) or not label.strip():
                        self.error([*mp, "label"], "must be a few words")
                    elif t is not None:
                        shot["markers"].append({"t": t, "label": label})
        if "tracks" in v:
            tracks = v["tracks"]
            if not _is_obj(tracks):
                self.error([*path, "tracks"], 'must be an object keyed by path, such as { "camera.at": [...] }')  # fmt: skip
            else:
                for key in js_keys(tracks):
                    _put(shot["tracks"], key, self._track(key, tracks[key], [*path, "tracks", key], duration, raw, base))  # fmt: skip
        return shot

    def _time(self, t: Any, path: Path, duration: float | None) -> float | None:
        """A moment in a shot, in seconds from its start; past its end only warns."""
        if t is MISSING:
            self.error(path, "missing; when, in seconds from the shot's start")
            return None
        if not is_finite(t) or t < 0:
            self.error(path, "must be a number of seconds, 0 or more")
            return None
        if duration is not None and t > duration:
            self.warn(path, f"is past the shot's end ({js_str(duration)} s), so the shot never reaches it")  # fmt: skip
        return t

    def _keyable(self, field: Path, path: Path, base: Scene) -> bool:
        """Whether a track's path names a field a shot can key, on something the scene has."""
        owner = field[0] if field else None
        fields = KEYABLE.get(owner) if isinstance(owner, str) else None
        size = 3 if owner in _NAMED else 2
        if fields is None or len(field) != size or field[-1] not in fields:
            said = "; ".join(f"{_OWNER_WORDS[o]} {_either(f)}" for o, f in KEYABLE.items())
            self.error(path, f"can't be keyed. A shot keys {said}")
            return False
        if owner in _NAMED and str(field[1]) not in base[str(owner)]:
            self.error(path, f'no {str(owner).removesuffix("s")} named "{field[1]}" in the scene')
            return False
        return True

    def _track(
        self,
        key: str,
        keys: Any,
        path: Path,
        duration: float | None,
        raw: dict[str, Any],
        base: Scene,
    ) -> list[Any] | None:
        try:
            field = parse_path(key)
        except ValueError:
            self.error(path, "isn't a path, such as camera.at or objects.chair.rotate")
            return None
        if not self._keyable(field, path, base):
            return None
        if not isinstance(keys, list) or not keys:
            self.error(path, 'must be a list of keys, such as [{ "t": 0, "value": [0, 1, 3] }]')
            return None
        out: list[Any] = []
        last: float | None = None
        for i, k in enumerate(keys):
            kp: Path = [*path, i]
            if not self._fields(k, kp, ["t", "value"]):
                continue
            t = self._time(_get(k, "t"), [*kp, "t"], duration)
            if t is not None and last is not None and t <= last:
                self.error([*kp, "t"], f"must be after the key before it, at {js_str(last)} s")
                t = None
            elif t is not None:
                last = t
            if "value" not in k:
                self.error([*kp, "value"], "missing; what the field is at this moment")
                continue
            value = self._key_value(raw, base, field, k["value"], [*kp, "value"])
            if t is not None and value is not None:
                out.append({"t": t, "value": value})
        return out

    def _key_value(
        self, raw: dict[str, Any], base: Scene, field: Path, value: Any, path: Path
    ) -> Any:
        """A key's value, read as its field is: put in place, its owner checked again."""
        owner_path, name = field[:-1], str(field[-1])
        written = raw
        for seg in owner_path:
            written = _get(written, str(seg)) if _is_obj(written) else MISSING
        owner = {**written, name: value} if _is_obj(written) else {name: value}
        check = _Checker(None, None)
        check.units = self.units
        read: Callable[[Any, Path], Any] = {
            "camera": check._camera,
            "objects": check._object,
            "lights": check._light,
            "materials": check._material,
            "environment": check._environment,
            "look": check._look,
        }[str(field[0])]
        got = read(owner, owner_path)
        here = format_path(field)
        before = len(self.problems)
        for problem in check.problems:
            at = problem["path"]
            if problem["level"] == "error" and (
                at == here or at.startswith((here + ".", here + "["))
            ):
                self.problems.append({**problem, "path": format_path(path) + at[len(here) :]})
        if len(self.problems) > before or not _is_obj(got) or name not in got:
            return None
        out = got[name]
        if field[0] == "objects" and name == "material" and not _has(base["materials"], out):
            self.error(path, f'no material named "{out}" in materials')
            return None
        if field[0] == "lights" and name == "target" and isinstance(out, str) and not _has(base["objects"], out):  # fmt: skip
            self.error(path, f'no object named "{out}"')
            return None
        return out

    def _variants(self, raw: dict[str, Any], base: Scene) -> dict[str, Any]:
        """Each variant names only what differs from the base, and can't add anything."""
        v = _get(raw, "variants")
        if v is MISSING:
            return {}
        if not _is_obj(v):
            self.error(["variants"], "must be an object keyed by variant name")
            return {}
        for name in js_keys(v):
            overrides = v[name]
            path: Path = ["variants", name]
            if not _is_obj(overrides):
                self.error(path, "must be an object of overrides")
                continue
            merged: Any = raw
            if "shots" in overrides:
                self.error([*path, "shots"], "a variant can't hold shots")
            for p, value in _leaves(overrides):
                if p[0] == "variants":
                    self.error([*path, *p], "a variant can't hold variants")
                    continue
                if p[0] == "shots":
                    continue
                if p[0] in ("objects", "lights", "materials") and len(p) >= 2:
                    if p[1] not in base[str(p[0])]:
                        self.error([*path, *p[:2]], f'the base scene has no {str(p[0]).removesuffix("s")} named "{p[1]}"; a variant can only change what\'s there')  # fmt: skip
                        continue
                merged = set_at(merged, p, value)
            check = _Checker(self.exists, self.robots)
            # the base's shots are checked once, above
            check.scene({k: x for k, x in _without_variants(merged).items() if k != "shots"})
            prefix = format_path(path)
            for problem in check.problems:
                if problem["level"] == "error":
                    self.problems.append({**problem, "path": f"{prefix} → {problem['path']}"})
        return v


def _either(kinds: Sequence[str]) -> str:
    """ ".glb or .gltf"; ".glb, .gltf or .urdf"."""
    return " or ".join(kinds) if len(kinds) < 3 else f"{', '.join(kinds[:-1])} or {kinds[-1]}"


def _leaves(o: dict[str, Any], prefix: Path | None = None) -> list[tuple[Path, Any]]:
    """Every leaf of an override object, as (path, value). Lists are leaves."""
    prefix = prefix or []
    out: list[tuple[Path, Any]] = []
    for k in js_keys(o):
        v = o[k]
        if _is_obj(v):
            out.extend(_leaves(v, [*prefix, k]))
        else:
            out.append(([*prefix, k], v))
    return out


def _or(value: Any, default: Any) -> Any:
    """``value ?? default``."""
    return default if value is None else value


def _put(o: dict[str, Any], key: str, value: Any) -> None:
    """``o[key] = value``, where undefined (None here) leaves the key out, as JSON does."""
    if value is not None:
        o[key] = value


def _is_integer(x: Any) -> bool:
    """``Number.isInteger(x)``."""
    return is_finite(x) and float(x).is_integer()


def group_path(group: str | None) -> list[str]:
    """An object's group as its parts, spaces round each trimmed:
    "Floor 2 / Kitchen" → ["Floor 2", "Kitchen"]."""
    return [p.strip() for p in group.split("/")] if group else []
