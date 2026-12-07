# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""`geumul mv` with USD (GEUMUL_USD=1): a USD scene's sources change through the
USD writer, a USD scene moves with its layers (their paths made relative to
where they are now), and another tool's USD model isn't parted from its files."""

from __future__ import annotations

import shutil
from pathlib import Path

import pytest

pytest.importorskip("pxr")

from pxr import Sdf, Usd  # noqa: E402

from geumul.scene import usd  # noqa: E402
from geumul.scene.files import find_scenes, read_log  # noqa: E402

REPO = Path(__file__).resolve().parents[2]


@pytest.fixture
def lineup(project: Path, monkeypatch: pytest.MonkeyPatch, geumul) -> Path:
    monkeypatch.setenv(usd.ENV, "1")
    shutil.copytree(REPO / "parity/project/models", project / "models")
    (project / "scenes").mkdir()
    shutil.copy(REPO / "parity/project/scenes/lineup.scene.json", project / "scenes")
    assert geumul("convert", "lineup")[0] == 0
    assert geumul("add", "models")[0] == 0
    return project


def test_a_folder_move_changes_a_usd_scene_s_sources(lineup: Path, geumul) -> None:
    before = usd.read(lineup / "scenes/lineup.scene.usda")
    code, _, err = geumul("mv", "models", "kit/")
    assert code == 0, err
    after = usd.read(lineup / "scenes/lineup.scene.usda")
    assert after["objects"]["ball"]["source"] == "kit/models/ball.glb"
    assert after["objects"]["arm"]["source"] == "kit/models/robot-arm.glb"
    after["objects"]["ball"]["source"] = before["objects"]["ball"]["source"]
    after["objects"]["arm"]["source"] = before["objects"]["arm"]["source"]
    assert after == before
    base = Usd.Stage.Open(str(lineup / "scenes/lineup/base.usda"))
    attr = base.GetPrimAtPath("/World/Objects/ball").GetAttribute("geumul:source")
    assert attr.Get() == "kit/models/ball.glb"
    assert read_log(lineup, find_scenes(lineup)[0])[-1]["to"] == "kit/models/ball.glb"


@pytest.mark.parametrize("to", ["scenes/row.scene.usda", "scenes/old/lineup.scene.usda"])
def test_a_usd_scene_moves_with_its_layers(lineup: Path, geumul, to: str) -> None:
    before = usd.read(lineup / "scenes/lineup.scene.usda")
    code, _, err = geumul("mv", "scenes/lineup.scene.usda", to)
    assert code == 0, err
    top = lineup / to
    name = top.name[: -len(usd.SUFFIX)]
    assert (top.parent / name / "base.usda").exists()
    assert (top.parent / f"{name}.scene.json").exists()  # the scene it came from, still hidden
    assert not (lineup / "scenes/lineup").exists()
    assert [s.rel for s in find_scenes(lineup)] == [to]
    assert usd.read(top) == before
    layer = Sdf.Layer.FindOrOpen(str(top))  # held while its spec is read
    refs = layer.GetPrimAtPath("/World").referenceList
    assert [r.assetPath for r in refs.GetAddedOrExplicitItems()] == [f"./{name}/base.usda"]
    stage = Usd.Stage.Open(str(top))
    assert stage.GetPrimAtPath("/World/Objects/ball").IsValid()


def test_another_tool_s_usd_model_is_not_parted_from_its_files(project: Path, geumul) -> None:
    kit = project / "kit"
    kit.mkdir()
    (kit / "wood.png").write_bytes(b"\x89PNG\r\n\x1a\n")
    layer = Sdf.Layer.CreateNew(str(kit / "table.usda"))
    prim = Sdf.PrimSpec(layer, "Table", Sdf.SpecifierDef, "Xform")
    Sdf.AttributeSpec(prim, "texture", Sdf.ValueTypeNames.Asset).default = Sdf.AssetPath(
        "./wood.png"
    )
    layer.Save()
    code, _, err = geumul("mv", "kit/table.usda", "table.usda")
    assert code != 0 and "kit/table.usda uses kit/wood.png" in err
    code, _, err = geumul("mv", "kit/wood.png", "wood.png")
    assert code != 0 and "kit/table.usda uses kit/wood.png" in err
    assert geumul("mv", "kit", "props/kit")[0] == 0
    assert (project / "props/kit/table.usda").exists()
