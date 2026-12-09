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
from typing import Any

import typer

# Typer vendors click (typer._click) and exports no usage error of its own.
from typer._click import exceptions as click_exc

from geumul.exceptions import GeumulError
from geumul.output import ENGINE, USAGE, err, fail, failed


def error_object(error: Exception, verbose: bool = False) -> dict[str, Any]:
    """The answer's ``error``: what went wrong, what to do, and a scene's problems."""
    if isinstance(error, GeumulError):
        return failed(error.message, error.suggestion, list(getattr(error, "lines", None) or []))
    text = format_error(error, verbose).removeprefix("[geumul] error: ")
    says, _, fix = (
        text.partition("; ") if isinstance(error, click_exc.UsageError) else (text, "", "")
    )
    return failed(says, fix or None)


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
    """End the command with this error as its answer's."""
    if isinstance(error, Exception):
        if verbose or os.environ.get("GEUMUL_DEBUG"):
            import traceback

            err("".join(traceback.format_exception(error)).rstrip())
        fail(error_object(error, verbose))
        raise typer.Exit(code if code is not None else exit_code(error))
    fail(failed(error))
    raise typer.Exit(code if code is not None else ENGINE)
