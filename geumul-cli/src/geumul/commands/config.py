# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Mycelium Contributors
# Copyright 2026 Julia Valenti
#
# From mycelium-cli's mycelium/commands/config.py: a `config` group with show,
# get and set. geumul's: the surface of its TypeScript `geumul config` (a bare
# `geumul config` lists every setting, `--sources` says where each came from,
# `set --scope user|project`), and its output contract.

"""`geumul config`: every setting, where each one comes from, and setting one."""

from __future__ import annotations

import time
from pathlib import Path

import typer

from geumul import caller
from geumul.cli_options import emits_json, in_project
from geumul.config import (
    KEYS,
    ConfigError,
    GeumulConfig,
    project_config_path,
    set_value,
    user_config_path,
)
from geumul.exceptions import UsageError
from geumul.output import out_json, timing, warn

app = typer.Typer(
    help=(
        "Show or change Geumul's settings.\n\n"
        "The project's .geumul/config.toml overrides yours (~/.geumul/config.toml). "
        f"Settings: {', '.join(KEYS)}."
    ),
    invoke_without_command=True,
    no_args_is_help=False,
)

SOURCES_HELP = "Taken, and changes nothing: each value always says where it came from."


def _list(project: Path | None, started: float, command: str) -> None:
    c = GeumulConfig.load(project)
    answers = c.all()
    w = caller.writes_as(c)
    out_json(
        {
            # the project whose settings were read with the user's, or null outside one
            "project": str(project) if project else None,
            "settings": {k: a.as_json() for k, a in answers.items()},
            "writesAs": w.as_json(),
            "problems": c.problems,
        }
    )
    timing(command, started)
    for p in c.problems:
        warn(p)


@app.callback()
@in_project()
@emits_json()
def config(
    ctx: typer.Context,
    project: Path | None = None,
    sources: bool = typer.Option(False, "--sources", help=SOURCES_HELP),
) -> None:
    """List every setting and its value."""
    if ctx.invoked_subcommand is not None:
        return
    _list(project, time.perf_counter(), "config")


@app.command("show")
@in_project()
@emits_json()
def show(
    ctx: typer.Context,
    project: Path | None = None,
    sources: bool = typer.Option(False, "--sources", help=SOURCES_HELP),
) -> None:
    """List every setting and its value."""
    _list(project, time.perf_counter(), "config show")


@app.command("get")
@in_project()
@emits_json()
def get(
    ctx: typer.Context,
    key: str = typer.Argument(..., help="The setting, such as user.name."),
    project: Path | None = None,
    sources: bool = typer.Option(False, "--sources", help=SOURCES_HELP),
) -> None:
    """Print one setting's value."""
    started = time.perf_counter()
    c = GeumulConfig.load(project)
    try:
        a = c.get(key)
    except ConfigError as e:
        raise UsageError(str(e)) from None
    out_json({"key": key, **a.as_json()})
    timing("config get", started)
    for p in c.problems:
        warn(p)


@app.command("set")
@in_project()
@emits_json()
def set_(
    ctx: typer.Context,
    key: str = typer.Argument(..., help="The setting, such as user.name."),
    value: str = typer.Argument(..., help="Its value; true or false for a switch."),
    project: Path | None = None,
    scope: str = typer.Option(
        "user",
        "--scope",
        help="user (~/.geumul/config.toml) or project (the project's .geumul/config.toml, which is committed and wins).",
    ),
) -> None:
    """Change one setting."""
    started = time.perf_counter()
    if scope not in ("user", "project"):
        raise UsageError("--scope is user or project")
    if scope == "project" and project is None:
        raise UsageError(
            "--scope project needs a project: run it inside one (a git repository or a folder added in the app), or give --project"
        )
    file = (
        user_config_path() if scope == "user" or project is None else project_config_path(project)
    )
    try:
        v = set_value(file, key, value)
    except ConfigError as e:
        raise UsageError(str(e)) from None
    out_json({"key": key, "value": v, "scope": scope, "file": str(file)})
    timing("config set", started)
