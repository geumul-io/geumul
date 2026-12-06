# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""How every geumul command talks (the contract the TypeScript CLI set):

- **stdout** is the result and nothing else: a path, a URL, the text that is
  the result, or with ``--json`` one JSON object.
- **stderr** has one timing line, ``[geumul] config · 42ms · …``, then any
  ``warn:`` and ``note:`` lines. A failure is one ``error:`` line, last.

Exit codes: 0 ok, 1 a check failed, 2 usage or input error, 3 engine error.
"""

from __future__ import annotations

import sys
import time
from typing import Any

OK, CHECK, USAGE, ENGINE = 0, 1, 2, 3


def out(line: str = "") -> None:
    sys.stdout.write(line + "\n")
    sys.stdout.flush()


def out_json(obj: Any) -> None:
    """One JSON object on stdout, written as JSON.stringify writes it (1 not 1.0, null for Infinity)."""
    from geumul.js import stringify

    out(stringify(obj))


def err(line: str) -> None:
    sys.stderr.write(line + "\n")
    sys.stderr.flush()


def timing(command: str, started: float, *parts: str) -> None:
    """The timing line: the command, how long it took (from ``started``, a ``time.perf_counter()``), then what it made."""
    ms = round((time.perf_counter() - started) * 1000)
    err(" · ".join([f"[geumul] {command}", f"{ms}ms", *parts]))


def warn(message: str) -> None:
    err(f"[geumul] warn: {message}")


def note(message: str) -> None:
    err(f"[geumul] note: {message}")
