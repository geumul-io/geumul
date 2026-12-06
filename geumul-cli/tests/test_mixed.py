# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""The TypeScript and Python CLIs on the same projects, while both exist: the
same commands make the same files (the log, the objects, the stats and stat
caches, .gitignore) and print the same results, and each reads what the other
wrote. Ids and times differ run to run, so they're numbered and blanked first.
Runs bin/geumul.mjs with Node; skipped where Node can't run it."""

from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
import sys
import time
from pathlib import Path
from typing import Any

import pytest

from geumul.assets.store import AssetStore

REPO = Path(__file__).resolve().parents[2]
TS_BIN = REPO / "bin/geumul.mjs"
LOGO = REPO / "assets/logo/geumul-logo.glb"


def _node_ok() -> bool:
    node = shutil.which("node")
    if not node or not TS_BIN.exists() or not (REPO / "node_modules").exists() or not LOGO.exists():
        return False
    r = subprocess.run([node, str(TS_BIN), "--version"], capture_output=True, text=True, timeout=60)
    return r.returncode == 0


#: In CI (which installs Node and the packages for this) a skip would hide a broken check, so it runs and fails.
pytestmark = pytest.mark.skipif(
    not os.environ.get("CI") and not _node_ok(), reason="node can't run the TypeScript CLI here"
)

#: A small glTF with one mesh and two clips: its stats carry sizes and clip lengths.
ANIMATED = {
    "asset": {"version": "2.0"},
    "scene": 0,
    "scenes": [{"nodes": [0]}],
    "nodes": [{"name": "body", "mesh": 0, "scale": [1, 2, 0.5], "translation": [0.1, 0, 0]}],
    "meshes": [{"name": "body", "primitives": [{"attributes": {"POSITION": 0}, "material": 0}]}],
    "materials": [
        {"name": "skin", "pbrMetallicRoughness": {"baseColorFactor": [0.5, 0.2, 0.1, 1]}}
    ],
    "accessors": [
        {
            "count": 36,
            "type": "VEC3",
            "componentType": 5126,
            "min": [-0.05, 0, -0.0194],
            "max": [0.05, 0.3, 0.0194],
        },
        {"count": 3, "type": "SCALAR", "componentType": 5126, "min": [0], "max": [1.2345]},
        {"count": 3, "type": "SCALAR", "componentType": 5126, "min": [0], "max": [0.5]},
    ],
    "animations": [
        {
            "name": "walk",
            "samplers": [{"input": 1, "output": 1}],
            "channels": [{"sampler": 0, "target": {"node": 0}}],
        },
        {"name": "idle", "samplers": [{"input": 2, "output": 2}], "channels": []},
    ],
}


def _project(root: Path) -> Path:
    (root / "models").mkdir(parents=True)
    subprocess.run(["git", "init", "-q", str(root)], check=True)
    shutil.copyfile(LOGO, root / "models/logo.glb")
    (root / "models/walker.gltf").write_text(json.dumps(ANIMATED))
    (root / "models/readme.txt").write_text("not an asset\n")
    _age(root)
    return root


def _age(root: Path) -> None:
    """Back-dates the working files past the racy window, so their stat keys are kept."""
    past = time.time() - 60
    for p in root.rglob("*"):
        if ".git" not in p.parts and p.is_file():
            os.utime(p, (past, past))


class Cli:
    def __init__(self, lang: str, root: Path, home: Path) -> None:
        self.lang, self.root = lang, root
        self.env = {k: v for k, v in os.environ.items() if not k.startswith("GEUMUL_")}
        self.env |= {
            "GEUMUL_HOME": str(home),
            "GEUMUL_AGENT": "tester",
            "GEUMUL_WRITER": "local",  # never a running server
            "GEUMUL_PORT": "5947",  # never the default 5180
            "TZ": "UTC",
        }

    def __call__(self, *args: str) -> tuple[int, str, list[str]]:
        cmd = ["node", str(TS_BIN)] if self.lang == "ts" else [sys.executable, "-m", "geumul.cli"]
        r = subprocess.run(
            [*cmd, *args], cwd=self.root, env=self.env, capture_output=True, text=True, timeout=120
        )
        return r.returncode, r.stdout, r.stderr.splitlines()


class Norm:
    """Ids numbered in the order they appear; times blanked."""

    def __init__(self) -> None:
        self.ids: dict[str, str] = {}

    def __call__(self, text: str) -> str:
        def number(m: re.Match[str]) -> str:
            return self.ids.setdefault(m.group(1), f"<{len(self.ids) + 1}>")

        text = re.sub(r"(?<=a_|l:)([0-9a-z]{8})\b", number, text)
        text = re.sub(r"\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z", "<time>", text)
        return re.sub(r"\d{4}-\d\d-\d\d \d\d:\d\d", "<when>", text)


