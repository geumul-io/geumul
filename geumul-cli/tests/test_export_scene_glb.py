# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""`geumul export <scene> --format glb` (issue #179): the CLI's side. The GLB itself is made
in the render page (web/src/render/export-glb.ts, tested there); here the server's answer is
stood in for."""

from __future__ import annotations

import base64
import json
from pathlib import Path
from typing import Any

import pytest

from conftest import LAST, Run
from geumul.server import client

GLB = b"glTF\x02\x00\x00\x00" + b"\x00" * 12


@pytest.fixture
def server(monkeypatch: pytest.MonkeyPatch) -> list[dict[str, Any]]:
    """The geumul server, stood in for: what it was asked, and a GLB back."""
    asked: list[dict[str, Any]] = []

    class Chosen:
        port = 5999
        note = None
        started = False

    def call(port: int, path: str, body: dict[str, Any]) -> tuple[int, dict[str, Any]]:
        asked.append({"path": path, **body})
        return 200, {
            "glb": base64.b64encode(GLB).decode(),
            "objects": 2,
            "groups": 1,
            "lights": 1,
            "leftOut": ["ghost: hidden"],
            "warnings": [],
        }

    monkeypatch.setattr(client, "choose_server", lambda *a, **k: Chosen())
    monkeypatch.setattr(client, "call", call)
    return asked


def scene(project: Path) -> None:
    (project / "scenes").mkdir()
    (project / "scenes/kitchen.scene.json").write_text(
        json.dumps({
            "geumul": 1,
            "objects": {
                "top": {"build": {"primitive": "box"}, "group": "Room / Table"},
                "ghost": {"build": {"primitive": "box"}, "visible": False},
            },
        })
    )  # fmt: skip


def test_a_scene_as_one_glb_beside_it(
    project: Path, geumul: Run, server: list[dict[str, Any]]
) -> None:
    scene(project)
    code, out, err = geumul("export", "kitchen", "--format", "glb")
    assert code == 0, err
    dest = project / "scenes/kitchen.glb"
    got = json.loads(out)
    assert got["glb"] == str(dest)
    assert dest.read_bytes() == GLB
    assert server == [
        {
            "path": "/api/export-scene",
            "root": str(project),
            "target": "kitchen",
            "cwd": str(project),
        }
    ]
    assert "[geumul] warn: not in it: ghost: hidden" in err
    assert LAST["command"] == "export"
    assert (got["objects"], got["groups"], got["lights"]) == (2, 1, 1)
    # there already: refused, then written over with --force
    code, _, err = geumul("export", "kitchen", "--format", "glb")
    assert code != 0 and "is there already. Pass --force" in err
    code, _, err = geumul("export", "kitchen", "--format", "glb", "--force", "--variant", "night")
    assert code == 0, err
    assert server[-1]["variant"] == "night"


def test_json_and_out(project: Path, geumul: Run, server: list[dict[str, Any]]) -> None:
    scene(project)
    code, out, err = geumul("--json", "export", "kitchen", "--format", "glb", "--out", "dist/k.glb")
    assert code == 0, err
    got = json.loads(out)
    assert got["glb"] == str(project / "dist/k.glb")
    assert got | {"glb": None, "file": None} == {
        "glb": None,
        "file": None,
        "bytes": len(GLB),
        "objects": 2,
        "groups": 1,
        "lights": 1,
        "leftOut": ["ghost: hidden"],
        "warnings": [],
    }
    assert (project / "dist/k.glb").read_bytes() == GLB


@pytest.mark.parametrize(
    ("flags", "says"),
    [
        (["--scale", "2"], "--scale is for a model's export"),
        (["--add"], "--add is for a model's export"),
        (["--out", "k.usdz"], "--format glb writes a .glb file, not k.usdz"),
    ],
)
def test_what_a_scenes_glb_refuses(
    project: Path, geumul: Run, server: list[dict[str, Any]], flags: list[str], says: str
) -> None:
    scene(project)
    code, _, err = geumul("export", "kitchen", "--format", "glb", *flags)
    assert code != 0 and says in err, err
    assert server == []
