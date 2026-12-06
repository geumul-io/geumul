# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""A write lock between processes, the same file the TypeScript CLI and server
take (src/lock.ts), so the two never write a project at once while both exist.

The lock is a file created with O_EXCL holding ``{"pid":…,"at":…}``. Whoever
writes a project's scenes or assets holds it for the length of the write. A lock
whose pid is dead is stale and is taken over. It is re-entrant in a thread (a
write that calls another write is fine), and threads of one process take turns.
"""

from __future__ import annotations

import json
import os
import threading
import time
from collections.abc import Generator
from contextlib import contextmanager
from pathlib import Path

from geumul.exceptions import GeumulError
from geumul.home import iso_now

WAIT_S = 10.0
STEP_S = 0.02


class LockedError(GeumulError):
    """Another geumul held the lock for longer than we'd wait (exit 3)."""


_local = threading.local()
_guards: dict[str, threading.RLock] = {}
_guards_lock = threading.Lock()


def _guard(file: str) -> threading.RLock:
    with _guards_lock:
        return _guards.setdefault(file, threading.RLock())


def _alive(pid: int) -> bool:
    try:
        os.kill(pid, 0)
    except PermissionError:
        return True  # it exists, but belongs to someone else
    except OSError:
        return False
    return True


def holder(file: Path) -> int | None:
    try:
        pid = json.loads(file.read_text(encoding="utf-8")).get("pid")
    except (OSError, ValueError, AttributeError):
        return None
    return pid if isinstance(pid, int) and not isinstance(pid, bool) and pid > 0 else None


def _try_take(file: Path) -> str:
    """ "taken", or why not: "held" by a live process, or "stale"."""
    try:
        fd = os.open(file, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o644)
    except FileExistsError:
        pid = holder(file)
        if pid is None:  # being written right now: give it a moment
            return "held"
        return "stale" if pid != os.getpid() and not _alive(pid) else "held"
    try:
        os.write(
            fd,
            (
                json.dumps({"pid": os.getpid(), "at": iso_now()}, separators=(",", ":")) + "\n"
            ).encode(),
        )
    finally:
        os.close(fd)
    return "taken"


def _take_over(file: Path) -> None:
    try:
        file.unlink()
    except FileNotFoundError:
        pass  # someone else took it over first


def _acquire(file: Path, wait_s: float) -> None:
    file.parent.mkdir(parents=True, exist_ok=True)
    until = time.monotonic() + wait_s
    while True:
        r = _try_take(file)
        if r == "taken":
            return
        if r == "stale":
            _take_over(file)
            continue
        if time.monotonic() >= until:
            raise LockedError(
                f"{file} is held by process {holder(file) or '?'}; another geumul is writing"
            )
        time.sleep(STEP_S)


def _release(file: Path) -> None:
    # Only our own lock: never one taken over from us as stale.
    if holder(file) == os.getpid():
        _take_over(file)


@contextmanager
def locked(file: Path | str, wait_s: float = WAIT_S) -> Generator[None]:
    """Holds the lock for the ``with`` block, waiting up to ``wait_s`` for another holder."""
    file = Path(file)
    key = str(file.resolve() if file.parent.exists() else file.absolute())
    depths: dict[str, int] = _local.__dict__.setdefault("depths", {})
    depth = depths.get(key, 0)
    guard = _guard(key)
    if not depth:
        if not guard.acquire(timeout=wait_s):
            raise LockedError(f"{file} is held by another thread of this process")
        try:
            _acquire(file, wait_s)
        except BaseException:
            guard.release()
            raise
    depths[key] = depth + 1
    try:
        yield
    finally:
        if depth:
            depths[key] = depth
        else:
            del depths[key]
            try:
                _release(file)
            finally:
                guard.release()


def scenes_lock(root: Path) -> Path:
    return Path(root) / ".geumul" / "scenes.lock"


def assets_lock(root: Path) -> Path:
    return Path(root) / ".geumul" / "assets.lock"
