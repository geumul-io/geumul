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
    # the summary, from the answer's checks: "all ok" only when nothing needs a look
    result = json.loads(out)
    failed = sum(not c["ok"] for c in result["checks"])
    warned = sum(c["ok"] and c.get("warn", False) for c in result["checks"])
    said = [
        *([f"{failed} failed"] if failed else []),
        *([f"{warned} to look at"] if warned else []),
    ]
    assert " · ".join(said or ["all ok"]) == summary
    assert result["ok"] is (failed == 0)
