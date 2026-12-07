# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Mycelium Contributors
# Copyright 2026 Julia Valenti
#
# From mycelium-cli's mycelium/cli.py: the Typer root app, its global options
# and the frozen-build guard. geumul's: its commands, `--version` printing the
# bare version (scripts read it), and `run()`, which says every error, Typer's
# own usage errors included, as one `[geumul] error:` line with its exit code.

"""geumul: a 3D pipeline for coding agents."""

from __future__ import annotations

import os
import sys

import typer

# Typer vendors click (typer._click) and exports no usage error of its own.
from typer._click import exceptions as click_exc

from geumul import __version__
from geumul.commands import (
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
from geumul.commands import remote as remote_command
from geumul.commands import toolkit as toolkit_command
from geumul.error_handler import exit_code, format_error
from geumul.exceptions import GeumulError, UsageError
from geumul.output import err

#: The top of `geumul --help`. Coding agents often start a new tool by reading
#: its help, so the first thing it tells them is where the skill is.
HELP = (
    "[bold]geumul[/bold]: a 3D pipeline for coding agents. Build a model, light it, "
    "render it, and save every version, from the command line.\n\n"
    "stdout is the result (with [cyan]--json[/cyan], one JSON object); stderr has one "
    "timing line, then [cyan]warn:[/cyan]/[cyan]note:[/cyan] lines, and an "
    "[cyan]error:[/cyan] line last. Exit codes: 0 ok, 1 a check failed, 2 your input, "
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
        typer.echo(__version__)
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
    json_output: bool = typer.Option(False, "--json", help="Print one JSON object."),
    remote_name: str | None = typer.Option(
        None,
        "--remote",
        help="Run the command on a remote (`geumul remote ls`). GEUMUL_REMOTE sets one too.",
    ),
) -> None:
    from geumul import remote

    ctx.ensure_object(dict)
    ctx.obj["verbose"] = verbose
    ctx.obj["json"] = json_output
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
    if ctx.invoked_subcommand and ctx.invoked_subcommand != "help" and not remote.ACTIVE:
        _register_here()


def _register_here() -> None:
    """Every command adds the repository it runs in to the project list, as the
    TypeScript CLI's main does (so the studio lists it). Never fails the command."""
    from geumul.home import register_project
    from geumul.output import warn

    try:
        register_project(os.getcwd())
    except Exception as e:  # noqa: BLE001
        warn(f"couldn't add this project to the project list: {e}")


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
app.command(name="export")(export.export)
app.command(name="app")(serve.app)
app.command(name="render")(render.render)
app.command(name="feed")(feeds.feed)
app.command(name="runs")(feeds.runs)
app.command(name="lighting")(lighting.lighting)
for _name in ("new", "set", "changes"):
    app.command(name=_name)(getattr(scenes, _name))
app.command(name="shot")(shots.shot)
# The USD spike (0.1.4): shown with GEUMUL_USD=1.
app.command(name="convert", hidden=os.environ.get("GEUMUL_USD", "") in ("", "0"))(scenes.convert)
app.command(name="open", hidden=os.environ.get("GEUMUL_USD", "") in ("", "0"))(scenes.open_)
app.add_typer(remote_command.app, name="remote")
app.add_typer(toolkit_command.app, name="toolkit")


def run(argv: list[str] | None = None) -> int:
    """The `geumul` command: runs the app and ends with its exit code."""
    code = invoke(argv)
    if argv is None:
        update.notice_after(sys.argv[1:], code)
    sys.exit(code)


def invoke(argv: list[str] | None = None) -> int:
    """Runs the app on ``argv`` and returns its exit code, every error said as one line."""
    from geumul import cli_options

    cli_options.RAW_ARGV = list(sys.argv[1:] if argv is None else argv)
    try:
        # Not standalone, click returns an Exit's code rather than raising it.
        rv = app(args=argv, prog_name="geumul", standalone_mode=False)
    except typer.Exit as e:
        return e.exit_code
    except click_exc.NoArgsIsHelpError as e:  # `geumul` alone: its help, as the result
        typer.echo(e.ctx.get_help() if e.ctx else str(e))
        return 0
    except typer.Abort:
        err("[geumul] error: stopped")
        return 130
    except (click_exc.UsageError, GeumulError) as e:
        for line in getattr(e, "lines", None) or [None]:  # a scene's problems: a line each
            err(format_error(e) if line is None else f"[geumul] error: {line}")
        return exit_code(e)
    except Exception as e:  # an engine failure: one line, the stack with GEUMUL_DEBUG
        if os.environ.get("GEUMUL_DEBUG"):
            import traceback

            err("".join(traceback.format_exception(e)).rstrip())
        err(format_error(e))
        return exit_code(e)
    return rv if isinstance(rv, int) else 0


if __name__ == "__main__":
    run()
