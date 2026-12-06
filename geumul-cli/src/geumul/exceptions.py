# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Mycelium Contributors
# Copyright 2026 Julia Valenti
#
# From mycelium-cli's mycelium/exceptions.py (MyceliumError, with its suggestion);
# geumul's: each error carries the exit code it ends the command with.

"""geumul's errors. Each one ends the command with its exit code (see ``output``)."""

from __future__ import annotations

from geumul.output import CHECK, ENGINE, USAGE


class GeumulError(Exception):
    """An error said in one line, with what to do about it."""

    code = ENGINE

    def __init__(self, message: str, suggestion: str | None = None) -> None:
        super().__init__(message)
        self.message = message
        self.suggestion = suggestion


class UsageError(GeumulError):
    """Input the caller can fix: a wrong flag, value or name (exit 2)."""

    code = USAGE


class CheckFailed(GeumulError):
    """A check that failed (exit 1)."""

    code = CHECK
