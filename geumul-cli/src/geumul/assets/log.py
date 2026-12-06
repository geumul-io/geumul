# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""The asset log, ``.geumul/assets.jsonl``, as src/assets/log.ts keeps it: one
line per event about an asset, appended, never rewritten. An asset is a stable
id (a_…), not a path, so renaming chair.glb keeps its history. The lines stay
small: a hash, a size, a note; never bytes::

  {"at":"…","by":"agent:coder","hash":"…","id":"a_…","op":"add","path":"models/chair.glb","size":1234,"v":1}
  {"at":"…","by":"julia","from":"disk","hash":"…","id":"a_…","op":"version","size":1250,"v":2}
  {"at":"…","by":"julia","from":"v1","hash":"…","id":"a_…","op":"version","size":1234,"v":3}   a restore
  {"at":"…","by":"…","id":"a_…","op":"tag","tag":"hero"}            and "untag"
  {"at":"…","by":"…","id":"a_…","op":"rename","path":"…","was":"…"} and "move"
  {"at":"…","by":"…","id":"a_…","op":"remove"}

Lines are written exactly as the TypeScript store writes them (keys sorted,
JSON.stringify's spacing and escapes), and read the way it reads them (a line
JSON.parse would refuse is skipped here too), so both fold one log the same.

Reading it back (after Mycelium's transcript reader): the whole log is folded
once, then only what was appended since is read, checked to be the same file
(same inode, no shorter, the same last bytes where we stopped). Anything else
is a different file (a git checkout, a hand edit), folded afresh. A last line
with no newline yet waits for the next read; a line that doesn't parse is
skipped and counted. Each asset keeps the byte offsets of its lines, so its
versions are read with a seek, not a scan.
"""

from __future__ import annotations

import json
import math
import os
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from geumul.assets.objects import geumul_dir
from geumul.assets.ref import is_id

#: How many bytes before the read offset are kept, to tell the same file from another.
TAIL = 256

Event = dict[str, Any]
Version = dict[str, Any]


def log_path(root: Path) -> Path:
    return geumul_dir(root) / "assets.jsonl"


def _utf16_key(s: str) -> bytes:
    """JavaScript's default sort order: by UTF-16 code units."""
    return s.encode("utf-16-be", "surrogatepass")


def event_line(e: Event) -> str:
    """A line as it's written: keys sorted, so a line reads the same however it was made."""
    present = {k: v for k, v in e.items() if v is not None}
    ordered = dict(sorted(present.items(), key=lambda kv: _utf16_key(kv[0])))
    return json.dumps(ordered, ensure_ascii=False, separators=(",", ":"), allow_nan=False) + "\n"


def _refuse_constant(name: str) -> Any:
    raise ValueError(f"{name} isn't JSON")


def parse_line(raw: bytes) -> Any:
    """JSON.parse of a line read as UTF-8 (bad bytes become U+FFFD, as Buffer.toString does)."""
    return json.loads(raw.decode("utf-8", "replace"), parse_constant=_refuse_constant)


def _is_number(v: Any) -> bool:
    return isinstance(v, int | float) and not isinstance(v, bool)


def _truthy(v: Any) -> bool:
    """JavaScript truthiness, for the fields the log copies only when set."""
    if v is None or v is False or v == "":
        return False
    if _is_number(v):
        return v != 0 and not (isinstance(v, float) and math.isnan(v))
    return True


@dataclass
class Asset:
    id: str
    path: str
    #: The newest version.
    head: Version
    #: How many versions it has had (v of the newest).
    versions: int
    tags: list[str]
    removed: bool
    created_at: str
    updated_at: str
    updated_by: str

    def as_json(self) -> dict[str, Any]:
        """The asset as the TypeScript API sends it: the same keys, in the same order."""
        return {
            "id": self.id,
            "path": self.path,
            "head": dict(self.head),
            "versions": self.versions,
            "tags": list(self.tags),
            "removed": self.removed,
            "createdAt": self.created_at,
            "updatedAt": self.updated_at,
            "updatedBy": self.updated_by,
        }


@dataclass
class _Entry:
    asset: Asset
    tags: set[str] = field(default_factory=set)
    #: (offset, length) of each of this asset's lines, oldest first.
    lines: list[tuple[int, int]] = field(default_factory=list)


class AssetLog:
    def __init__(self, root: Path) -> None:
        self.root = Path(root)
        self.file = log_path(self.root)
        self._entries: dict[str, _Entry] = {}
        self._by_path: dict[str, str] = {}
        self._ino = -1
        self._offset = 0
        self._tail = b""
        self._hashes: set[str] = set()
        #: Lines that didn't parse or didn't fit, since the last full fold.
        self.skipped = 0
        #: How many full folds.
        self.folds = 0
        #: How many appends this log has made.
        self.appends = 0
        #: The assets the last refresh changed; None when it folded afresh.
        self.touched: set[str] | None = set()

    # ── reading ──────────────────────────────────────────────────────────────

    def refresh(self) -> bool:
        """Brings the fold up to date with the file; whether anything changed.
        Cheap when nothing did: one stat."""
        self.touched = set()
        try:
            st = os.stat(self.file)
        except OSError:
            # No log (yet, or any more).
            if self._ino == -1 and self._offset == 0:
                return False
            self._reset()
            return True
        if st.st_ino != self._ino or st.st_size < self._offset or not self._same_tail():
            self._reset(st.st_ino)
        if st.st_size == self._offset:
            return False
        return self._read_from(self._offset, st.st_size)

    def _reset(self, ino: int = -1) -> None:
        self._entries.clear()
        self._by_path.clear()
        self._hashes.clear()
        self.touched = None
        self._ino = ino
        self._offset = 0
        self._tail = b""
        self.skipped = 0
        if ino != -1:
            self.folds += 1

    def _same_tail(self) -> bool:
        """Whether the bytes just before where we stopped are still the ones we read."""
        if not self._tail:
            return True
        try:
            fd = os.open(self.file, os.O_RDONLY)
        except OSError:
            return False
        try:
            return os.pread(fd, len(self._tail), self._offset - len(self._tail)) == self._tail
        except OSError:
            return False
        finally:
            os.close(fd)

    def _read_from(self, start: int, end: int) -> bool:
        fd = os.open(self.file, os.O_RDONLY)
        try:
            chunks: list[bytes] = []
            got = 0
            while got < end - start:
                chunk = os.pread(fd, end - start - got, start + got)
                if not chunk:
                    break
                chunks.append(chunk)
                got += len(chunk)
            added = b"".join(chunks)
            self._ino = os.fstat(fd).st_ino
        finally:
            os.close(fd)
        # Whole lines only: a line still being written waits for the next read.
        whole = added[: added.rfind(b"\n") + 1]
        if not whole:
            return False
        pos = 0
        while pos < len(whole):
            nl = whole.index(b"\n", pos)
            self._apply(whole[pos:nl], start + pos, nl + 1 - pos)
            pos = nl + 1
        self._offset = start + len(whole)
        kept = self._tail if len(whole) < TAIL else b""
        self._tail = (kept + whole[-TAIL:])[-TAIL:]
        return True

    def _apply(self, line: bytes, offset: int, length: int) -> None:
        if not line:
            return
        try:
            e = parse_line(line)
        except ValueError:
            self.skipped += 1
            return
        if not isinstance(e, dict) or not is_id(e.get("id")) or not isinstance(e.get("op"), str):
            self.skipped += 1
            return
        aid: str = e["id"]
        op: str = e["op"]
        entry = self._entries.get(aid)
        if isinstance(e.get("hash"), str) and op in ("add", "version"):
            self._hashes.add(e["hash"])
        if self.touched is not None:
            self.touched.add(aid)
        at = e["at"] if isinstance(e.get("at"), str) else ""
        by = e["by"] if isinstance(e.get("by"), str) else ""

        def head() -> Version:
            v: Version = {
                "v": e["v"],
                "hash": e["hash"],
                "size": 0 if e.get("size") is None else e["size"],
                "at": at,
                "by": by,
            }
            if _truthy(e.get("note")):
                v["note"] = e["note"]
            if _truthy(e.get("from")):
                v["from"] = e["from"]
            return v

        if op == "add":
            if (
                not isinstance(e.get("path"), str)
                or not isinstance(e.get("hash"), str)
                or not _is_number(e.get("v"))
            ):
                self.skipped += 1
                return
            if entry:
                # Added again after a remove: the same asset, its versions counting on.
                a = entry.asset
                if a.path != e["path"]:
                    self._unindex_path(a)
                a.path, a.head, a.versions, a.removed = e["path"], head(), e["v"], False
                a.updated_at, a.updated_by = at, by
                entry.lines.append((offset, length))
            else:
                self._entries[aid] = _Entry(
                    Asset(aid, e["path"], head(), e["v"], [], False, at, at, by),
                    set(),
                    [(offset, length)],
                )
            self._by_path[e["path"]] = aid
            return
        if entry is None:
            self.skipped += 1  # an event about an asset never added
            return
        entry.lines.append((offset, length))
        a = entry.asset
        if op == "version":
            if not isinstance(e.get("hash"), str) or not _is_number(e.get("v")):
                self.skipped += 1
                return
            a.head, a.versions, a.updated_at, a.updated_by = head(), e["v"], at, by
        elif op in ("tag", "untag"):
            if not isinstance(e.get("tag"), str):
                self.skipped += 1
                return
            if op == "tag":
                entry.tags.add(e["tag"])
            else:
                entry.tags.discard(e["tag"])
            a.tags = sorted(entry.tags, key=_utf16_key)
            a.updated_at, a.updated_by = at, by
        elif op in ("rename", "move"):
            if not isinstance(e.get("path"), str):
                self.skipped += 1
                return
            self._unindex_path(a)
            a.path, a.updated_at, a.updated_by = e["path"], at, by
            if not a.removed:
                self._by_path[e["path"]] = aid
        elif op == "remove":
            self._unindex_path(a)
            a.removed, a.updated_at, a.updated_by = True, at, by
        else:
            self.skipped += 1

    def _unindex_path(self, a: Asset) -> None:
        if self._by_path.get(a.path) == a.id:
            del self._by_path[a.path]

    # ── writing ──────────────────────────────────────────────────────────────

    def append(self, events: list[Event]) -> None:
        """Appends events as one write, then fsyncs, then reads them back into
        the fold. The caller holds the assets lock and has refreshed, and has
        made every object the events name durable first."""
        if not events:
            return
        text = "".join(event_line(e) for e in events).encode("utf-8")
        self.file.parent.mkdir(parents=True, exist_ok=True)
        fd = os.open(self.file, os.O_WRONLY | os.O_APPEND | os.O_CREAT, 0o644)
        try:
            view = memoryview(text)
            while view:
                view = view[os.write(fd, view) :]
            os.fsync(fd)
        finally:
            os.close(fd)
        self.appends += 1
        self.refresh()

    # ── asking ───────────────────────────────────────────────────────────────

    def all(self) -> list[Asset]:
        """Every asset, removed ones included."""
        return [e.asset for e in self._entries.values()]

    def in_use(self) -> list[Asset]:
        """The assets in use (not removed)."""
        return [a for a in self.all() if not a.removed]

    def get(self, asset_id: str) -> Asset | None:
        e = self._entries.get(asset_id)
        return e.asset if e else None

    def at_path(self, rel: str) -> Asset | None:
        """The asset at a path (from the project root, forward slashes), if one is tracked there."""
        aid = self._by_path.get(rel)
        return self.get(aid) if aid else None

    def last_at_path(self, rel: str) -> Asset | None:
        """The newest asset, removed or not, that was ever at this path: a re-add continues its versions."""
        found: Asset | None = None
        for e in self._entries.values():
            if e.asset.path == rel and (found is None or e.asset.updated_at > found.updated_at):
                found = e.asset
        return found

    def events(self, asset_id: str) -> list[Event]:
        """An asset's events, oldest first, read by seeking to each line."""
        entry = self._entries.get(asset_id)
        if not entry:
            return []
        fd = os.open(self.file, os.O_RDONLY)
        try:
            return [parse_line(os.pread(fd, length, offset)) for offset, length in entry.lines]
        finally:
            os.close(fd)

    def versions(self, asset_id: str) -> list[Version]:
        """Every version an asset has had, oldest first."""
        out: list[Version] = []
        for e in self.events(asset_id):
            if e.get("op") not in ("add", "version") or not isinstance(e.get("hash"), str):
                continue
            v: Version = {
                "v": e.get("v"),
                "hash": e["hash"],
                "size": 0 if e.get("size") is None else e["size"],
                "at": e.get("at"),
                "by": e.get("by"),
            }
            if _truthy(e.get("from")):
                v["from"] = e["from"]
            if _truthy(e.get("note")):
                v["note"] = e["note"]
            out.append(v)
        return out

    def referenced(self) -> frozenset[str]:
        """Every hash any version of any asset names: what gc keeps, and all the server will serve."""
        return frozenset(self._hashes)

    @property
    def size(self) -> int:
        """The byte offset read up to: everything before it is folded."""
        return self._offset
