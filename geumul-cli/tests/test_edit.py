# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""The scene writer: an edit changes the text of the value it names and nothing
else. The same cases as the studio's writer (web/src/scene/scene.test.ts), so
the two write a scene byte for byte alike."""

from __future__ import annotations

import pytest

from geumul.scene.edit import Edit, EditError, apply_scene_edits, parse_assignment
from geumul.scene.validate import read_scene

FILE = """{
  // the logo scene
  "geumul": 1,
  "objects": {
    "net": { "source": "parts/net.glb", "at": [0, "44cm", 0] } // the wire net
  },
  "lights": {
    "key": { "type": "spot", "intensity": 900 /* candela */ }
  }
}
"""


def edit(text: str, path: list, value: object) -> str:
    return apply_scene_edits(text, [Edit(path, value)])


def test_changes_only_the_value_it_names_keeping_comments_and_layout() -> None:
    assert edit(FILE, ["lights", "key", "intensity"], 5) == FILE.replace("900", "5")


def test_writes_a_list_on_one_line() -> None:
    assert edit(FILE, ["objects", "net", "at"], [0, "50cm", 0]) == FILE.replace(
        '[0, "44cm", 0]', '[0, "50cm", 0]'
    )
    assert edit(FILE, ["objects", "net", "at", 1], "1m") == FILE.replace('"44cm"', '"1m"')


def test_adds_a_value_that_isnt_there_indented_as_the_file_is() -> None:
    out = edit(FILE, ["look", "exposure"], 1)
    assert '"look": {\n    "exposure": 1\n  }' in out
    assert "// the wire net" in out
    scene = read_scene(out).scene
    assert scene is not None
    assert scene["look"]["exposure"] == 1


def test_adds_a_key_to_an_object_written_on_one_line_on_that_line() -> None:
    assert edit(FILE, ["lights", "key", "color"], "#fff4e8") == FILE.replace(
        '"intensity": 900 /* candela */ }', '"intensity": 900, "color": "#fff4e8" /* candela */ }'
    )
    empty = '{ "geumul": 1, "look": {} }'
    assert edit(empty, ["look", "exposure"], 1) == '{ "geumul": 1, "look": { "exposure": 1 } }'


def test_adds_a_key_to_an_object_over_many_lines_on_a_line_of_its_own() -> None:
    file = """{
  "materials": {
    "paper": { "baseColor": "#f2efe8", "roughness": 0.9 } // the floor
  }
}
"""
    assert (
        edit(file, ["materials", "wire.red"], {"baseColor": "#f2b600", "roughness": 0.35})
        == """{
  "materials": {
    "paper": { "baseColor": "#f2efe8", "roughness": 0.9 }, // the floor
    "wire.red": { "baseColor": "#f2b600", "roughness": 0.35 }
  }
}
"""
    )
    crlf = file.replace("\n", "\r\n")
    assert edit(crlf, ["materials", "clay"], {"roughness": 1}) == crlf.replace(
        "// the floor\r\n", '// the floor\r\n    "clay": { "roughness": 1 }\r\n'
    ).replace("0.9 } //", "0.9 }, //")


def test_refuses_an_index_into_a_list_that_isnt_there() -> None:
    with pytest.raises(Exception, match=r"no objects\.net\.rotate"):
        edit(FILE, ["objects", "net", "rotate", 0], 5)


def test_reads_path_equals_value_the_way_a_shell_passes_it() -> None:
    assert parse_assignment("materials.wire.roughness=0.2") == Edit(
        ["materials", "wire", "roughness"], 0.2
    )
    assert parse_assignment("lights.key.color=#fff4e8").value == "#fff4e8"
    assert parse_assignment("objects.net.at=[0, 1, 0]").value == [0, 1, 0]
    assert parse_assignment("objects.net.at.1=44cm") == Edit(["objects", "net", "at", 1], "44cm")
    assert parse_assignment("objects.net.visible=false").value is False
    with pytest.raises(EditError, match="path=value"):
        parse_assignment("roughness")
