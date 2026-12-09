# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""`geumul mv` for files, folders and several assets: the files move, each asset
stays itself, every scene naming a moved file is changed (and logs it), and a
move that would break a scene or a robot is refused with nothing moved."""

from __future__ import annotations

import json
import shutil
from pathlib import Path

import pytest

from geumul.assets.moving import written_as
from geumul.assets.store import AssetError, AssetStore
from geumul.scene.files import find_scenes, read_log

REPO = Path(__file__).resolve().parents[2]
ROBOT = Path(__file__).parent / "fixtures/robot/arm_description"


@pytest.fixture
def lineup(project: Path, geumul) -> Path:
    shutil.copytree(REPO / "parity/project/models", project / "models")
    (project / "scenes").mkdir()
    shutil.copy(REPO / "parity/project/scenes/lineup.scene.json", project / "scenes")
    assert geumul("add", "models")[0] == 0
    return project


def scene(project: Path, name: str = "scenes/lineup.scene.json") -> dict:
    from geumul.scene import jsonc

    return jsonc.parse((project / name).read_text(), allow_trailing_comma=True)


def ids(project: Path) -> dict[str, str]:
    return {a.path: a.id for a in AssetStore(project).log.in_use()}


def test_written_as_keeps_the_form_a_scene_used() -> None:
    assert written_as("models/a.glb", "props/a.glb", "scenes/s.scene.json") == "props/a.glb"
    assert written_as("../models/a.glb", "props/a.glb", "scenes/s.scene.json") == "../props/a.glb"
    assert written_as("./a.glb", "scenes/kit/a.glb", "scenes/s.scene.json") == "./kit/a.glb"
    assert written_as("./a.glb", "a.glb", "s.scene.json") == "./a.glb"


def test_a_folder_moves_with_its_assets_and_the_scene_follows(lineup: Path, geumul) -> None:
    before = ids(lineup)
    (lineup / "models/notes.txt").write_text("not an asset")
    code, out, err = geumul("mv", "models", "kit/")
    assert code == 0, err
    got = json.loads(out)
    assert got["moved"] == [{"from": "models", "path": "kit/models"}]
    assert got["scenes"] == [{"scene": "lineup", "file": "scenes/lineup.scene.json", "changes": 2}]
    assert (lineup / "kit/models/notes.txt").exists() and not (lineup / "models").exists()
    assert ids(lineup) == {p.replace("models/", "kit/models/", 1): i for p, i in before.items()}
    raw = scene(lineup)
    assert raw["objects"]["arm"]["source"] == "kit/models/robot-arm.glb"
    assert raw["objects"]["ball"]["source"] == "kit/models/ball.glb"
    log = read_log(lineup, find_scenes(lineup)[0])
    assert {e["path"] for e in log[-2:]} == {"objects.arm.source", "objects.ball.source"}
    assert log[-1]["from"] == "models/ball.glb" and log[-1]["to"] == "kit/models/ball.glb"


def test_the_scene_file_text_changes_only_where_a_path_does(lineup: Path, geumul) -> None:
    file = lineup / "scenes/lineup.scene.json"
    file.write_text("// the lineup\n" + file.read_text())
    before = file.read_text()
    assert geumul("mv", "models/ball.glb", "models/toys/")[0] == 0
    after = file.read_text()
    assert after.startswith("// the lineup\n")
    assert after == before.replace('"models/ball.glb"', '"models/toys/ball.glb"')


def test_one_asset_says_what_it_always_has_and_the_scenes(lineup: Path, geumul) -> None:
    code, out, _ = geumul("--json", "mv", "models/ball.glb", "models/toys/")
    assert code == 0
    got = json.loads(out)
    assert {k: got[k] for k in ("from", "path", "op")} == {
        "from": "models/ball.glb",
        "path": "models/toys/ball.glb",
        "op": "move",
    }
    assert got["scenes"] == [{"scene": "lineup", "file": "scenes/lineup.scene.json", "changes": 1}]


def test_several_assets_go_into_a_folder(lineup: Path, geumul) -> None:
    code, out, _ = geumul("mv", "models/ball.glb", "models/chair.glb", "props")
    assert code == 0
    assert json.loads(out)["moved"] == [
        {"from": "models/ball.glb", "path": "props/ball.glb"},
        {"from": "models/chair.glb", "path": "props/chair.glb"},
    ]
    assert scene(lineup)["objects"]["ball"]["source"] == "props/ball.glb"


def test_a_scene_that_moves_rewrites_its_own_relative_paths(lineup: Path, geumul) -> None:
    file = lineup / "scenes/lineup.scene.json"
    file.write_text(file.read_text().replace('"models/ball.glb"', '"../models/ball.glb"'))
    assert geumul("mv", "scenes/lineup.scene.json", "scenes/old/")[0] == 0
    raw = scene(lineup, "scenes/old/lineup.scene.json")
    assert raw["objects"]["ball"]["source"] == "../../models/ball.glb"
    assert raw["objects"]["arm"]["source"] == "models/robot-arm.glb"  # from the top: as it was


def test_a_variant_s_paths_change_too(lineup: Path, geumul) -> None:
    file = lineup / "scenes/lineup.scene.json"
    raw = scene(lineup)
    raw.setdefault("variants", {})["swap"] = {"objects": {"ball": {"source": "models/chair.glb"}}}
    file.write_text(json.dumps(raw, indent=2))
    assert geumul("mv", "models/chair.glb", "props/")[0] == 0
    assert scene(lineup)["variants"]["swap"]["objects"]["ball"]["source"] == "props/chair.glb"


def test_a_renamed_scene_takes_its_change_log(lineup: Path, geumul) -> None:
    assert geumul("set", "lineup", "objects.ball.at=[1,2,3]")[0] == 0
    # (that change made the scene USD)
    assert geumul("mv", "scenes/lineup.scene.usda", "scenes/row.scene.usda")[0] == 0
    (ref,) = find_scenes(lineup)
    assert ref.name == "row"
    assert read_log(lineup, ref)[0]["path"] == "objects.ball.at"
    assert not (lineup / ".geumul/studio/lineup.log.jsonl").exists()


def test_refused_when_another_scene_would_be_renamed(lineup: Path, geumul) -> None:
    (lineup / "other").mkdir()
    shutil.copy(lineup / "scenes/lineup.scene.json", lineup / "other/row.scene.json")
    code, _, err = geumul("mv", "other/row.scene.json", "other/lineup.scene.json")
    assert code != 0
    assert "would rename the scene lineup to scenes~lineup" in err
    assert (lineup / "other/row.scene.json").exists()


def test_refused_when_a_scene_does_not_read(lineup: Path, geumul) -> None:
    (lineup / "scenes/broken.scene.json").write_text("{ not json")
    code, _, err = geumul("mv", "models", "kit/")
    assert code != 0
    assert "scenes/broken.scene.json doesn't read" in err
    assert (lineup / "models/ball.glb").exists() and not (lineup / "kit").exists()


@pytest.mark.parametrize(
    ("given", "to", "says"),
    [
        ("models", "models/inner/", "can't move into itself"),
        ("models/ball.glb", "models/chair.glb", "already exists"),
        ("models/ball.glb", "models/ball.glb", "already there"),
    ],
)
def test_refused_moves(lineup: Path, geumul, given: str, to: str, says: str) -> None:
    code, _, err = geumul("mv", given, to)
    assert code != 0 and says in err


def test_a_robot_and_its_meshes_move_together_or_not_at_all(project: Path, geumul) -> None:
    shutil.copytree(ROBOT, project / "arm_description")
    # the MuJoCo file names base.stl from its own folder (meshdir="meshes")
    code, _, err = geumul("mv", "arm_description/arm.xml", "arm.xml")
    assert code != 0 and "leave arm_description/arm.xml without meshes/base.stl" in err
    assert (project / "arm_description/arm.xml").exists() and not (project / "arm.xml").exists()
    code, _, err = geumul("mv", "arm_description/meshes", "meshes")
    assert code != 0 and "without" in err and "base.stl" in err
    assert geumul("mv", "arm_description", "robots/")[0] == 0
    assert (project / "robots/arm_description/meshes/base.stl").exists()


def test_a_failed_scene_write_takes_the_whole_move_back(
    lineup: Path, geumul, monkeypatch: pytest.MonkeyPatch
) -> None:
    from geumul.assets import moving

    def fail(*_: object) -> None:
        raise OSError("disk full")

    monkeypatch.setattr(moving, "_write", fail)
    before = ids(lineup)
    code, _, _ = geumul("mv", "models", "kit/")
    assert code != 0
    assert (lineup / "models/ball.glb").exists() and not (lineup / "kit/models").exists()
    assert ids(lineup) == before
    assert scene(lineup)["objects"]["ball"]["source"] == "models/ball.glb"


def test_the_app_s_folder_operations(lineup: Path) -> None:
    from geumul.assets.moving import folders
    from geumul.assets.ops import perform

    store = AssetStore(lineup)
    (lineup / "node_modules/x").mkdir(parents=True)
    assert perform(store, "mkdir", {"path": "models/props"}, "julia") == (
        {"path": "models/props"},
        [],
    )
    assert folders(store) == [
        {"path": "models", "empty": False},
        {"path": "models/props", "empty": True},
        {"path": "scenes", "empty": False},
    ]
    # paths from the top, as the app sends them, and the asset's id comes back for the live push
    got, ids = perform(store, "mv", {"assets": ["models/ball.glb"], "to": "models/props"}, "julia")
    assert got["path"] == "models/props/ball.glb" and ids == [got["id"]]
    with pytest.raises(AssetError, match="isn't empty"):
        perform(store, "rmdir", {"path": "models/props"}, "julia")
    perform(store, "mv", {"assets": ["models/props/ball.glb"], "to": "models/"}, "julia")
    assert perform(store, "rmdir", {"path": "models/props"}, "julia")[0] == {"path": "models/props"}
    with pytest.raises(AssetError, match="already exists"):
        perform(store, "mkdir", {"path": "models"}, "julia")


@pytest.mark.parametrize("op", ["mkdir", "rmdir"])
@pytest.mark.parametrize(
    ("path", "says"),
    [
        ("../outside", "outside the project"),
        ("/tmp/outside", "outside the project"),
        ("models/../../outside", "outside the project"),
        (".geumul/x", "Geumul's or git's own"),
        (".git/x", "Geumul's or git's own"),
        ("out/x", "outside the project"),  # out links outside
        ("geu/x", "Geumul's or git's own"),  # geu links to .geumul
    ],
)
def test_the_app_s_folder_operations_stay_in_the_project(
    lineup: Path, tmp_path_factory: pytest.TempPathFactory, op: str, path: str, says: str
) -> None:
    from geumul.assets.ops import perform

    outside = tmp_path_factory.mktemp("outside")
    (outside / "x").mkdir()
    (lineup / "out").symlink_to(outside, target_is_directory=True)
    (lineup / ".geumul").mkdir(exist_ok=True)
    (lineup / ".geumul/x").mkdir(exist_ok=True)
    (lineup / "geu").symlink_to(lineup / ".geumul", target_is_directory=True)
    with pytest.raises(AssetError, match=says):
        perform(AssetStore(lineup), op, {"path": path}, "julia")
    assert (outside / "x").is_dir() and not (outside / "y").exists()
    assert (lineup / ".geumul/x").is_dir()


def test_rmdir_refuses_a_link_and_a_file(
    lineup: Path, tmp_path_factory: pytest.TempPathFactory
) -> None:
    from geumul.assets.ops import perform

    empty = lineup / "models/empty"
    empty.mkdir()
    (lineup / "models/link").symlink_to(empty, target_is_directory=True)
    store = AssetStore(lineup)
    with pytest.raises(AssetError, match="isn't a folder"):
        perform(store, "rmdir", {"path": "models/link"}, "julia")
    with pytest.raises(AssetError, match="isn't a folder"):
        perform(store, "rmdir", {"path": "models/ball.glb"}, "julia")
    assert empty.is_dir() and (lineup / "models/ball.glb").exists()


def test_a_move_doesn_t_go_out_through_a_link(
    lineup: Path, tmp_path_factory: pytest.TempPathFactory, geumul
) -> None:
    outside = tmp_path_factory.mktemp("outside")
    (lineup / "out").symlink_to(outside, target_is_directory=True)
    code, _, err = geumul("mv", "models/ball.glb", "out/")
    assert code != 0 and "outside the project" in err
    assert (lineup / "models/ball.glb").exists() and not (outside / "ball.glb").exists()
