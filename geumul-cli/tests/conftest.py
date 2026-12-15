# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""Every test gets its own HOME and GEUMUL_HOME, a port no server uses, and local writes."""

from __future__ import annotations

import json
import socket
from collections.abc import Callable
from pathlib import Path
from typing import Any

import pytest

from geumul.cli import invoke


def unused_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


@pytest.fixture(autouse=True)
def home(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    h = tmp_path / "home"
    h.mkdir()
    monkeypatch.setenv("HOME", str(h))
    monkeypatch.setenv("GEUMUL_HOME", str(h / ".geumul"))
    # Never the default 5180: someone's server may be running there.
    monkeypatch.setenv("GEUMUL_PORT", str(unused_port()))
    monkeypatch.setenv("GEUMUL_NO_UPDATE_CHECK", "1")
    # Writes happen in-process: a test that wants the server path starts one itself.
    monkeypatch.setenv("GEUMUL_WRITER", "local")
    for name in (
        "GEUMUL_AGENT",
        "MYCELIUM_AGENT_HANDLE",
        "GEUMUL_DOWNLOAD_BASE",
        "GEUMUL_BLENDER",
        "GEUMUL_SCULTA",
    ):
        monkeypatch.delenv(name, raising=False)
    return h


@pytest.fixture
def project(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    p = tmp_path / "proj"
    (p / ".git").mkdir(parents=True)
    monkeypatch.chdir(p)
    return p


Run = Callable[..., tuple[int, str, str]]


@pytest.fixture
def geumul(capsys: pytest.CaptureFixture[str]) -> Run:
    """Runs the CLI in-process: (exit code, stdout, stderr)."""

    def run(*argv: str) -> tuple[int, str, str]:
        capsys.readouterr()
        code = invoke(list(argv))
        got = capsys.readouterr()
        return (code, *unpacked(got.out, got.err))

    return run


#: The last answer the geumul fixture read, whole, for tests of the answer itself.
LAST: dict[str, Any] = {}


def unpacked(out: str, err: str) -> tuple[str, str]:
    """An answer as (stdout, stderr) for tests that read the result and the sentences:
    the result as JSON (its text, for a command that gives text), and the error, warnings
    and notes as lines. Help, which isn't an answer, is as printed."""
    from geumul.js import stringify

    try:
        answer = json.loads(out)
    except ValueError:
        return out, err
    if not isinstance(answer, dict) or "ok" not in answer or "ms" not in answer:
        return out, err
    LAST.clear()
    LAST.update(answer)
    result = answer.get("result")
    text = (
        ""
        if result is None
        else result["text"] + "\n"
        if isinstance(result, dict) and set(result) == {"text"}
        else stringify(result) + "\n"
    )
    lines = [f"[geumul] warn: {w}" for w in answer["warnings"]] + [
        f"[geumul] note: {n}" for n in answer["notes"]
    ]
    if e := answer.get("error"):
        lines += [f"[geumul] error: {p}" for p in e["problems"]] or [
            f"[geumul] error: {e['says']}" + (f"; {e['fix']}" if e["fix"] else "")
        ]
    return text, err + "".join(f"{x}\n" for x in lines)