def _kind(line: str) -> str:
    m = re.match(r"\[geumul\] ([a-z]+) · \d+ms · (.*)", line)
    return f"{m.group(1)} · {m.group(2)}" if m else line


SESSION: list[tuple[str, ...]] = [
    ("add", "models", "--tag", "hero", "--note", "first", "--json"),
    ("add", "models/readme.txt"),
    ("<edit>",),
    ("add", "models/walker.gltf", "--json"),
    ("tag", "models/logo.glb", "logo", "hero", "--json"),
    ("untag", "models/walker.gltf", "hero"),
    ("restore", "models/walker.gltf", "v1", "--note", "back", "--json"),
    ("mv", "models/logo.glb", "models/brand/", "--json"),
    ("rm", "models/readme.txt", "--delete", "--json"),
    ("assets", "--json"),
    ("assets", "walk"),
    ("versions", "models/walker.gltf", "--json"),
    ("versions", "models/walker.gltf"),
    ("ref", "models/walker.gltf", "--version", "2", "--url", "--json"),
    ("gc", "--dry-run", "--json"),
    ("rm", "nope"),
    ("restore", "models/walker.gltf"),
]


def _session(lang: str, tmp: Path) -> tuple[list[Any], dict[str, str]]:
    root = _project(tmp / lang / "proj")
    cli = Cli(lang, root, tmp / lang / "home")
    norm = Norm()
    said: list[Any] = []
    for step in SESSION:
        if step == ("<edit>",):
            (root / "models/walker.gltf").write_text(
                json.dumps({**ANIMATED, "nodes": [{"name": "body", "mesh": 0}]})
            )
            _age(root)
            continue
        code, out, err = cli(*step)
        said.append((step, code, norm(out), [norm(_kind(e)) for e in err]))
    files: dict[str, str] = {}
    for p in sorted((root / ".geumul").rglob("*")):
        if p.is_file() and not p.name.endswith(".lock"):
            text = p.read_bytes().decode("utf-8", "replace")
            if p.name == "stat-cache.json":  # inodes and mtimes are this run's own
                text = json.dumps(
                    {k: v["h"] for k, v in json.loads(text)["files"].items()}, sort_keys=True
                )
            files[p.relative_to(root).as_posix()] = norm(text)
    return said, files


def test_the_same_commands_make_the_same_files(tmp_path: Path) -> None:
    ts_said, ts_files = _session("ts", tmp_path)
    py_said, py_files = _session("py", tmp_path)
    for t, p in zip(ts_said, py_said, strict=True):
        assert p == t
    assert sorted(py_files) == sorted(ts_files)
    for name, text in ts_files.items():
        assert py_files[name] == text, name
    # The session did make what it should have: stats with clips, and objects.
    assert any(n.startswith(".geumul/stats/") for n in ts_files)
    assert any('"name":"walk","duration":1.234' in t for t in ts_files.values())


def test_each_reads_what_the_other_wrote(tmp_path: Path) -> None:
    root = _project(tmp_path / "proj")
    ts, py = Cli("ts", root, tmp_path / "home"), Cli("py", root, tmp_path / "home")
    assert ts("add", "models/logo.glb", "--json")[0] == 0
    (root / "models/logo.glb").write_bytes(LOGO.read_bytes() + b"\0" * 4)
    _age(root)
    code, out, _ = py("add", "models/logo.glb", "--json")
    assert code == 0
    assert json.loads(out)["assets"][0]["result"] == "version"
    assert py("tag", "models/logo.glb", "brand")[0] == 0
    code, out, _ = ts("versions", "models/logo.glb", "--json")
    assert [v["v"] for v in json.loads(out)["versions"]] == [1, 2]
    code, out, _ = ts("assets", "--json")
    (row,) = json.loads(out)["assets"]
    assert row["tags"] == ["brand"]
    assert row["disk"] == "ok"
    # TypeScript's stat cache and stats, read by Python without hashing or parsing again.
    store = AssetStore(root)
    (mine,) = store.listing()
    assert store.disk.hashed == 0
    assert mine["stats"] == row["stats"]
    # And Python's restore, read back by TypeScript.
    assert py("restore", "models/logo.glb", "v1")[0] == 0
    code, out, _ = ts("versions", "models/logo.glb", "--json")
    assert [(v["v"], v.get("from")) for v in json.loads(out)["versions"]][-1] == (3, "v1")


LONG_LIGHT = json.dumps(
    {
        "type": "point",
        "color": "#fff4e8",
        "intensity": 30,
        "at": [0.4, 1.2, 0.8],
        "shadow": True,
        "angle": 20,
        "target": "cube",
    }
)

