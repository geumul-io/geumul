# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""What a message from the app says it's about (lead, c42b5ad6): the reference
with its project, either form read, and the line under the text, held to the
cases the page's reader is held to (schema/context-line.json)."""

from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Any

import pytest

from geumul.assets.ref import parse_ref, token_of
from geumul.context_line import HELPERS, Ref, context_in, context_line, parse_token, pin_mark

SCHEMA = json.loads(
    (Path(__file__).parents[2] / "schema" / "context-line.json").read_text(encoding="utf-8")
)
CASES = SCHEMA["cases"]


@pytest.mark.parametrize("case", [c for c in CASES if "context" in c], ids=lambda c: c["name"])
def test_writes_each_case(case: dict[str, Any]) -> None:
    assert context_line(case["context"], case.get("change")) == case["line"]


@pytest.mark.parametrize(
    ("text", "ref"),
    [
        ("geumul:furniture-studio/7k2p9qxm@v3", Ref("furniture-studio", "a_7k2p9qxm", None, 3)),
        ("geumul:shelf/scene/kitchen", Ref("shelf", None, "kitchen", None)),
        ("geumul:7k2p9qxm", Ref(None, "a_7k2p9qxm", None, None)),
        ("geumul:scene/kitchen", Ref(None, None, "kitchen", None)),
        # always the older scene form, never a project called "scene"
        ("geumul:scene/7k2p9qxm", Ref(None, None, "7k2p9qxm", None)),
        ("geumul:scene/scene/kitchen", Ref("scene", None, "kitchen", None)),
    ],
)
def test_reads_a_reference_in_either_form(text: str, ref: Ref) -> None:
    assert parse_token(text) == ref


def test_a_reference_without_its_version_and_in_the_older_form() -> None:
    r = parse_token("geumul:shelf/7k2p9qxm@v3")
    assert r and (r.base, r.older) == ("geumul:shelf/7k2p9qxm", "geumul:7k2p9qxm")
    r = parse_token("geumul:shelf/scene/desk")
    assert r and (r.base, r.older) == ("geumul:shelf/scene/desk", "geumul:scene/desk")


@pytest.mark.parametrize(
    "text",
    [
        "geumul:",
        "geumul:Shelf/7k2p9qxm",
        "geumul:shelf/",
        "geumul:shelf/chair",
        "geumul:a/b/c",
        "geumul:shelf/scene/",
        "geumul:-shelf/7k2p9qxm",
        "geumul:7k2p9qxmz",
    ],  # fmt: skip
)
def test_refuses_what_isnt_one(text: str) -> None:
    assert parse_token(text) is None


def test_commands_take_a_token_with_its_project() -> None:
    assert parse_ref("geumul:shelf/7k2p9qxm@v3") == ("a_7k2p9qxm", 3, None)
    assert parse_ref("geumul:7k2p9qxm") == ("a_7k2p9qxm", None, None)
    assert parse_ref("a_7k2p9qxm@v2") == ("a_7k2p9qxm", 2, None)
    assert (
        token_of("a_7k2p9qxm", "shelf", "3fa9c1d2" + "0" * 56) == "geumul:shelf/7k2p9qxm@3fa9c1d2"
    )
    assert parse_ref("geumul:shelf/7k2p9qxm@3fa9c1d2") == ("a_7k2p9qxm", None, "3fa9c1d2")
    assert token_of("a_7k2p9qxm") == "geumul:7k2p9qxm"


def test_pins_past_twenty() -> None:
    assert [pin_mark(i) for i in (0, 19, 20)] == ["①", "⑳", "(21)"]


def test_changes_after_the_number_a_message_gave(home: Path, project: Path, geumul: Any) -> None:
    from geumul.scene.edit import Edit
    from geumul.scene.files import resolve_scene, write_scene

    (project / "scenes").mkdir()
    (project / "scenes" / "desk.scene.json").write_text('{ "geumul": 1, "meta": {} }\n')
    ref = resolve_scene(project, "desk", project)
    assert ref
    for n in (1, 2, 3):
        write_scene(project, ref, [Edit(["meta", "n"], n)], "agent")
    code, out, _ = geumul("--json", "changes", "desk", "--after", "2")
    assert code == 0
    assert [c["to"] for c in json.loads(out)["changes"]] == [3]
    code, out, _ = geumul("--json", "changes", "desk", "--after", "3")
    assert json.loads(out)["changes"] == []


def test_the_token_command_names_the_project(home: Path, project: Path, geumul: Any) -> None:
    (project / "models").mkdir()
    (project / "models" / "chair.glb").write_bytes(b"glTF" + b"\0" * 16)
    assert geumul("add", "models/chair.glb")[0] == 0
    code, out, _ = geumul("--json", "ref", "models/chair.glb", "--version")
    assert code == 0
    assert json.loads(out)["token"].startswith("geumul:proj/")
    assert re.search(r"/[0-9a-hjkmnp-tv-z]{8}@[0-9a-f]{8}$", json.loads(out)["token"])


def test_no_project_is_called_scene(home: Path) -> None:
    # a folder named Scene would make geumul:scene/7k2p9qxm read as the older scene form
    from geumul.home import register_project

    scene = home / "Scene"
    (scene / ".git").mkdir(parents=True)
    entry = register_project(scene)
    assert entry and entry["slug"] == "scene-2"
    assert parse_token(token_of("a_7k2p9qxm", entry["slug"])) == Ref(
        "scene-2", "a_7k2p9qxm", None, None
    )


@pytest.mark.parametrize("case", [c for c in CASES if "read" in c], ids=lambda c: c["name"])
def test_reads_each_case_as_the_page_does(case: dict[str, Any]) -> None:
    from geumul.context_line import read_context_line

    assert read_context_line(case["line"]) == case["read"]


def test_the_line_for_agents_is_the_schemas() -> None:
    assert SCHEMA["helpers"] == HELPERS


@pytest.mark.parametrize("case", [c for c in CASES if "block" in c], ids=lambda c: c["name"])
def test_writes_each_case_as_a_block_that_reads_the_same(case: dict[str, Any]) -> None:
    from geumul.context_line import context_block

    assert context_block(case["context"], case.get("change")) == case["block"]
    assert context_in(case["block"]) == case["read"]


def test_the_blocks_hint_for_agents_is_the_schemas() -> None:
    from geumul.context_line import AGENTS

    assert SCHEMA["agents"] == AGENTS


@pytest.mark.parametrize("case", SCHEMA["mycelium"], ids=lambda c: c["name"])
def test_splits_a_message_as_mycelium_does(case: dict[str, Any]) -> None:
    from geumul.context_line import split_block

    prose, _, read = split_block(case["text"])
    assert (prose, read) == (case["prose"], case["context"])


def test_a_block_from_another_tool_or_quoted_isnt_geumuls() -> None:
    other = "notes\n```mycelium-context\nref: notebook:week-49/call\n```"
    assert context_in(other) is None
    quoted = "````md\n```mycelium-context\nref: geumul:shelf/scene/desk\n```\n````"
    assert context_in(quoted) is None
    # a later line still counts when the block isn't geumul's
    assert context_in(other + "\n\n↳ geumul:shelf/scene/desk")["ref"]["scene"] == "desk"  # type: ignore[index]


@pytest.mark.parametrize("case", SCHEMA["messages"], ids=lambda c: c["name"])
def test_reads_a_whole_message_and_passes_the_line_for_agents_by(case: dict[str, Any]) -> None:
    assert context_in(case["text"]) == case["read"]
