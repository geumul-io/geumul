# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Mycelium Contributors
# Copyright 2026 Julia Valenti
#
# From mycelium-cli's mycelium/cli_audit.py: the walk over every command Typer
# builds, the per-flag spelling rules, EXEMPT with its reasons, and an unused
# exemption being a finding. geumul's: its shared flags (--project, --json,
# --yes), and the stricter rule that every command answers in JSON, not only
# the ones that read.

"""Check every command's flags against the shapes in ``cli_options``.

Read from the CLI itself, not from a list: every command Typer would build is
walked, and each shared flag is checked wherever it appears. Every command
answers in JSON with ``--json`` after it (geumul's rule: stdout is the result,
so an agent can always ask for it as JSON). Where a command legitimately
differs, it is named in ``EXEMPT`` with why, and an exemption that no longer
applies is a finding too.

    uv run python -m geumul.cli_audit            # the findings
    uv run python -m geumul.cli_audit --table    # every command's flags

``tests/test_cli_audit.py`` runs it, so a new command that drifts fails CI.
"""

from __future__ import annotations

import sys
from dataclasses import dataclass, field
from typing import Any

from geumul.cli_options import JSON_FLAGS, PROJECT_FLAGS, YES_FLAGS

#: Commands that differ on purpose, with why.
EXEMPT: dict[tuple[str, str], str] = {}


@dataclass
class Command:
    path: str
    flags: dict[str, set[str]] = field(default_factory=dict)  # param name -> its flags
    required: set[str] = field(default_factory=set)

    def has(self, flag: str) -> bool:
        return any(flag in f for f in self.flags.values())

    def holding(self, flag: str) -> list[set[str]]:
        return [f for f in self.flags.values() if flag in f]


def commands() -> list[Command]:
    """Every command the CLI builds, with each option's flags. A group that runs
    on its own (``geumul config``) counts as a command too."""
    import typer.main

    from geumul.cli import app

    out: list[Command] = []

    def add(path: list[str], cmd: Any) -> None:
        c = Command(" ".join(path))
        for p in cmd.params:
            flags = {
                f
                for f in [*getattr(p, "opts", []), *getattr(p, "secondary_opts", [])]
                if f.startswith("-")
            }
            if flags:
                c.flags[p.name] = flags
                if p.required:
                    c.required.add(p.name)
        out.append(c)

    def walk(group: Any, path: list[str]) -> None:
        for name, sub in sorted(getattr(group, "commands", {}).items()):
            here = [*path, name]
            if getattr(sub, "hidden", False):
                continue
            if hasattr(sub, "commands"):
                if getattr(sub, "invoke_without_command", False):
                    add(here, sub)
                walk(sub, here)
                continue
            add(here, sub)

    walk(typer.main.get_command(app), [])
    return out


def findings(cmds: list[Command] | None = None) -> list[str]:
    """What breaks a rule, one line each."""
    cmds = commands() if cmds is None else cmds
    found: list[str] = []
    used: set[tuple[str, str]] = set()

    def exempt(cmd: Command, rule: str) -> bool:
        key = (cmd.path, rule)
        if key in EXEMPT:
            used.add(key)
            return True
        return False

    for cmd in cmds:
        for flags in cmd.holding("--project"):
            if not set(PROJECT_FLAGS) <= flags and not exempt(cmd, "project"):
                found.append(f"{cmd.path}: --project should be spelled {'/'.join(PROJECT_FLAGS)}")
        for name, flags in cmd.flags.items():
            if "--project" in flags and name in cmd.required and not exempt(cmd, "project"):
                found.append(
                    f"{cmd.path}: --project should not be required (it defaults to this folder's)"
                )
        for flags in cmd.holding("--yes"):
            if not set(YES_FLAGS) <= flags and not exempt(cmd, "yes"):
                found.append(f"{cmd.path}: --yes should be spelled {'/'.join(YES_FLAGS)}")
        if not cmd.has(JSON_FLAGS[0]) and not exempt(cmd, "json"):
            found.append(f"{cmd.path}: every command answers in JSON, so it should take --json")

    paths = {c.path for c in cmds}
    for key, why in EXEMPT.items():
        if key[0] not in paths:
            found.append(f"exemption for {key[0]!r} ({why}) names no command")
        elif key not in used:
            found.append(f"exemption for {key[0]!r} {key[1]} is no longer needed")
    return found


def table(cmds: list[Command] | None = None) -> str:
    """Every command and which shared flags it takes."""
    cmds = commands() if cmds is None else cmds
    cols = [("project", "--project"), ("json", "--json"), ("yes", "--yes")]
    width = max(len(c.path) for c in cmds)
    head = "command".ljust(width) + "  " + "  ".join(c for c, _ in cols)
    rows = [
        c.path.ljust(width)
        + "  "
        + "  ".join(("x" if c.has(f) else ".").ljust(len(n)) for n, f in cols)
        for c in cmds
    ]
    return "\n".join([head, *rows])


def main(argv: list[str]) -> int:
    if "--table" in argv:
        print(table())  # noqa: T201
        return 0
    found = findings()
    for line in found:
        print(line)  # noqa: T201
    print(f"{len(found)} finding{'s' if len(found) != 1 else ''}")  # noqa: T201
    return 1 if found else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
