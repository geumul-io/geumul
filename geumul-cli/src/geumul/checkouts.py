# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""Where a scene lives (#163): the other checkouts of a project's repository, and showing
a project's file in the system's file manager.

An agent usually works in a git worktree of the person's repository: another folder, on
no project list (a command run there doesn't add it, #156), so its scenes are nowhere in
the studio. The studio asks git for the project's worktrees and says which hold scenes."""

from __future__ import annotations

import os
import shutil
import subprocess
import sys
import time
from pathlib import Path
from typing import Any
from urllib.parse import quote

from geumul.home import read_registry

#: How long a project's checkouts are remembered: the page asks on every visit.
CACHE_S = 30.0
_cache: dict[str, tuple[float, list[dict[str, Any]]]] = {}


def worktrees(root: Path) -> list[Path]:
    """Every checkout of ``root``'s git repository, ``root`` included; [] outside git."""
    try:
        r = subprocess.run(
            ["git", "-C", str(root), "worktree", "list", "--porcelain"],
            capture_output=True,
            text=True,
            timeout=5,
            check=False,
        )
    except (OSError, subprocess.TimeoutExpired):
        return []
    if r.returncode != 0:
        return []
    return [
        Path(line[len("worktree ") :])
        for line in r.stdout.splitlines()
        if line.startswith("worktree ")
    ]


def _same(a: Path, b: Path) -> bool:
    try:
        return a == b or a.resolve() == b.resolve()
    except OSError:
        return a == b


def other_checkouts(root: Path) -> list[dict[str, Any]]:
    """The other checkouts of ``root``'s repository that aren't on the project list and hold
    scenes: ``{path, scenes}``, each scene's file from that checkout's folder."""
    from geumul.scene.files import find_scenes

    key = str(root)
    now = time.monotonic()
    hit = _cache.get(key)
    if hit and now - hit[0] < CACHE_S:
        return hit[1]
    listed = [Path(p["path"]) for p in read_registry()]
    found: list[dict[str, Any]] = []
    for wt in worktrees(root):
        if _same(wt, root) or not wt.is_dir() or any(_same(wt, p) for p in listed):
            continue
        scenes = find_scenes(wt)
        if scenes:
            found.append({"path": str(wt), "scenes": [s.rel for s in scenes]})
    _cache[key] = (now, found)
    return found


def forget_cache() -> None:
    _cache.clear()


class RevealRefused(ValueError):
    """The path isn't a file or folder inside a listed project."""


def reveal_target(raw: object) -> Path:
    """``raw`` as a path that may be shown: absolute, and once resolved (no ``..``, no symlink
    out) inside a listed project's folder, and there."""
    if not isinstance(raw, str) or not raw or not os.path.isabs(raw):
        raise RevealRefused("send { path }: a file's full path")
    try:
        target = Path(raw).resolve(strict=True)
    except (OSError, RuntimeError):
        raise RevealRefused("there's nothing at that path") from None
    for p in read_registry():
        try:
            root = Path(p["path"]).resolve(strict=True)
        except (OSError, RuntimeError):
            continue
        if target == root or root in target.parents:
            return target
    raise RevealRefused("that path isn't in a project on the list")


def reveal_command(target: Path) -> list[str] | None:
    """How this system's file manager shows ``target`` selected, without opening or running
    it; None when there's no way. A folder is opened (showing what's in it)."""
    if sys.platform == "darwin":
        return ["open", "-R", str(target)]
    if sys.platform == "win32":
        return ["explorer", f"/select,{target}"]
    if shutil.which("dbus-send"):
        # The freedesktop file manager interface: selects the file in its folder.
        uri = "file://" + quote(str(target))
        return [
            "dbus-send",
            "--session",
            "--dest=org.freedesktop.FileManager1",
            "--type=method_call",
            "/org/freedesktop/FileManager1",
            "org.freedesktop.FileManager1.ShowItems",
            f"array:string:{uri}",
            "string:",
        ]
    if shutil.which("xdg-open"):
        # Opens the folder the file is in, never the file.
        return ["xdg-open", str(target if target.is_dir() else target.parent)]
    return None


def reveal(target: Path) -> bool:
    """Shows ``target`` in the file manager; False when this system has no way."""
    cmd = reveal_command(target)
    if cmd is None:
        return False
    subprocess.Popen(  # noqa: S603 - a fixed program, the path as one argument, no shell
        cmd,
        stdin=subprocess.DEVNULL,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        start_new_session=True,
    )
    return True
