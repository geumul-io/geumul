# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""Every test gets its own HOME and GEUMUL_HOME, a port no server uses, and local writes."""

from __future__ import annotations

import socket
from collections.abc import Callable
from pathlib import Path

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
    for name in ("GEUMUL_AGENT", "MYCELIUM_AGENT_HANDLE", "GEUMUL_DOWNLOAD_BASE", "GEUMUL_BLENDER"):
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
        return code, got.out, got.err

    return run
