# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Mycelium Contributors
# Copyright 2026 Julia Valenti
#
# From mycelium-cli's mycelium/error_handler.py: format_error and print_error,
# rewritten to geumul's contract: one `[geumul] error: …` line on stderr, last,
# and the error's own exit code (2 for input the caller can fix, 3 for the
# engine). No colour: agents read it.

"""Format exceptions as one geumul error line, and end the command with its code."""

from __future__ import annotations

import os
import re

import typer

# Typer vendors click (typer._click) and exports no usage error of its own.
from typer._click import exceptions as click_exc

from geumul.exceptions import GeumulError
from geumul.output import ENGINE, USAGE, err


def format_error(error: Exception, verbose: bool = False) -> str:
    """One line: the message, then the suggestion after a semicolon."""
    if isinstance(error, GeumulError):
        text = error.message + (f"; {error.suggestion}" if error.suggestion else "")
    elif isinstance(error, click_exc.NoSuchOption):
        text = f"unknown flag {error.option_name}"  # the TypeScript CLI's words
    elif isinstance(error, click_exc.UsageError):
        text = error.format_message()
        unknown = re.match(r"No such command '(.+?)'\.", text)
        if unknown and error.ctx is not None and error.ctx.parent is None:
            text = f'unknown command "{unknown.group(1)}"; run `geumul --help`'

    else:
        text = str(error) or type(error).__name__
    text = " ".join(text.split("\n")) if not verbose else text
    return f"[geumul] error: {text}"


def exit_code(error: Exception) -> int:
    if isinstance(error, GeumulError):
        return error.code
    if isinstance(error, click_exc.UsageError):
        return USAGE
    return ENGINE


def print_error(error: Exception | str, verbose: bool = False, code: int | None = None) -> None:
    """Print the error line to stderr and end the command."""
    if isinstance(error, Exception):
        if verbose or os.environ.get("GEUMUL_DEBUG"):
            import traceback

            err("".join(traceback.format_exception(error)).rstrip())
        err(format_error(error, verbose))
        raise typer.Exit(code if code is not None else exit_code(error))
    err(f"[geumul] error: {error}")
    raise typer.Exit(code if code is not None else ENGINE)
