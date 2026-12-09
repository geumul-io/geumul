# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""How every geumul command talks: agents run it, so it prints one JSON object on
stdout, whatever happens::

    {"ok": true, "command": "render", "result": {...}, "warnings": [], "notes": [], "ms": 942}
    {"ok": false, "command": "set", "error": {"says": "...", "fix": "...", "problems": []}, ...}

``ok`` is the exit code being 0. ``result`` is what the command made; ``error`` is there
when it couldn't do its work. A check that fails (exit 1) has its result and no error.
stderr stays empty, but for a terminal's progress lines and, with GEUMUL_DEBUG, a stack.
``--help`` is the one thing printed as text.

Exit codes: 0 ok, 1 a check failed, 2 usage or input error, 3 engine error.
"""

from __future__ import annotations

import sys
import time
from dataclasses import dataclass, field
from typing import Any

OK, CHECK, USAGE, ENGINE = 0, 1, 2, 3


@dataclass
class _Answer:
    """What one command has said so far, printed as one object when it ends."""

    started: float = field(default_factory=time.perf_counter)
    command: str | None = None
    result: Any = None
    text: list[str] = field(default_factory=list)
    warnings: list[str] = field(default_factory=list)
    notes: list[str] = field(default_factory=list)
    error: dict[str, Any] | None = None
    printed: bool = False


_now = _Answer()


def begin(command: str | None) -> None:
    """A command starts: nothing said yet."""
    global _now
    _now = _Answer(command=command)


def out(line: str = "") -> None:
    """A line of the result as text, from a command not yet giving its result as data."""
    _now.text.append(line)


def out_json(obj: Any) -> None:
    """The command's result."""
    _now.result = obj


def err(line: str) -> None:
    """A line for a person at a terminal (progress), never part of the answer."""
    sys.stderr.write(line + "\n")
    sys.stderr.flush()


def timing(command: str, started: float, *parts: str) -> None:  # noqa: ARG001
    """Names the command; how long it took is measured from its start."""
    _now.command = command


def failed(says: str, fix: str | None = None, problems: list[str] | None = None) -> dict[str, Any]:
    """The error a command ends with: what went wrong, what to do about it, and each of a
    scene's problems when it doesn't read."""
    return {"says": says, "fix": fix, "problems": problems or []}


def fail(error: dict[str, Any]) -> None:
    """Says the command couldn't do its work; it ends with its exit code."""
    _now.error = error


def warn(message: str) -> None:
    _now.warnings.append(message)


def note(message: str) -> None:
    _now.notes.append(message)


def answer(code: int, error: dict[str, Any] | None = None) -> dict[str, Any]:
    """The object a command prints, ending with exit ``code``."""
    result = _now.result
    if result is None and _now.text:
        result = {"text": "\n".join(_now.text)}
    body: dict[str, Any] = {"ok": code == OK, "command": _now.command}
    if result is not None:
        body["result"] = result
    error = error if error is not None else _now.error
    if error is not None and code != OK:
        body["error"] = error
    body["warnings"] = _now.warnings
    body["notes"] = _now.notes
    body["ms"] = round((time.perf_counter() - _now.started) * 1000)
    return body


def print_answer(code: int = OK, error: dict[str, Any] | None = None) -> None:
    """Prints the object, once: a command that runs on (``app``) prints it when it's ready."""
    from geumul.js import stringify

    if _now.printed:
        return
    _now.printed = True
    sys.stdout.write(stringify(answer(code, error)) + "\n")
    sys.stdout.flush()
