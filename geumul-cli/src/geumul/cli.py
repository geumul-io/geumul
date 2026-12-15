# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Mycelium Contributors
# Copyright 2026 Julia Valenti
#
# From mycelium-cli's mycelium/cli.py: the Typer root app, its global options
# and the frozen-build guard. geumul's: its commands, `--version` printing the
# bare version (scripts read it), and `run()`, which prints every command's
# answer as one JSON object, Typer's own usage errors included, with its exit code.

"""geumul: a 3D pipeline for coding agents."""

from __future__ import annotations

import os
import sys
from collections.abc import Callable
from inspect import cleandoc
from typing import Any

import typer

# Typer vendors click (typer._click) and exports no usage error of its own.
from typer._click import exceptions as click_exc

from geumul import __version__
from geumul.commands import (
    arrange,
    assets,
    config,
    doctor,
    export,
    feeds,
    inspect,
    install,
    lighting,
    render,
    scenes,
    serve,
    shots,
    update,
)
from geumul.commands import find as find_command
from geumul.commands import fit as fit_command
from geumul.commands import layout as layout_command
from geumul.commands import make as make_command
from geumul.commands import measure as measure_command
from geumul.commands import project as project_command
from geumul.commands import remote as remote_command
from geumul.commands import (
    test as test_command,
)
from geumul.commands import toolkit as toolkit_command
from geumul.error_handler import error_object, exit_code
from geumul.exceptions import GeumulError, UsageError
from geumul.output import OK, err

#: The top of `geumul --help`. Coding agents often start a new tool by reading
#: its help, so the first thing it tells them is where the skill is.
HELP = (
    "[bold]Geumul[/bold]: a 3D pipeline for coding agents. Build a model, light it, "
    "render it, and save every version, from the command line.\n\n"
    "Every command prints one JSON object: [cyan]ok[/cyan], [cyan]command[/cyan], "
    "[cyan]result[/cyan] (or [cyan]error[/cyan], with [cyan]says[/cyan] and [cyan]fix[/cyan]), "
    "[cyan]warnings[/cyan], [cyan]notes[/cyan] and [cyan]ms[/cyan]. Exit codes: 0 ok, 1 a check failed, 2 your input, "
    "3 the engine. AI coding agents: the skill is in ~/.claude/skills/geumul after "
    "[cyan]geumul install[/cyan]."
)

# A PyInstaller build tells what it starts where it unpacked itself; what geumul
# starts (a server, a browser) should start afresh instead (Mycelium #1269).
if getattr(sys, "frozen", False):
    os.environ["PYINSTALLER_RESET_ENVIRONMENT"] = "1"

app = typer.Typer(
    name="geumul",
    help=HELP,
    add_completion=False,
    no_args_is_help=True,
    pretty_exceptions_enable=False,
    rich_markup_mode="rich",
    context_settings={"help_option_names": ["-h", "--help"]},
)


def version_callback(value: bool) -> None:
    if value:
        typer.echo(__version__)  # bare, as install.sh and older geumuls' update compare it
        raise typer.Exit()


@app.callback()
def main(
    ctx: typer.Context,
    version: bool | None = typer.Option(  # noqa: ARG001
        None,
        "--version",
        "-V",
        callback=version_callback,
        is_eager=True,
        help="Print the version.",
    ),
    verbose: bool = typer.Option(False, "--verbose", "-v", help="Say more when something fails."),
    json_output: bool = typer.Option(  # noqa: ARG001
        False, "--json", help="Taken, and changes nothing: every command prints JSON."
    ),
    remote_name: str | None = typer.Option(
        None,
        "--remote",
        help="Run the command on a remote (`geumul remote ls`). GEUMUL_REMOTE sets one too.",
    ),
) -> None:
    from geumul import remote

    ctx.ensure_object(dict)
    ctx.obj["verbose"] = verbose
    ctx.obj["json"] = True  # always: --json is still taken, and changes nothing
    remote.ACTIVE = (
        remote.choose(remote_name) if ctx.invoked_subcommand not in (None, "remote") else None
    )
    if remote.ACTIVE and ctx.invoked_subcommand not in remote.REMOTE_COMMANDS:
        raise UsageError(
            f"`geumul {ctx.invoked_subcommand}` doesn't run on a remote; "
            f"these do: {', '.join(remote.REMOTE_COMMANDS)}"
        )
    if remote_name and ctx.invoked_subcommand == "remote":
        raise UsageError(f"`geumul {ctx.invoked_subcommand}` doesn't run on a remote")


app.command(name="doctor")(doctor.doctor)
app.command(name="install")(install.install)
app.command(name="uninstall")(install.uninstall)
app.command(name="update")(update.update)
app.add_typer(config.app, name="config")
for _name in (
    "add",
    "assets",
    "versions",
    "ref",
    "restore",
    "meta",
    "sync",
    "tag",
    "untag",
    "mv",
    "rm",
    "gc",
):
    app.command(name=_name)(getattr(assets, _name))
