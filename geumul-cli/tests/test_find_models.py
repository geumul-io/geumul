# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""geumul find over a project's models: by what they are, with their size and use."""

from __future__ import annotations

import json
import shutil
from pathlib import Path

import pytest

REPO = Path(__file__).resolve().parents[2]
CHAIR = REPO / "parity/project/models/chair.glb"  # 0.48 x 0.505 x 0.48 m


@pytest.fixture
def shop(project: Path, geumul) -> Path:
    (project / "models").mkdir()
    for name in ("OfficeChair_02.glb", "seat-b.glb", "bar_stool.glb", "thing.glb"):
        shutil.copy(CHAIR, project / "models" / name)
    (project / "models/chair-notes.txt").write_text("ideas")
    (project / "scenes").mkdir()
    for n in ("dining", "lobby"):
        scene = {"geumul": 1, "units": "m", "objects": {
            "c1": {"source": "models/OfficeChair_02.glb"},
            "c2": {"source": "models/OfficeChair_02.glb", "at": [1, 0, 0]},
        }}  # fmt: skip
        (project / f"scenes/{n}.scene.json").write_text(json.dumps(scene))
    assert geumul("add", "models/", "--all")[0] == 0
    assert (
        geumul("meta", "models/thing.glb", "category=Floor-Lamp", "description=brass reading lamp")[
            0
        ]
        == 0
    )
    assert geumul("tag", "models/bar_stool.glb", "wooden")[0] == 0
    return project


def found(geumul, *words: str) -> dict[str, dict]:
    code, out, err = geumul("--json", "find", *words)
    assert code == 0, err
    return {m["path"]: m for m in json.loads(out)["matches"]}


def test_find_knows_a_model_by_what_it_is(shop: Path, geumul) -> None:
    # "seat" is a chair's word in the size table: seat-b by its name, and no stool
    assert set(found(geumul, "seat")) == {"models/seat-b.glb"}
    chairs = found(geumul, "chair")
    assert set(chairs) == {
        "models/OfficeChair_02.glb",
        "models/seat-b.glb",
        "models/chair-notes.txt",
    }
    assert chairs["models/OfficeChair_02.glb"]["model"]["category"] == "office chair"
    assert (
        "model" not in chairs["models/chair-notes.txt"]
    )  # a text file is found, but isn't a model
    # tags and metadata, every word
    assert set(found(geumul, "wooden", "stool")) == {"models/bar_stool.glb"}
    assert set(found(geumul, "wooden chair")) == set()
    lamp = found(geumul, "brass")["models/thing.glb"]["model"]
    assert lamp["category"] == "floor lamp"  # the table's name, as geumul test reads it
    assert set(found(geumul, "lamp")) == {"models/thing.glb"}


def test_a_found_model_says_its_size_and_how_much_it_is_used(shop: Path, geumul) -> None:
    m = found(geumul, "office")["models/OfficeChair_02.glb"]["model"]
    assert m["size"] == pytest.approx([0.48, 0.505, 0.48], abs=1e-4)
    assert m["uses"] == 2  # two scenes, however many times each places it
    assert m["picture"] is None  # the studio hasn't made one
    # what it is, from its meta or its name
    assert m["category"] == "office chair"
    stool = found(geumul, "stool")["models/bar_stool.glb"]["model"]
    assert (stool["category"], stool["uses"]) == ("stool", 0)
    assert stool["size"] == pytest.approx([0.48, 0.505, 0.48], abs=1e-4)


def test_find_still_finds_scenes_by_name(shop: Path, geumul) -> None:
    assert set(found(geumul, "lobby")) == {"scenes/lobby.scene.json"}
