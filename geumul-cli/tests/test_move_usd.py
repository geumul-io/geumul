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


def _texture(lineup: Path) -> Sdf.Layer:
    """A texture the base layer names from its own folder, as the writer writes one (#165)."""
    (lineup / "textures").mkdir()
    (lineup / "textures/wood.png").write_bytes(b"\x89PNG\r\n\x1a\n")
    layer = Sdf.Layer.FindOrOpen(str(lineup / "scenes/lineup/base.usda"))
    attr = Sdf.AttributeSpec(layer.GetPrimAtPath("/World"), "test:wood", Sdf.ValueTypeNames.Asset)
    attr.default = Sdf.AssetPath("../../textures/wood.png")
    layer.Save()
    return layer


def _wood(top: Path) -> tuple[str, str]:
    stage = Usd.Stage.Open(str(top))  # held while its prim is read
    attr = stage.GetPrimAtPath("/World").GetAttribute("test:wood").Get()
    return attr.path, attr.resolvedPath


def test_a_folder_move_s_layers_change_and_are_taken_back(
    lineup: Path, geumul, monkeypatch: pytest.MonkeyPatch
) -> None:
    from geumul.assets import moving

    _texture(lineup)
    # named from the scene's folder, so the move edits it, and the edit fails
    code, _, err = geumul("set", "lineup", 'objects.ball.source="../models/ball.glb"')
    assert code == 0, err
    assert geumul("mv", "scenes", "kit/scenes")[0] == 0
    path, resolved = _wood(lineup / "kit/scenes/lineup.scene.usda")
    assert path == "../../../textures/wood.png" and resolved
    assert geumul("mv", "kit/scenes", "scenes")[0] == 0

    def fail(*_: object) -> None:
        raise OSError("disk full")

    monkeypatch.setattr(moving, "_write", fail)
    assert geumul("mv", "scenes", "kit/scenes")[0] != 0
    assert not (lineup / "kit/scenes").exists()
    path, resolved = _wood(lineup / "scenes/lineup.scene.usda")
    assert path == "../../textures/wood.png" and resolved == str(lineup / "textures/wood.png")


def test_layers_never_changed_are_not_taken_back(
    lineup: Path, geumul, monkeypatch: pytest.MonkeyPatch
) -> None:
    from geumul.assets import moving

    _texture(lineup)
    # where the texture's path leads when read from the wrong folder (scenes/deep/row/)
    (lineup / "scenes/textures").mkdir()
    (lineup / "scenes/textures/wood.png").write_bytes(b"\x89PNG\r\n\x1a\n")

    def fail(*_: object) -> None:
        raise OSError("a robot check failed")

    monkeypatch.setattr(moving, "_check_robots", fail)  # before any layer is touched
    assert geumul("mv", "scenes/lineup.scene.usda", "scenes/deep/row.scene.usda")[0] != 0
    assert _wood(lineup / "scenes/lineup.scene.usda")[0] == "../../textures/wood.png"


def test_a_usd_scene_s_move_is_undone_with_its_layers(lineup: Path, geumul) -> None:
    _texture(lineup)
    before = usd.read(lineup / "scenes/lineup.scene.usda")
    base = (lineup / "scenes/lineup/base.usda").read_text()
    assert geumul("mv", "scenes", "kit/scenes")[0] == 0
    assert geumul("mv", "models", "kit/")[0] == 0
    assert geumul("mv", "--undo")[0] == 0  # models back
    assert geumul("mv", "--undo")[0] == 0  # scenes back
    assert usd.read(lineup / "scenes/lineup.scene.usda") == before
    assert (lineup / "scenes/lineup/base.usda").read_text() == base
    assert _wood(lineup / "scenes/lineup.scene.usda") == (
        "../../textures/wood.png",
        str(lineup / "textures/wood.png"),
    )
    assert not (lineup / "kit").exists()
