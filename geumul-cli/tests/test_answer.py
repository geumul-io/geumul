# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""Every command prints one JSON object on stdout, whatever happens: agents run geumul."""

from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Any

import pytest

from geumul.cli import invoke

KEYS_OK = ["ok", "command", "result", "warnings", "notes", "ms"]
KEYS_FAILED = ["ok", "command", "error", "warnings", "notes", "ms"]


def answered(capsys: pytest.CaptureFixture[str], *argv: str) -> tuple[int, dict[str, Any], str]:
    capsys.readouterr()
    code = invoke(list(argv))
    got = capsys.readouterr()
    lines = got.out.splitlines()
    assert len(lines) == 1, got.out  # one object, on one line
    return code, json.loads(lines[0]), got.err


def test_a_command_that_worked(
    capsys: pytest.CaptureFixture[str], home: Path, project: Path
) -> None:  # noqa: ARG001
    code, a, err = answered(capsys, "config", "get", "user.name")
    assert code == 0 and list(a) == KEYS_OK
    assert a["ok"] is True and a["command"] == "config get"
    assert isinstance(a["ms"], int) and a["warnings"] == [] and a["notes"] == []
    assert err == ""


def test_json_is_still_taken_and_changes_nothing(
    capsys: pytest.CaptureFixture[str], home: Path, project: Path
) -> None:  # noqa: ARG001
    plain = answered(capsys, "config", "get", "user.name")[1]
    for argv in (
        ("--json", "config", "get", "user.name"),
        ("config", "get", "user.name", "--json"),
    ):
        again = answered(capsys, *argv)[1]
        assert {**again, "ms": 0} == {**plain, "ms": 0}


def test_a_failure_is_an_answer_too_with_its_exit_code(
    capsys: pytest.CaptureFixture[str], home: Path, project: Path
) -> None:  # noqa: ARG001
    code, a, err = answered(capsys, "set", "nowhere", "units=cm")
    assert code == 2 and list(a) == KEYS_FAILED and a["ok"] is False
    assert a["command"] == "set"
    assert set(a["error"]) == {"says", "fix", "problems"} and a["error"]["says"]
    assert err == ""

    code, a, _ = answered(capsys, "nope")
    assert code == 2 and a["command"] is None
    assert a["error"] == {
        "says": 'unknown command "nope"',
        "fix": "run `geumul --help`",
        "problems": [],
    }

    code, a, _ = answered(capsys, "render", "--no-such-flag")
    assert (
        code == 2
        and a["command"] == "render"
        and a["error"]["says"] == "unknown flag --no-such-flag"
    )


def test_a_scene_that_doesnt_read_lists_its_problems(
    capsys: pytest.CaptureFixture[str], home: Path, project: Path
) -> None:  # noqa: ARG001
    (project / "scenes").mkdir()
    (project / "scenes" / "bad.scene.json").write_text(
        '{"geumul": 1, "units": "furlongs", "objects": {"a": {"build": {"primitive": "box", "size": -1}}}}'
    )
    code, a, _ = answered(capsys, "inspect", "bad")
    assert code == 2 and a["ok"] is False
    problems = a["error"]["problems"]
    assert len(problems) >= 2 and a["error"]["says"] == problems[0]
    assert any("units" in p for p in problems)


def test_the_version_is_bare(capsys: pytest.CaptureFixture[str]) -> None:
    """install.sh, and an older geumul's update, compare it as text."""
    from geumul import __version__

    for flag in ("--version", "-V"):
        capsys.readouterr()
        assert invoke([flag]) == 0
        assert capsys.readouterr().out == f"{__version__}\n"


@pytest.mark.parametrize(
    "argv", [(), ("--help",), ("render", "--help"), ("config", "--help"), ("render", "-h", "x")]
)
def test_help_is_text(capsys: pytest.CaptureFixture[str], argv: tuple[str, ...]) -> None:
    capsys.readouterr()
    assert invoke(list(argv)) == 0
    # rich colors help where it thinks a terminal shows it (GITHUB_ACTIONS, FORCE_COLOR)
    out = re.sub(r"\x1b\[[0-9;]*m", "", capsys.readouterr().out).lstrip()
    assert out.startswith("Usage: geumul") and not out.startswith("{")


def test_after_double_dash_help_is_an_argument(
    capsys: pytest.CaptureFixture[str], home: Path, project: Path
) -> None:  # noqa: ARG001
    code, a, _ = answered(capsys, "find", "--", "--help")
    # not help: an answer, naming the command
    assert a["command"] == "find" and a["ok"] is (code == 0)