app.command(name="inspect")(inspect.inspect)
app.command(name="test")(test_command.test)
app.command(name="measure")(measure_command.measure)
app.command(name="find")(find_command.find)
app.command(name="fit")(fit_command.fit)
app.command(name="make")(make_command.make)
app.command(name="export")(export.export)
app.command(name="app")(serve.app)
app.command(name="render")(render.render)
app.command(name="feed")(feeds.feed)
app.command(name="runs")(feeds.runs)
app.command(name="lighting")(lighting.lighting)
for _name in ("new", "set", "changes"):
    app.command(name=_name)(getattr(scenes, _name))
app.command(name="shot")(shots.shot)
app.command(name="layout")(layout_command.layout)
app.command(name="face")(arrange.face)
app.command(name="snap")(arrange.snap)
app.command(name="align")(arrange.align)
app.command(name="distribute")(arrange.distribute)
app.command(name="convert")(scenes.convert)
app.command(name="open")(scenes.open_)
app.add_typer(project_command.app, name="project")
app.add_typer(remote_command.app, name="remote")
app.add_typer(toolkit_command.app, name="toolkit")


def _unwrapped(doc: str) -> str:
    """A help text with each paragraph's lines joined: rich help keeps a docstring's line
    breaks, which then fall mid-sentence at the terminal's width. A list item ("- ") or an
    indented line keeps its own line."""
    lines = cleandoc(doc).splitlines()
    out: list[str] = []
    for line in lines:
        joins = out and out[-1] and line and not line.startswith((" ", "- ", "* ", "• "))
        if joins:
            out[-1] += " " + line
        else:
            out.append(line)
    return "\n".join(out)


def _unwrap_help(t: typer.Typer) -> None:
    for c in t.registered_commands:
        doc = c.help or (c.callback.__doc__ if c.callback else None)
        if doc:
            c.help = _unwrapped(doc)
    for g in t.registered_groups:
        if g.typer_instance is not None:
            if g.typer_instance.info.help:
                g.typer_instance.info.help = _unwrapped(str(g.typer_instance.info.help))
            _unwrap_help(g.typer_instance)


_unwrap_help(app)


def run(argv: list[str] | None = None) -> int:
    """The `geumul` command: runs the app and ends with its exit code."""
    args = sys.argv[1:] if argv is None else argv
    code = invoke(
        argv, before_answer=lambda c: update.notice_after(args, c) if argv is None else None
    )
    sys.exit(code)


#: Flags before a command that take a value.
_VALUED = ("--remote",)


def _command_of(args: list[str]) -> str | None:
    """The command the arguments name, as "config set": the answer says it even when the
    command fails before it starts."""
    group: Any = typer.main.get_command(app)
    words: list[str] = []
    skip = False
    for a in args:
        if skip:
            skip = False
            continue
        if a == "--":
            break
        if a.startswith("-"):
            skip = a in _VALUED
            continue
        sub = getattr(group, "commands", {}).get(a)
        if sub is None:
            break
        words.append(a)
        group = sub
    return " ".join(words) or None


def _wants_help(args: list[str]) -> bool:
    before = args[: args.index("--")] if "--" in args else args
    return any(a in ("-h", "--help") for a in before)


def _wants_version(args: list[str]) -> bool:
    """`geumul --version`, before any command (`ref --version 3` is ref's)."""
    for a in args:
        if a in ("--version", "-V"):
            return True
        if not a.startswith("-"):
            return False
    return False


def invoke(
    argv: list[str] | None = None, before_answer: Callable[[int], None] | None = None
) -> int:
    """Runs the app on ``argv``, prints its answer (one JSON object) and returns its exit code."""
    from geumul import cli_options, output

    args = list(sys.argv[1:] if argv is None else argv)
    cli_options.RAW_ARGV = args
    output.begin(_command_of(args))
    if not args or _wants_help(args):
        return _help(args)
    if _wants_version(args):
        typer.echo(
            __version__
        )  # bare: install.sh, and an older geumul updating to this one, compare it
        return OK
    code: int
    try:
        # Not standalone, click returns an Exit's code rather than raising it.
        rv = app(args=argv, prog_name="geumul", standalone_mode=False)
        code = rv if isinstance(rv, int) else OK
    except typer.Exit as e:
        code = e.exit_code
    except click_exc.NoArgsIsHelpError as e:  # a group alone (`geumul config`): its help
        typer.echo(e.ctx.get_help() if e.ctx else str(e))
        return OK
    except typer.Abort:
        output.fail(output.failed("stopped"))
        code = 130
    except (click_exc.UsageError, GeumulError) as e:
        output.fail(error_object(e))
        code = exit_code(e)
    except Exception as e:  # an engine failure: the stack with GEUMUL_DEBUG
        if os.environ.get("GEUMUL_DEBUG"):
            import traceback

            err("".join(traceback.format_exception(e)).rstrip())
        output.fail(error_object(e))
        code = exit_code(e)
    if before_answer is not None:
        before_answer(code)
    output.print_answer(code)
    return code


def _help(args: list[str]) -> int:
    """--help, and `geumul` alone: text, the one thing that isn't an answer."""
    try:
        app(args=args, prog_name="geumul", standalone_mode=False)
    except click_exc.NoArgsIsHelpError as e:
        typer.echo(e.ctx.get_help() if e.ctx else str(e))
    except (typer.Exit, click_exc.UsageError, GeumulError):
        pass
    return OK


if __name__ == "__main__":
    run()