SCENE_SESSION: list[tuple[str, ...]] = [
    ("new", "demo", "--json"),
    ("new", "logo", "--from", "models/logo.glb", "--json"),
    ("new", "demo"),
    ("new", "bad name"),
    ("set", "demo", "lights.key.intensity=5", "materials.clay.roughness=0.2", "--json"),
    ("set", "demo", "materials.clay.baseColor=#ff8800", "camera.size=[800, 600]"),
    (
        "set",
        "demo",
        'objects.ball={"build": {"primitive": "sphere", "radius": "5cm"}, "at": [0.3, 0.05, 0]}',
        "--json",
    ),
    (
        "set",
        "demo",
        f"lights.fill={LONG_LIGHT}",
        "--json",
    ),  # too long for one line: jsonc-parser's modify
    ("set", "demo", 'variants.night={"lights": {"key": {"intensity": 0.5}}}', "--json"),
    ("set", "demo", "environment.rotate=90", "look.exposure=-0.5", "--json"),
    ("set", "demo", "lights.key.intensity=5", "--json"),
    ("set", "demo", "materials.clay.roughness=7", "--json"),
    ("set", "demo", "objects.cube.at.5=1"),
    ("set", "demo", "lights.key.intensity"),
    ("set", "nope", "a.b=1"),
    ("set", "scenes/logo.scene.json", "objects.logo.rotate=[0, 90, 0]", "--json"),
    ("changes", "demo", "--json"),
    ("changes", "demo", "--since", "last", "--json"),
    ("changes", "demo", "--since", "yesterday"),
]


def _scene_session(lang: str, tmp: Path) -> tuple[list[Any], dict[str, str]]:
    root = _project(tmp / lang / "proj")
    cli = Cli(lang, root, tmp / lang / "home")
    norm = Norm()
    said = []
    for step in SCENE_SESSION:
        code, out, err = cli(*step)
        said.append(
            (
                step,
                code,
                norm(out.replace(str(root), "<project>")),
                [norm(_kind(e)).replace(str(root), "<project>") for e in err],
            )
        )
    files = {}
    for p in sorted([*(root / "scenes").glob("*"), *(root / ".geumul/studio").glob("*")]):
        files[p.relative_to(root).as_posix()] = norm(p.read_bytes().decode("utf-8"))
    return said, files


def test_the_same_scene_edits_make_the_same_files(tmp_path: Path) -> None:
    ts_said, ts_files = _scene_session("ts", tmp_path)
    py_said, py_files = _scene_session("py", tmp_path)
    for t, p in zip(ts_said, py_said, strict=True):
        assert p == t
    assert sorted(py_files) == sorted(ts_files)
    for name, text in ts_files.items():
        assert py_files[name] == text, name
    assert '"fill": {' in ts_files["scenes/demo.scene.json"]  # the reformatting path ran


def test_each_edits_the_scene_the_other_edited(tmp_path: Path) -> None:
    root = _project(tmp_path / "proj")
    ts, py = Cli("ts", root, tmp_path / "home"), Cli("py", root, tmp_path / "home")
    assert py("new", "demo")[0] == 0
    assert ts("set", "demo", "lights.key.intensity=4")[0] == 0
    assert py("set", "demo", "lights.key.intensity=6", "objects.cube.material=clay")[0] == 0
    code, out, _ = ts("changes", "demo", "--json")
    assert [(c["path"], c.get("from"), c["to"]) for c in json.loads(out)["changes"]] == [
        ("lights.key.intensity", 3, 4),
        ("lights.key.intensity", 4, 6),
    ]
    code, out, _ = py("changes", "demo", "--since", "last", "--json")
    assert json.loads(out)["changes"] == []


def test_inspect_says_the_same(tmp_path: Path) -> None:
    root = _project(tmp_path / "proj")
    ts, py = Cli("ts", root, tmp_path / "home"), Cli("py", root, tmp_path / "home")
    assert py("new", "demo", "--from", "models/logo.glb")[0] == 0
    walker = 'objects.walker={"source": "models/walker.gltf", "at": [0.2, 0, 0], "rotate": [0, 45, 0], "scale": 2}'
    assert (
        py(
            "set",
            "demo",
            walker,
            'lights.rim={"type": "spot", "intensity": 40, "at": [1, 2, 1], "target": "walker"}',
        )[0]
        == 0
    )
    (root / "scenes/bad.scene.json").write_text(
        '{ "geumul": 1, "materials": { "m": { "roughness": 7 } } }'
    )
    for target in (
        "demo",
        "bad",
        "nope",
        "models/logo.glb",
        "models/walker.gltf",
        "scenes/demo.scene.json",
    ):
        for json_flag in ([], ["--json"]):
            t, p = ts("inspect", target, *json_flag), py("inspect", target, *json_flag)
            assert p[0] == t[0], target
            assert p[1] == t[1], target
            assert [_kind(e) for e in p[2]] == [_kind(e) for e in t[2]], target
