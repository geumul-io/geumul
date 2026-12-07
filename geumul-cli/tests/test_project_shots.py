# SPDX-License-Identifier: Apache-2.0
"""GET /api/projects lists each scene's shots: the studio, Home and the
project's Shots view read them from there (docs/shots.md)."""

from __future__ import annotations

from pathlib import Path

from geumul.home import project_item
from geumul.scene.files import shots_listed


def _scene(root: Path, name: str, text: str) -> Path:
    f = root / "scenes" / f"{name}.scene.json"
    f.parent.mkdir(parents=True, exist_ok=True)
    f.write_text(text, encoding="utf-8")
    return f


def test_a_project_lists_each_scenes_shots(tmp_path: Path) -> None:
    _scene(
        tmp_path,
        "showroom",
        """// with comments, as a scene may be
{
  "geumul": 1,
  "shots": {
    "push-in": { "duration": 8, "tracks": {} },
    "orbit": { "duration": 2.5 },
  },
}
""",
    )
    _scene(tmp_path, "bare", '{ "geumul": 1 }')
    item = project_item({"slug": "p", "name": "p", "path": str(tmp_path), "addedAt": ""})
    assert item["scenes"] == ["bare", "showroom"]
    # only scenes with shots, by name, each shot's name and length
    assert item["shots"] == {
        "showroom": [{"name": "push-in", "duration": 8}, {"name": "orbit", "duration": 2.5}]
    }


def test_what_a_listing_passes_over(tmp_path: Path) -> None:
    # a shot without a length, or with a name no link can carry, or a file that isn't JSON
    f = _scene(
        tmp_path,
        "odd",
        '{ "shots": { "ok": { "duration": 3 }, "no length": { "duration": 1 }, "x": {}, "y": { "duration": true } } }',
    )
    assert shots_listed(f) == [{"name": "ok", "duration": 3}]
    assert shots_listed(_scene(tmp_path, "broken", '{ "shots": ')) == []
    assert shots_listed(tmp_path / "scenes" / "gone.scene.json") == []
    item = project_item(
        {"slug": "p", "name": "p", "path": str(tmp_path / "nowhere"), "addedAt": ""}
    )
    assert item["missing"] and item["shots"] == {}
