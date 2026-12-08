# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""doctor's timing line says "all ok" only when nothing needs a look."""

from __future__ import annotations

import pytest

from conftest import Run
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
    got, _, err = geumul("doctor")
    assert got == code
    line = err.strip().splitlines()[-1]
    assert line.startswith("[geumul] doctor · ") and line.endswith(f"ms · {summary}"), line
