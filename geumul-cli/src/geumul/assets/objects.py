# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""Content-addressed bytes: every version of every asset, stored once, by its
sha256, at ``.geumul/objects/<h[0:2]>/<h>``. The same layout the TypeScript
store wrote, so a project it wrote reads the same.

An object is written before any log line names it: streamed (hashed on the way)
into a randomly named .part file, fsynced, then linked into place only if no
object of that hash is there yet (a link fails on an existing name, so two
writers can't clobber each other, and a duplicate costs nothing). So a crash
leaves at worst an object no line points to, which ``geumul gc`` sweeps, and
never a line pointing at nothing.
"""

from __future__ import annotations

import hashlib
import os
import re
import secrets
import time
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
from typing import IO

HASH = re.compile(r"^[0-9a-f]{64}$")
CHUNK = 1 << 20
#: A .part file younger than this may be a write in flight elsewhere.
PART_GRACE_S = 3600


def geumul_dir(root: Path) -> Path:
    return Path(root) / ".geumul"


def objects_dir(root: Path) -> Path:
    return geumul_dir(root) / "objects"


def object_path(root: Path, h: str) -> Path:
    if not HASH.match(h):
        raise ValueError(f"not an object hash: {h}")
    return objects_dir(root) / h[:2] / h


def has_object(root: Path, h: str) -> bool:
    return bool(HASH.match(h)) and object_path(root, h).exists()


def hash_file(file: Path) -> tuple[str, int]:
    """sha256 and size of a file, read in chunks (a GLB can be hundreds of MB)."""
    digest = hashlib.sha256()
    size = 0
    with open(file, "rb") as f:
        while chunk := f.read(CHUNK):
            digest.update(chunk)
            size += len(chunk)
    return digest.hexdigest(), size


def _fsync_dir(d: Path) -> None:
    """Makes a new name durable. Not every platform allows it; it's a bonus there."""
    try:
        fd = os.open(d, os.O_RDONLY)
    except OSError:
        return
    try:
        os.fsync(fd)
    except OSError:
        pass
    finally:
        os.close(fd)


@dataclass(frozen=True)
class Stored:
    hash: str
    size: int
    #: False when an object of that hash was already there (the copy is dropped).
    created: bool


def store_object(root: Path, file: Path) -> Stored:
    """Copies a file into the object store in one pass, hashing as it goes.
    Returns once the object is durable."""
    with open(file, "rb") as src:
        stored = store_stream(root, src)
    assert stored is not None
    return stored


def store_stream(
    root: Path, src: IO[bytes], keep: Callable[[str], bool] | None = None
) -> Stored | None:
    """Copies bytes read from ``src`` into the object store, as store_object
    does. With ``keep``, they're stored only if it says yes to their hash (None
    when it doesn't): for bytes read to find out what they are."""
    d = objects_dir(root)
    d.mkdir(parents=True, exist_ok=True)
    part = d / f".{secrets.token_hex(8)}.part"
    digest = hashlib.sha256()
    size = 0
    try:
        with open(part, "xb") as out:
            while chunk := src.read(CHUNK):
                digest.update(chunk)
                size += len(chunk)
                out.write(chunk)
            out.flush()
            os.fsync(out.fileno())
        h = digest.hexdigest()
        if keep is not None and not keep(h):
            return None
        dest = object_path(root, h)
        dest.parent.mkdir(parents=True, exist_ok=True)
        try:
            os.link(part, dest)
            created = True
        except FileExistsError:
            created = False
        if created:
            _fsync_dir(dest.parent)
        return Stored(h, size, created)
    finally:
        part.unlink(missing_ok=True)


def list_objects(root: Path) -> list[str]:
    """Every object on disk, by hash."""
    hashes: list[str] = []
    try:
        fans = sorted(os.listdir(objects_dir(root)))
    except OSError:
        return []
    for fan in fans:
        if not re.fullmatch(r"[0-9a-f]{2}", fan):
            continue
        for name in sorted(os.listdir(objects_dir(root) / fan)):
            if HASH.match(name) and name.startswith(fan):
                hashes.append(name)
    return hashes


@dataclass(frozen=True)
class Swept:
    removed: list[str]
    bytes: int
    parts: int


def sweep(
    root: Path, referenced: set[str], *, dry_run: bool = False, now: float | None = None
) -> Swept:
    """Removes objects no version names, and .part files left by a crash (older
    than an hour, so a write in flight elsewhere is never touched). The caller
    holds the assets lock."""
    now = time.time() if now is None else now
    removed: list[str] = []
    total = 0
    for h in list_objects(root):
        if h in referenced:
            continue
        f = object_path(root, h)
        total += f.stat().st_size
        removed.append(h)
        if not dry_run:
            f.unlink(missing_ok=True)
    parts = 0
    try:
        names = os.listdir(objects_dir(root))
    except OSError:
        names = []
    for name in names:
        if not name.endswith(".part"):
            continue
        f = objects_dir(root) / name
        if now - f.stat().st_mtime < PART_GRACE_S:
            continue
        parts += 1
        if not dry_run:
            f.unlink(missing_ok=True)
    return Swept(removed, total, parts)
