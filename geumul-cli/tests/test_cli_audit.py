# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Mycelium Contributors
# Copyright 2026 Julia Valenti
#
# From mycelium-cli's tests/test_cli_audit.py, for geumul's shared flags.

"""The whole CLI against the shared shapes (``geumul.cli_audit``).

A new command that spells ``--project`` without ``-p``, requires it, spells
``--yes`` without ``-y``, or doesn't answer ``--json`` fails here, with the
line ``python -m geumul.cli_audit`` would print.
"""

from __future__ import annotations

from geumul.cli_audit import Command, commands, findings, table


def test_every_command_takes_the_shared_flags_the_same_way() -> None:
    assert findings() == []


def test_the_audit_catches_each_kind_of_drift() -> None:
    drifted = [
        Command("x get", {"project": {"--project"}, "json": {"--json"}}),
        Command(
            "x put", {"project": {"--project", "-p"}, "json": {"--json"}}, required={"project"}
        ),
        Command("x rm", {"yes": {"--yes"}, "json": {"--json"}}),
        Command("x ls", {}),
    ]
    found = findings(drifted)
    assert "x get: --project should be spelled --project/-p" in found
    assert any(f.startswith("x put: --project should not be required") for f in found)
    assert "x rm: --yes should be spelled --yes/-y" in found
    assert "x ls: every command answers in JSON, so it should take --json" in found


def test_the_phase_one_commands_are_all_there() -> None:
    paths = {c.path for c in commands()}
    assert {
        "config",
        "config get",
        "config set",
        "doctor",
        "install",
        "uninstall",
        "update",
    } <= paths


def test_the_table_lists_every_command() -> None:
    cmds = commands()
    assert len(table(cmds).splitlines()) == len(cmds) + 1
