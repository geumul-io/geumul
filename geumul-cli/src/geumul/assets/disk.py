# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""Has an asset's working file changed since its newest version? As
src/assets/disk.ts answers it. Hashing every file on every look would be slow
with thousands of GLBs, so each file's hash is kept against its stat key
(mtime, size, inode), as git and Mycelium do. A file whose key still matches
isn't read again. A different size is a change without reading at all. A key
taken within 2 s of the file's mtime is "racy" (the file could change again in
the same mtime tick) and isn't kept, so it is hashed again next time.

The cache is derived: .geumul/stat-cache.json, the same file and keys the
TypeScript store keeps (mtime in Node's mtimeMs), so either reuses the other's.
"""

from __future__ import annotations

import json
import os
import secrets
import time
from pathlib import Path
from typing import Any

from geumul.assets.log import Asset
from geumul.assets.objects import geumul_dir, hash_file
from geumul.js import stringify

RACY_MS = 2000


def mtime_ms(st: os.stat_result) -> float:
    """Node's mtimeMs: seconds × 1e3 + nanoseconds / 1e6, as doubles."""
    sec, nsec = divmod(st.st_mtime_ns, 1_000_000_000)
    return sec * 1e3 + nsec / 1e6


def _key(st: os.stat_result) -> dict[str, Any]:
    return {"m": mtime_ms(st), "s": st.st_size, "i": st.st_ino}


class DiskState:
    def __init__(self, root: Path) -> None:
        self.root = Path(root)
        self.file = geumul_dir(self.root) / "stat-cache.json"
        self._cache: dict[str, dict[str, Any]] | None = None
        self._dirty = False
        #: How many files were read to hash them.
        self.hashed = 0

    def _entries(self) -> dict[str, dict[str, Any]]:
        if self._cache is None:
            try:
                files = json.loads(self.file.read_text(encoding="utf-8")).get("files")
                self._cache = files if isinstance(files, dict) else {}
            except (OSError, ValueError, AttributeError):
                self._cache = {}
        return self._cache

    def _abs(self, rel: str) -> Path:
        return self.root.joinpath(*rel.split("/"))

    def remember(self, rel: str, st: os.stat_result, h: str, now: float | None = None) -> None:
        """Notes a file's hash against its stat now, unless the stat is racy."""
        entries = self._entries()
        now = time.time() * 1000 if now is None else now
        if now - mtime_ms(st) < RACY_MS:
            if rel in entries:
                del entries[rel]
                self._dirty = True
            return
        entries[rel] = {**_key(st), "h": h}
        self._dirty = True

    def forget(self, rel: str) -> None:
        if rel in self._entries():
            del self._entries()[rel]
            self._dirty = True

    def hash_of(self, rel: str) -> tuple[str, int] | None:
        """The working file's (hash, size), from the cache when its stat key still matches; None when it's gone."""
        path = self._abs(rel)
        try:
            st = path.stat()
        except OSError:
            return None
        if not path.is_file():
            return None
        k = self._entries().get(rel)
        if (
            isinstance(k, dict)
            and k.get("m") == mtime_ms(st)
            and k.get("s") == st.st_size
            and k.get("i") == st.st_ino
        ):
            return k["h"], st.st_size
        self.hashed += 1
        h, size = hash_file(path)
        # Only if it didn't change while it was read.
        try:
            after = path.stat()
        except OSError:
            after = None
        if after and mtime_ms(after) == mtime_ms(st) and after.st_size == size:
            self.remember(rel, st, h)
        return h, size

    def status(self, a: Asset) -> tuple[str, str | None]:
        """ok, changed (the bytes differ from the newest version), or missing; and the hash when it was read."""
        path = self._abs(a.path)
        try:
            st = path.stat()
        except OSError:
            return "missing", None
        if not path.is_file():
            return "missing", None
        # A different size is a different file; no need to read it.
        if st.st_size != a.head.get("size"):
            return "changed", None
        got = self.hash_of(a.path)
        if not got:
            return "missing", None
        return ("ok" if got[0] == a.head.get("hash") else "changed"), got[0]

    def statuses(self, assets: list[Asset]) -> dict[str, str]:
        out = {a.id: self.status(a)[0] for a in assets}
        self.save()
        return out

    def save(self) -> None:
        """Writes the cache if it changed. Derived data: a failure here costs only re-hashing."""
        if not self._dirty or self._cache is None:
            return
        tmp = self.file.with_name(f"{self.file.name}.{os.getpid()}.{secrets.token_hex(3)}.tmp")
        try:
            tmp.write_text(stringify({"files": self._cache}), encoding="utf-8")
            tmp.replace(self.file)
            self._dirty = False
        except OSError:
            tmp.unlink(missing_ok=True)
