# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""The write lock: the file the TypeScript store takes too (src/lock.ts)."""

from __future__ import annotations

import json
import os
import subprocess
import sys
import threading
import time
from pathlib import Path

import pytest

from geumul.lock import LockedError, assets_lock, holder, locked


def test_the_lock_file_holds_our_pid_and_goes_when_released(tmp_path: Path) -> None:
    f = assets_lock(tmp_path)
    with locked(f):
        body = json.loads(f.read_text())
        assert body["pid"] == os.getpid() and body["at"].endswith("Z")
        assert (
            f.read_text() == json.dumps(body, separators=(",", ":")) + "\n"
        )  # as JSON.stringify writes it
    assert not f.exists()


def test_it_is_re_entrant(tmp_path: Path) -> None:
    f = assets_lock(tmp_path)
    with locked(f):
        with locked(f):
            assert holder(f) == os.getpid()
        assert f.exists()
    assert not f.exists()


def test_a_dead_holder_is_taken_over(tmp_path: Path) -> None:
    f = assets_lock(tmp_path)
    f.parent.mkdir(parents=True)
    dead = subprocess.run(
        [sys.executable, "-c", "import os; print(os.getpid())"], capture_output=True, text=True
    )
    f.write_text(json.dumps({"pid": int(dead.stdout), "at": "2026-01-01T00:00:00.000Z"}) + "\n")
    with locked(f, wait_s=1):
        assert holder(f) == os.getpid()


def test_a_live_holder_makes_us_wait_then_give_up(tmp_path: Path) -> None:
    f = assets_lock(tmp_path)
    code = f"""
import sys, time
sys.path.insert(0, {str(Path(__file__).resolve().parents[1] / "src")!r})
from geumul.lock import locked
with locked({str(f)!r}):
    print("held", flush=True)
    time.sleep(1.5)
"""
    other = subprocess.Popen([sys.executable, "-c", code], stdout=subprocess.PIPE, text=True)
    assert other.stdout is not None and other.stdout.readline() == "held\n"
    with pytest.raises(LockedError, match="another geumul is writing"), locked(f, wait_s=0.2):
        pass
    t0 = time.monotonic()
    with locked(f, wait_s=5):  # it lets go after 1.5 s
        assert time.monotonic() - t0 < 5
    other.wait()


def test_threads_take_turns(tmp_path: Path) -> None:
    f = assets_lock(tmp_path)
    inside = 0
    most = 0
    guard = threading.Lock()

    def work() -> None:
        nonlocal inside, most
        with locked(f):
            with guard:
                inside += 1
                most = max(most, inside)
            time.sleep(0.01)
            with guard:
                inside -= 1

    threads = [threading.Thread(target=work) for _ in range(8)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    assert most == 1
    assert not f.exists()
