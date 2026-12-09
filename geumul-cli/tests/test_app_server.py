# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""`geumul app` and a server already on its port: after an update, the server an older
Geumul's command started in the background is replaced, as a command that writes would
replace it; a server someone started themselves is used as it is."""

from __future__ import annotations

import json
from typing import Any

import pytest

from conftest import Run
from geumul.commands import serve


@pytest.fixture
def port(monkeypatch: pytest.MonkeyPatch) -> dict[str, Any]:
    """A fake server on the port, and what the command did with it."""
    state: dict[str, Any] = {"running": None, "stopped": [], "served": []}
    monkeypatch.setattr(serve, "find_running_server", lambda p, *a, **k: state["running"])
    monkeypatch.setattr(serve, "source_stamp", lambda: "this-build")

    def stop(p: int) -> None:
        state["stopped"].append(p)
        state["running"] = None

    async def run_server(p: int, background: bool, report: Any) -> int:
        state["served"].append(p)
        return 0

    monkeypatch.setattr(serve, "stop_background", stop)
    monkeypatch.setattr(serve, "_serve", run_server)
    return state


def test_an_older_background_server_is_replaced(port: dict[str, Any], geumul: Run) -> None:
    port["running"] = {"version": "0.1.3", "stamp": "older-build", "background": True}
    code, _, err = geumul("app", "--port", "5299")
    assert code == 0, err
    assert port["stopped"] == [5299] and port["served"] == [5299]
    assert "already running" not in err


def test_a_server_someone_started_is_used_as_it_is(port: dict[str, Any], geumul: Run) -> None:
    port["running"] = {"version": "0.1.3", "stamp": "older-build", "background": False}
    code, out, err = geumul("app", "--port", "5299")
    assert code == 0, err
    assert port["stopped"] == [] and port["served"] == []
    got = json.loads(out)
    assert (got["url"], got["reused"]) == ("http://127.0.0.1:5299/", True)
    assert "the running server is geumul 0.1.3" in err


def test_a_background_server_of_this_build_is_used(port: dict[str, Any], geumul: Run) -> None:
    port["running"] = {"version": "0.1.4", "stamp": "this-build", "background": True}
    code, out, err = geumul("app", "--port", "5299")
    assert code == 0, err
    assert port["stopped"] == [] and port["served"] == []
    assert json.loads(out)["reused"] is True
