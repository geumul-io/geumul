# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""Old versions' bytes, brought back from git. The log is committed with the
project, but the objects aren't (.geumul/.gitignore leaves them out: git has
its own copy of every file that was committed). So in a teammate's clone, or
after the objects were cleared, a version's bytes are found again in git's
history of the paths the asset has had: the blob whose sha256 is the
version's. Blobs of another size are never read, so it's cheap, and each one
found is stored as an object, so it's looked for once.

What this can't bring back: a version made and replaced between two commits
(git never saw it), and a file the repository stores in Git LFS (git's history
holds only a pointer to it). ``missing_note`` says which.
"""

from __future__ import annotations

import subprocess
from collections.abc import Iterable
from pathlib import Path

from geumul.assets.objects import has_object, store_stream

#: Enough for git to walk a big history; a command that takes longer is given up on.
GIT_TIMEOUT_S = 60.0


def _git(root: Path, *args: str, stdin: str | None = None) -> str | None:
    """git's output, run in the project; None when git isn't there, this isn't a repository, or it fails."""
    try:
        done = subprocess.run(
            ["git", *args],
            cwd=root,
            input=stdin,
            capture_output=True,
            text=True,
            timeout=GIT_TIMEOUT_S,
            check=False,
        )
    except (OSError, subprocess.TimeoutExpired):
        return None
    return done.stdout if done.returncode == 0 else None


def from_git(root: Path, paths: Iterable[str], wanted: dict[str, int]) -> set[str]:
    """Brings back the bytes of each version in ``wanted`` (sha256 → size) that
    git's history of ``paths`` (from the project root) has, as objects; the
    hashes it brought back."""
    paths = list(dict.fromkeys(paths))
    wanted = {h: n for h, n in wanted.items() if not has_object(root, h)}
    if not paths or not wanted:
        return set()
    prefix = _git(root, "rev-parse", "--show-prefix")
    if prefix is None:
        return set()
    prefix = prefix.strip()
    commits = _git(root, "rev-list", "--all", "--", *paths)
    if not commits:
        return set()
    # Each path in each commit that touched one: its blob and size, without reading it.
    asks = [f"{c}:{prefix}{p}" for c in commits.split() for p in paths]
    listed = _git(
        root,
        "cat-file",
        "--batch-check=%(objectname) %(objecttype) %(objectsize)",
        stdin="\n".join(asks) + "\n",
    )
    if not listed:
        return set()
    sizes = set(wanted.values())
    blobs: dict[str, None] = {}
    for line in listed.splitlines():
        parts = line.split(" ")
        if len(parts) == 3 and parts[1] == "blob" and parts[2].isdigit() and int(parts[2]) in sizes:
            blobs[parts[0]] = None
    got: set[str] = set()
    for blob in blobs:
        if len(got) == len(wanted):
            break
        try:
            with subprocess.Popen(
                ["git", "cat-file", "blob", blob],
                cwd=root,
                stdout=subprocess.PIPE,
                stderr=subprocess.DEVNULL,
            ) as proc:
                assert proc.stdout is not None
                stored = store_stream(root, proc.stdout, keep=lambda h: h in wanted)
                proc.wait(GIT_TIMEOUT_S)
        except (OSError, subprocess.TimeoutExpired):
            continue
        if stored and proc.returncode == 0:
            got.add(stored.hash)
    return got


def missing_note(root: Path, path: str, v: int | None = None) -> str:
    """Why a version's bytes can't be had here, naming the asset and the version."""
    which = f"{path} v{v}" if v is not None else path
    if _git(root, "rev-parse", "--git-dir") is None:
        return f"{which} isn't on this machine"
    attr = _git(root, "check-attr", "filter", "--", path) or ""
    if attr.strip().endswith(": lfs"):
        return (
            f"{which} isn't on this machine, and this repository stores {path} in Git LFS: "
            "geumul can't bring old versions back from its history yet"
        )
    return f"{which} isn't on this machine or in the repository's history"


def commit_of(root: Path, rel: str) -> dict[str, str] | None:
    """The commit a working file came from: ``{commit, author}`` of the last
    commit that touched ``rel``, when the file is exactly as that commit left it
    (as git would store it, so a Git LFS file compares by its pointer). None when
    it was changed since, by hand, or git can't say."""
    prefix = _git(root, "rev-parse", "--show-prefix")
    if prefix is None:
        return None
    path = prefix.strip() + rel
    committed = _git(root, "rev-parse", "--verify", "--quiet", f"HEAD:{path}")
    working = _git(root, "hash-object", "--", rel)
    if not committed or not working or committed.strip() != working.strip():
        return None
    last = _git(root, "log", "-1", "--format=%H%x00%an", "--", rel)
    if not last or "\0" not in last:
        return None
    sha, author = last.strip().split("\0", 1)
    return {"commit": sha, "author": author} if sha else None
