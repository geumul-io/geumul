# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Mycelium Contributors
# Copyright 2026 Julia Valenti
#
# From mycelium-cli's tests/test_cli_prose.py, for geumul's commands (it has
# no query grammar, and has NOT_PORTED while the TypeScript CLI lasts).

"""Commands written in the README, the skill and messages, against the CLI.

What an agent is shown is what it types, so a command written anywhere it can
read must be one the CLI takes. The repo is scanned whole; the rest checks how
a command is found and read in each kind of text.
"""

from __future__ import annotations

import pytest

from geumul.cli_prose import (
    NOT_PORTED,
    Node,
    check,
    from_markdown,
    from_python,
    repo_root,
    scan,
    tree,
    unported_now,
)

CLI = Node(
    "geumul",
    {
        "config": Node(
            "config",
            {"get": Node("get", {}, {"--sources": False, "--json": False, "--help": False})},
            {"--sources": False, "--help": False},
        ),
        "doctor": Node("doctor", {}, {"--json": False, "--project": True, "-p": True}),
    },
    {"--json": False, "--help": False, "--version": False},
)


def test_the_repository_writes_only_commands_the_cli_takes() -> None:
    found = scan(repo_root()) + unported_now()
    assert found == [], "\n".join(str(f) for f in found)


@pytest.mark.parametrize(
    ("command", "problem"),
    [
        ("geumul config get user.name --sources", None),
        ("geumul doctor -p <path> --json", None),
        ("geumul doctor --fix", "geumul doctor takes no --fix"),
        ("geumul config unset user.name", "geumul config has no command 'unset'"),
        ("geumul plan tasks", "geumul has no command 'plan'"),
        ("geumul render logo.glb --size 320x240", None),  # the TypeScript CLI's, for now
        ("geumul --json doctor", None),
    ],
)
def test_a_command_is_read_against_the_tree(command: str, problem: str | None) -> None:
    assert check(command, CLI, code=True) == problem


def test_loose_prose_that_mentions_geumul_is_not_a_command() -> None:
    assert check("geumul is where the assets live", CLI, code=False) is None
    assert check("geumul doctor --fix", CLI, code=False) is not None


def test_markdown_reads_code_and_not_prose() -> None:
    text = "\n".join(
        [
            "Run `geumul doctor --json` first.",
            "The geumul config lives in ~/.geumul config.toml.",
            "```bash",
            'echo "geumul is here"',
            "geumul config get user.name  # yours",
            "npx geumul doctor 2>&1 | tail -3",
            "```",
        ]
    )
    assert [c for _, c, _ in from_markdown(text)] == [
        "geumul doctor --json",
        "geumul config get user.name",
        "geumul doctor",
    ]


def test_python_reads_strings_but_not_docstrings() -> None:
    source = '''
"""Notes: `geumul plan tasks` was the old way."""

def f(key):
    return f"then `geumul config get {key} --sources`"
'''
    found = [c for _, c, _ in from_python(source)]
    assert found == ["geumul config get <value> --sources"]


def test_not_ported_names_only_commands_the_python_cli_lacks() -> None:
    assert not set(NOT_PORTED) & set(tree().children)


def test_not_ported_must_be_empty_once_the_typescript_cli_is_gone(tmp_path) -> None:
    """At the cut-over (phase 4) src/cli/main.ts goes; a command still listed
    then is one nothing answers, so the check fails until the list is empty."""
    cli = tree()
    [gone] = unported_now(cli, tmp_path, {"render": "phase 3 (render)"})
    assert gone.problem == (
        "listed in NOT_PORTED (phase 3 (render)), but src/cli/main.ts is gone: port it, or drop it and what names it"
    )
    assert unported_now(cli, tmp_path, {}) == []
    assert (
        unported_now(cli, repo_root(), {"render": "phase 3 (render)"}) == []
    )  # the TypeScript CLI is still here
    assert unported_now(cli, repo_root(), {"config": "ported"})[0].problem.endswith(
        "but the CLI has it now"
    )
