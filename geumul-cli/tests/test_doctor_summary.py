# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""doctor's answer says "all ok" only when nothing needs a look."""

from __future__ import annotations

import json

import pytest

from conftest import LAST, Run
from geumul.commands import doctor
from geumul.commands.doctor import Check


@pytest.mark.parametrize(
    ("checks", "summary", "code"),
    [
        ([Check("a", True, "fine"), Check("b", True, "fine")], "all ok", 0),
        ([Check("a", True, "fine"), Check("b", True, "old", warn=True)], "1 to look at", 0),
        (
            [Check("a", False, "gone"), Check("b", True, "old", warn=True)],
            "1 failed · 1 to look at",
            1,
        ),
    ],
    ids=["clean", "a warning", "a failure and a warning"],
)
def test_the_summary_says_what_needs_a_look(
    checks: list[Check], summary: str, code: int, geumul: Run, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(doctor, "doctor_checks", lambda project: checks)
    got, out, _ = geumul("doctor")
    assert got == code and LAST["command"] == "doctor"
    # the summary, as the result gives it: "all ok" only when nothing needs a look
    result = json.loads(out)
    failed, warned = result["failed"], result["warned"]
    assert failed == sum(not c["ok"] for c in result["checks"])
    assert warned == sum(c["ok"] and c.get("warn", False) for c in result["checks"])
    said = [
        *([f"{failed} failed"] if failed else []),
        *([f"{warned} to look at"] if warned else []),
    ]
    assert " · ".join(said or ["all ok"]) == summary
    assert result["ok"] is (failed == 0)


def test_a_check_says_what_it_found_then_the_fix_then_its_facts(
    geumul: Run, monkeypatch: pytest.MonkeyPatch
) -> None:
    checks = [
        Check(
            "browser",
            True,
            "chromium 131, starts in 640ms",
            facts={"version": "131", "ms": 640, "path": None},
        ),
        Check("Blender", True, "not found", fix="`geumul install --blender`", warn=True),
    ]
    monkeypatch.setattr(doctor, "doctor_checks", lambda project: checks)
    _, out, _ = geumul("doctor")
    assert json.loads(out)["checks"] == [
        # a fact that's unknown is left out, not null
        {
            "name": "browser",
            "ok": True,
            "says": "chromium 131, starts in 640ms",
            "version": "131",
            "ms": 640,
        },
        {
            "name": "Blender",
            "ok": True,
            "warn": True,
            "says": "not found",
            "fix": "`geumul install --blender`",
        },
    ]
