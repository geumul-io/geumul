# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""The scene validator (geumul/scene/validate.py): against the parity suite's 81
schema cases, and against the studio's (web/src/scene/validate.ts), run by Node,
when it can be: a scene must read the same in the CLI and in the page."""

from __future__ import annotations

import json
import shutil
import subprocess
from pathlib import Path
from typing import Any

import pytest

from geumul.js import stringify
from geumul.scene.paths import MISSING, format_path, get_at, parse_path, set_at
from geumul.scene.robot import RobotFile, robot_file
from geumul.scene.units import to_metres
from geumul.scene.validate import ReadResult, read_scene, variant_scene

REPO = Path(__file__).resolve().parents[2]
FIXTURES = Path(__file__).parent / "fixtures" / "schema"
ROBOT = Path(__file__).parent / "fixtures" / "robot"
URDF = "arm_description/urdf/arm.urdf"
MJCF = "arm_description/arm.xml"
EXPECTED: dict[str, dict[str, Any]] = json.loads((FIXTURES / "expected.json").read_text())
CASES = sorted(p.name for p in FIXTURES.glob("*.scene.json"))
#: What the parity suite's schema project holds besides the cases themselves.
FILES = {
    "models/chair.glb",
    "textures/swatch.png",
    "models/robot-arm.glb",
    "models/ball.glb",
    URDF,
    MJCF,
}


def exists(file: str) -> bool:
    return file in FILES


def robots(file: str) -> RobotFile | None:
    """The parity schema project's robot: the robot tests' arm."""
    return robot_file(ROBOT, ROBOT / file) if file in (URDF, MJCF) else None


def lines(file: str, result: ReadResult, level: str) -> list[str]:
    """As `geumul inspect` prints them."""
    return [
        f"{file} {p['path']}: {p['message']}" if p["path"] else f"{file}: {p['message']}"
        for p in result.problems
        if p["level"] == level
    ]


def test_every_case_is_here() -> None:
    assert len(CASES) == 99
    assert sorted(EXPECTED) == CASES


@pytest.mark.parametrize("case", CASES)
def test_schema_case(case: str) -> None:
    result = read_scene((FIXTURES / case).read_text(), exists=exists, robots=robots)
    want = EXPECTED[case]
    assert lines(case, result, "error") == want["errors"]
    if want["warnings"] is not None:  # inspect prints them only for a scene without errors
        warnings = [line.removeprefix(f"{case} ") for line in lines(case, result, "warn")]
        assert warnings == want["warnings"]
    assert (result.scene is None) == bool(want["errors"])


def test_paths() -> None:
    path: list[str | int] = ["objects", "key light", "at", 1, "0", "$x-y"]
    text = format_path(path)
    assert text == 'objects["key light"].at.1["0"].$x-y'
    assert parse_path(text) == ["objects", "key light", "at", 1, "0", "$x-y"]
    assert format_path([0, "a"]) == "0.a"
    with pytest.raises(ValueError, match="the path is empty"):
        parse_path("")
    with pytest.raises(ValueError, match="can't read the path"):
        parse_path('a["b"')
    root = {"a": [1, 2, 3], "b": None}
    assert get_at(root, ["a", 1]) == 2
    assert get_at(root, ["a", "1"]) == 2
    assert get_at(root, ["b"]) is None
    assert get_at(root, ["c"]) is MISSING
    assert get_at(root, ["b", "x"]) is MISSING
    assert set_at(root, ["a", "0"], 9) == {"a": [9, 2, 3], "b": None}
    assert root["a"] == [1, 2, 3]
    assert list(set_at({"x": 1}, ["10"], 2)) == ["10", "x"]  # JavaScript's key order
    assert set_at(None, [0, "k"], 1) == [{"k": 1}]


def test_lengths() -> None:
    assert to_metres("44cm", "m") == pytest.approx(0.44)
    assert to_metres(" 1.E2 MM ", "m") == pytest.approx(0.1)
    assert to_metres(3, "m") == 3
    assert to_metres(True, "m") == 'must be a length: a number, or a string such as "44cm"'
    # Python's \s and re.I would take these; JavaScript's don't.
    assert isinstance(to_metres("1\x1cm", "m"), str)
    assert isinstance(to_metres("1\u212am", "m"), str)  # the Kelvin sign
    assert to_metres("1\ufeffm", "m") == 1


def test_variant_scene() -> None:
    raw = json.loads((FIXTURES / "valid-everything.scene.json").read_text())
    red = variant_scene(raw, "red", exists=exists)
    assert red is not None and red.scene is not None
    assert red.scene["materials"]["paint"]["baseColor"] == "#c03030"
    assert red.scene["variants"] == {}
    assert variant_scene(raw, "nope") is None


# ── against the TypeScript ───────────────────────────────────────────────────

#: Scenes beyond the cases, for what the cases don't reach.
EDGE = {
    "numbers.scene.json": """{"geumul": 1.0, "units": "cm", "objects": {
        "a": {"build": {"primitive": "box", "size": [0.1, 0.2, "0.3m"]}, "at": [0.1, 0.2, 0.3],
              "scale": 1e-7, "rotate": [1e21, -0, 0.000001]},
        "b": {"build": {"primitive": "torus", "radius": "1e-3km", "tube": ".5in"}, "at": [1, "  -2.5e1 MM ", "1.ft"]},
        "c": {"build": {"primitive": "box", "size": "44cm"}},
        "d": {"build": {"primitive": "plane", "size": ["2ft", 0]}}},
      "lights": {"k": {"type": "spot", "intensity": 1e-7, "angle": 0.05, "target": "a"}},
      "camera": {"fit": 0.04, "fov": 1e300, "size": [1600.0, 1200]}}""",
    "keys.scene.json": """{"geumul": 1, "zz": 1, "10": 1, "0": 1, "objects": {
        "z": {"build": {"primitive": "sphere"}, "material": "1"},
        "10": {"build": {"primitive": "sphere", "radius": 0}},
        "2": {"build": {"primitive": "cone", "nope": 1, "0": 2}, "material": "toString"},
        "0": {"source": "models/chair.glb", "1": true}},
      "materials": {"b": {"metallic": 0.5}, "1": {"opacity": 2}, "a": {"0": 1}},
      "lights": {"x": {"type": "directional", "at": [0, 1, 0], "direction": [0, -0, 0]},
                 "3": {"type": "point", "direction": [0, 1, 0], "target": "constructor"}},
      "variants": {"v": {"objects": {"10": {"at": {"0": "1m", "5": 2}}, "zz": {}}, "x": 1},
                   "2": {"materials": {"1": {"opacity": 0.5}, "q": {"opacity": 1}}}},
      "checks": {"b": 1, "2": [1], "a": {"10": 1, "1": 2}}}""",
    "types.scene.json": """{"geumul": true, "units": null, "up": "+Y", "objects": {
        "a": {"build": {"primitive": "box", "size": null}, "visible": 1, "scale": [1, true, 0]},
        "b": {"build": {"primitive": "box", "size": true}, "material": null},
        "c": {"build": {"primitive": "box", "size": [1, 2]}, "source": null},
        "d": {"build": {"script": "x.py"}}, "e": {"build": []}, "f": {"source": "C:/x.glb"},
        "g": {"source": "a.GLTF"}, "h": {"source": "\u017fx:y.glb"}},
      "materials": {"m": {"baseColor": "#ABCDEF", "emissive": "#ffff", "baseColorTexture": "t.WEBP"}},
      "lights": {"a": {"type": "point", "target": null, "shadow": 0}, "b": {"type": ["point"]}},
      "environment": {"hdri": "Studio", "rotate": null, "x": 1},
      "look": {"toneMapping": "pbr-neutral", "exposure": 10.5},
      "camera": {"view": [1, "2"], "background": "#FFF", "size": [0, 1]},
      "variants": {"v": {"camera": {"view": "top"}, "variants": {"w": {}}}}}""",
    "valid-keys.scene.json": """{"geumul": 1, "objects": {
        "b": {"build": {"primitive": "box", "size": 2}, "at": [0, "1cm", 2], "material": "1"},
        "10": {"build": {"primitive": "sphere"}}, "2": {"source": "models/ball.glb"}},
      "materials": {"z": {}, "1": {"baseColor": "#AbC"}},
      "lights": {"k": {"type": "spot", "target": "10"}, "0": {"type": "directional"}},
      "variants": {"v": {"objects": {"b": {"at": {"1": 5}}, "10": {"visible": false}},
                         "checks": {"5": 1, "c": 2}},
                   "1": {"materials": {"1": {"roughness": 0.1}}}},
      "checks": {"b": 1, "10": 2}}""",
    "valid-layouts.scene.json": """{"geumul": 1, "units": "cm", "objects": {
        "stage": {"build": {"primitive": "box", "size": [600, 60, 300]}, "at": [0, 30, -500]},
        "chair": {"source": "models/chair.glb", "visible": false}},
      "lights": {"k": {"type": "directional"}},
      "layouts": {
        "seating": {"kind": "rows", "of": "chair", "at": [0, 0, 0], "facing": "stage", "rows": 12, "seats": 20,
                    "rowPitch": "95cm", "seatPitch": 55, "aisles": [10], "aisleWidth": "1.2m", "gap": "30cm",
                    "count": 228, "names": "chair-{row}{seat}"},
        "balcony": {"kind": "arc", "of": "models/chair.glb", "at": [0, 300, 400], "facing": [0, 0, -500],
                    "radius": "9m", "rows": 3, "seats": 30, "rowPitch": 100, "seatPitch": 60, "group": "Balcony / Front"},
        "tables": {"kind": "grid", "of": "chair", "at": ["1m", 0, "-2m"], "rows": 2, "columns": 3,
                   "rowPitch": "2m", "columnPitch": "2m", "names": "table-{n}", "gap": 0}}}""",
    "layouts-wrong.scene.json": """{"geumul": 1, "objects": {"chair": {"source": "models/chair.glb"}},
      "layouts": {
        "a": {"kind": "spiral"}, "b": [], "c": {"kind": "rows"},
        "d": {"kind": "rows", "of": "nope", "at": [0, 0], "facing": "stage", "rows": 0, "seats": 2.5,
              "rowPitch": "-1m", "seatPitch": 0, "aisles": [3], "gap": "-1cm", "count": "9", "names": "x", "group": "a//b", "radius": 1},
        "e": {"kind": "grid", "of": "chair", "at": [0, 0, 0], "rows": 200, "columns": 200, "rowPitch": 1, "columnPitch": 1,
              "aisles": [0, 5], "aisleWidth": 1, "names": "t-{row}{seat}"},
        "f": {"kind": "arc", "of": "models/table.glb", "at": [0, 0, 0], "facing": [0, 0, -1], "rows": 2, "seats": 4,
              "rowPitch": 1, "seatPitch": 1, "aisles": [2, 2], "aisleWidth": 1, "names": "s-{row}"},
        "g": {"kind": "rows", "of": "chair", "at": [0, 0, 0], "facing": [0, 0, 1], "rows": 1, "seats": 3,
              "rowPitch": 1, "seatPitch": 1, "aisles": "2", "names": 5}}}""",
    "layouts-loose.scene.json": """{"geumul": 1, "units": "cm", "objects": {
        "stage": {"build": {"primitive": "box", "size": [600, 60, 300]}, "at": [0, 30, -500]},
        "chair": {"source": "models/chair.glb", "visible": false}},
      "layouts": {
        "lamps": {"kind": "along-path", "of": "chair", "path": [[0, 0, 0], ["4m", 0, 0], ["4m", "1ft", "3m"]],
                  "pitch": "1.5m", "facing": "stage", "gap": "10cm", "names": "lamp-{n}", "at": [1, 2, 3]},
        "plants": {"kind": "scatter", "of": "models/chair.glb", "at": [0, 0, "5m"], "area": ["8m", 400],
                   "copies": 20, "spacing": 90, "seed": 7.0, "count": 15, "group": "Garden/Plants"},
        "props": {"kind": "scatter", "of": "chair", "at": [0, 0, 0], "area": [300, 300], "copies": 5, "spacing": "50cm"}}}""",
    "layouts-loose-wrong.scene.json": """{"geumul": 1, "objects": {"chair": {"source": "models/chair.glb"}},
      "layouts": {
        "a": {"kind": "along-path"}, "b": {"kind": "scatter"},
        "c": {"kind": "along-path", "of": "chair", "path": [[0, 0, 0]], "pitch": 0, "names": "p-{row}{seat}", "rows": 3},
        "d": {"kind": "along-path", "of": "chair", "path": [[0, 0, 0], [0, 0], "x"], "pitch": "1m", "names": "p"},
        "e": {"kind": "along-path", "of": "chair", "path": [[0, 0, 0], [100, 0, 0], [100, 0, 100]], "pitch": 0.01},
        "f": {"kind": "scatter", "of": "chair", "at": [0, 0, 0], "area": [1], "copies": 10001, "spacing": -1, "seed": -1},
        "g": {"kind": "scatter", "of": "chair", "at": [0, 0, 0], "area": [1, "0m"], "copies": 0, "spacing": 1, "seed": 1.5},
        "h": {"kind": "scatter", "of": "chair", "at": [0, 0, 0], "area": "2m", "copies": 3, "spacing": 1, "names": 3}}}""",
    "null-env.scene.json": '{"geumul": 1, "environment": null, "look": null, "camera": [], "checks": null, "variants": null}',
    "empty.scene.json": "",
    "array.scene.json": "[1, 2]",
    "null.scene.json": "null",
    "syntax.scene.json": '{\n  "geumul": 1,\n  "ü😀": [1 2],\n  /* open\n',
    "comments.scene.json": '// a scene\n{"geumul": 1, /* c */ "environment": {},}\n',
}

TS_SCRIPT = """
import { readFileSync } from "node:fs";
import { readScene, variantScene } from "{repo}/web/src/scene/validate.ts";
const { files, scenes } = JSON.parse(readFileSync(0, "utf8"));
const exists = (f) => files.includes(f);
const shape = (r) => ({ raw: r.raw ?? null, scene: r.scene ?? null, problems: r.problems });
for (const text of scenes) {
  const r = readScene(text, { exists });
  const variants = {};
  const v = r.raw && typeof r.raw === "object" ? r.raw.variants : undefined;
  if (v && typeof v === "object" && !Array.isArray(v))
    for (const name of Object.keys(v)) variants[name] = shape(variantScene(r.raw, name, { exists }) ?? { problems: [] });
  console.log(JSON.stringify({ ...shape(r), variants }));
}
"""


def _node_runs_ts(tmp: Path) -> bool:
    node = shutil.which("node")
    if not node or not (REPO / "web/src/scene/validate.ts").exists():
        return False
    probe = tmp / "probe.mts"
    probe.write_text("const x: number = 1; console.log(x);\n")
    try:
        return (
            subprocess.run([node, str(probe)], capture_output=True, text=True, timeout=30).stdout
            == "1\n"
        )
    except (OSError, subprocess.TimeoutExpired):
        return False


def _shape(r: ReadResult | None) -> dict[str, Any]:
    if r is None:
        return {"raw": None, "scene": None, "problems": []}
    return {"raw": r.raw, "scene": r.scene, "problems": r.problems}


def _ours(text: str) -> str:
    r = read_scene(text, exists=exists)
    variants: dict[str, Any] = {}
    v = r.raw.get("variants") if isinstance(r.raw, dict) else None
    if isinstance(v, dict):
        for name in v:
            variants[name] = _shape(variant_scene(r.raw, name, exists=exists))
    return stringify({**_shape(r), "variants": variants})


def test_the_typescript_validator_and_ours_agree(tmp_path: Path) -> None:
    if not _node_runs_ts(tmp_path):
        pytest.skip("node can't run the TypeScript sources here")
    script = tmp_path / "validate.mts"
    script.write_text(TS_SCRIPT.replace("{repo}", str(REPO)))
    named = {f"{p.parent.name}/{p.name}": p.read_text() for p in sorted(FIXTURES.rglob("*.scene.json"))}  # fmt: skip
    named.update(EDGE)
    r = subprocess.run(
        ["node", str(script)],
        input=json.dumps({"files": sorted(FILES), "scenes": list(named.values())}),
        capture_output=True,
        text=True,
        timeout=60,
        check=True,
    )
    theirs = r.stdout.splitlines()
    assert len(theirs) == len(named)
    for (name, text), line in zip(named.items(), theirs, strict=True):
        assert _ours(text) == line, name


@pytest.mark.parametrize(
    "group",
    [3, "", "Floor 2//Kitchen", "Floor 2/", "/Floor 2", "Floor 2/ /Kitchen"],
)
def test_a_group_is_a_path_with_no_empty_part(group: object) -> None:
    text = json.dumps(
        {"geumul": 1, "objects": {"a": {"build": {"primitive": "box"}, "group": group}}}
    )
    errors = [(p["path"], p["message"]) for p in read_scene(text).problems if p["level"] == "error"]
    assert errors == [
        ("objects.a.group", 'must be a path like "Floor 2/Kitchen", with no empty part')
    ]


def test_a_group_is_kept_as_written() -> None:
    text = json.dumps(
        {
            "geumul": 1,
            "objects": {"a": {"build": {"primitive": "box"}, "group": " Floor 2 / Kitchen "}},
        }
    )
    scene = read_scene(text).scene
    assert scene is not None
    assert scene["objects"]["a"]["group"] == " Floor 2 / Kitchen "
