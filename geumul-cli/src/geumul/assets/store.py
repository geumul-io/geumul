# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""A project's assets: the log, the objects, and what's on disk, together. As
src/assets/store.ts keeps them, with the same messages, so either can write a
project the other reads.

Every write runs under .geumul/assets.lock, the lock the TypeScript server and
CLI take too, so nothing interleaves. The order is always: the objects, made
durable; then the log lines, in one append, fsynced. A crash between the two
leaves objects no line names, which ``gc`` sweeps; never a line naming bytes
that aren't there.
"""

from __future__ import annotations

import math
import os
import posixpath
import re
import secrets
import shutil
from collections.abc import Callable
from pathlib import Path
from typing import Any, TypeVar

from geumul.assets.derived import is_model, model_stats
from geumul.assets.disk import DiskState, mtime_ms
from geumul.assets.log import Asset, AssetLog, Event
from geumul.assets.objects import geumul_dir, has_object, object_path, store_object, sweep
from geumul.assets.ref import new_id, parse_ref, token_of
from geumul.exceptions import UsageError
from geumul.home import iso_now
from geumul.js import locale_key
from geumul.lock import assets_lock, locked

T = TypeVar("T")

#: How long a write waits for another writer: a big add can take a while.
LOCK_WAIT_S = 10 * 60.0

TAG = re.compile(r"[a-z0-9][a-z0-9._-]{0,39}", re.I)

#: What git should leave out of .geumul: bytes and anything made from them.
GITIGNORE = """# Written by geumul. assets.jsonl is the history: commit it. The bytes are
# kept here by hash, and git keeps its own copy of what's committed, so they
# stay on this machine (`geumul versions` says when a version's bytes aren't).
objects/
thumbs/
stats/
stat-cache.json
*.lock
*.tmp
# config.toml is the project's settings: commit it.
"""


class AssetError(UsageError):
    """A request the store can't do as asked (a usage error to the CLI, 422 to the API)."""


def _check_tags(tags: list[str]) -> None:
    for t in tags:
        if not TAG.fullmatch(t):
            raise AssetError(f'"{t}" can\'t be a tag: letters, digits, . _ -, up to 40')


def _ext(p: str) -> str:
    return posixpath.splitext(p)[1][1:].lower()


def _js_number(text: str) -> float:
    """Number(text), for a version name with its v taken off."""
    t = text.strip()
    if not t:
        return 0
    try:
        return float(t)
    except ValueError:
        return math.nan


def added(
    aid: str, path: str, v: int, h: str, size: int, result: str, tagged: list[str]
) -> dict[str, Any]:
    return {
        "id": aid,
        "path": path,
        "v": v,
        "hash": h,
        "size": size,
        "result": result,
        "tagged": tagged,
    }


class AssetStore:
    def __init__(self, root: Path | str) -> None:
        self.root = Path(root)
        self.log = AssetLog(self.root)
        self.disk = DiskState(self.root)
        self.log.refresh()

    # ── paths ────────────────────────────────────────────────────────────────

    def rel(self, abs_path: str | Path) -> str:
        """A project path, forward slashes, for a file inside the project."""
        rel = os.path.relpath(os.path.abspath(abs_path), self.root)
        if rel == "." or rel.startswith("..") or os.path.isabs(rel):
            raise AssetError(f"{abs_path} is outside the project ({self.root})")
        parts = rel.split(os.sep)
        if parts[0] in (".geumul", ".git"):
            raise AssetError(f"{'/'.join(parts)} is geumul's or git's own; it can't be an asset")
        return "/".join(parts)

    def abs(self, rel: str) -> Path:
        return self.root.joinpath(*rel.split("/"))

    def resolve(self, ref: str) -> Asset:
        """An asset by id, token (its version ignored here) or path (absolute, or from the project root)."""
        self.log.refresh()
        named = parse_ref(ref)
        if named:
            a = self.log.get(named[0])
            if not a:
                raise AssetError(f"no asset {ref}")
            return a
        rel = self.rel(ref) if os.path.isabs(ref) else "/".join(ref.split(os.sep))
        a = self.log.at_path(rel)
        if not a:
            raise AssetError(f"no asset at {rel}; `geumul assets` lists them")
        return a

    def _live(self, ref: str) -> Asset:
        """An asset in use: writes to a removed one are refused (adding its path again brings it back)."""
        a = self.resolve(ref)
        if a.removed:
            raise AssetError(
                f"{a.path} ({a.id}) was removed; `geumul add` its file to bring it back"
            )
        return a

    def _write(self, fn: Callable[[], T]) -> T:
        with locked(assets_lock(self.root), LOCK_WAIT_S):
            self.log.refresh()
            ignore = geumul_dir(self.root) / ".gitignore"
            if not ignore.exists():
                ignore.parent.mkdir(parents=True, exist_ok=True)
                ignore.write_text(GITIGNORE, encoding="utf-8")
            try:
                return fn()
            finally:
                self.disk.save()

    # ── writes ───────────────────────────────────────────────────────────────

    def add(
        self, files: list[str], *, by: str, note: str | None = None, tags: list[str] | None = None
    ) -> list[dict[str, Any]]:
        """Records files: a new asset for an untracked path (or the removed asset
        that was there, its versions counting on), a new version where the bytes
        differ from the newest, nothing where they're the same. Every object is
        stored first; then one append, one fsync, for the whole batch."""
        tags = tags or []
        _check_tags(tags)
        rels = list(dict.fromkeys(self.rel(f) for f in files))
        for rel in rels:
            if not self.abs(rel).is_file():
                raise AssetError(f"{rel} isn't a file")

        def run() -> list[dict[str, Any]]:
            at = iso_now()
            events: list[Event] = []
            out: list[dict[str, Any]] = []
            for rel in rels:
                path = self.abs(rel)
                before = path.stat()
                stored = store_object(self.root, path)
                try:
                    after = path.stat()
                except OSError:
                    after = None
                if after and mtime_ms(after) == mtime_ms(before) and after.st_size == stored.size:
                    self.disk.remember(rel, after, stored.hash)
                current = self.log.at_path(rel)
                gone = None if current else self.log.last_at_path(rel)
                h, size = stored.hash, stored.size
                if current and current.head["hash"] == h:
                    aid, v, result = current.id, current.head["v"], "same"
                elif current:
                    aid, v, result = current.id, current.versions + 1, "version"
                    events.append(
                        {
                            "id": aid,
                            "op": "version",
                            "at": at,
                            "by": by,
                            "v": v,
                            "hash": h,
                            "size": size,
                            "from": "disk",
                            "note": note,
                        }
                    )
                elif gone:
                    aid, v, result = gone.id, gone.versions + 1, "readded"
                    events.append(
                        {
                            "id": aid,
                            "op": "add",
                            "at": at,
                            "by": by,
                            "path": rel,
                            "v": v,
                            "hash": h,
                            "size": size,
                            "note": note,
                        }
                    )
                else:
                    taken = {e["id"] for e in events}
                    aid = new_id(lambda x, taken=taken: self.log.get(x) is not None or x in taken)
                    v, result = 1, "added"
                    events.append(
                        {
                            "id": aid,
                            "op": "add",
                            "at": at,
                            "by": by,
                            "path": rel,
                            "v": v,
                            "hash": h,
                            "size": size,
                            "note": note,
                        }
                    )
                prior = current or gone
                had = set(prior.tags) if prior and result != "added" else set()
                tagged = [t for t in tags if t not in had]
                for tag in tagged:
                    events.append({"id": aid, "op": "tag", "at": at, "by": by, "tag": tag})
                out.append(added(aid, rel, v, h, size, result, tagged))
            self.log.append(events)
            return out

        return self._write(run)

    def versions(self, ref: str) -> tuple[Asset, list[dict[str, Any]]]:
        """Every version, oldest first, and whether its bytes are on this machine."""
        asset = self.resolve(ref)
        return asset, [
            {**v, "present": has_object(self.root, v["hash"])} for v in self.log.versions(asset.id)
        ]

    def restore(
        self, ref: str, which: str | None, *, by: str, note: str | None = None, force: bool = False
    ) -> dict[str, Any]:
        """Puts an old version back as the working file and records it as a new
        version (v5 = v3's bytes): history is never rewritten. Refuses to
        overwrite changes on disk that no version holds, unless forced."""

        def run() -> dict[str, Any]:
            a = self._live(ref)
            token = parse_ref(ref)
            named = (
                which
                if which is not None
                else (f"v{token[1]}" if token and token[1] is not None else None)
            )
            if not named:
                raise AssetError(
                    f"restore needs a version: `geumul restore {a.path} v1`, or a token such as {token_of(a.id, 1)}"
                )
            n = _js_number(re.sub(r"^v", "", named))
            version = next((x for x in self.log.versions(a.id) if x["v"] == n), None)
            if not version:
                raise AssetError(f"{a.path} has no version {named} (it has v1–v{a.versions})")
            nv = version["v"]
            if not has_object(self.root, version["hash"]):
                raise AssetError(f"{a.path} v{nv}: bytes not on this machine")
            if not force:
                self._refuse_unrecorded(a, "restore over it")
            # The working file, written aside and renamed; then the line.
            dest = self.abs(a.path)
            dest.parent.mkdir(parents=True, exist_ok=True)
            tmp = dest.with_name(f"{dest.name}.{os.getpid()}.{secrets.token_hex(3)}.tmp")
            try:
                shutil.copyfile(object_path(self.root, version["hash"]), tmp)
                tmp.replace(dest)
            except BaseException:
                tmp.unlink(missing_ok=True)
                raise
            self.disk.forget(a.path)
            v = a.versions + 1
            self.log.append(
                [{"id": a.id, "op": "version", "at": iso_now(), "by": by, "v": v, "hash": version["hash"],
                  "size": version["size"], "from": f"v{nv}", "note": note}]
            )  # fmt: skip
            return added(a.id, a.path, v, version["hash"], version["size"], "version", [])

        return self._write(run)

    def _refuse_unrecorded(self, a: Asset, doing: str) -> None:
        """Changes on disk that no version holds would be lost: say so rather than lose them."""
        got = self.disk.hash_of(a.path)
        if not got or got[0] == a.head["hash"]:
            return
        if any(x["hash"] == got[0] for x in self.log.versions(a.id)):
            return
        raise AssetError(
            f"{a.path} has changes on disk that no version holds; `geumul add {a.path}` to keep them, or --force to {doing}"
        )

    def tag(self, ref: str, tags: list[str], by: str, untag: bool = False) -> dict[str, Any]:
        _check_tags(tags)

        def run() -> dict[str, Any]:
            a = self._live(ref)
            has = set(a.tags)
            changed = [t for t in dict.fromkeys(tags) if (t in has) == untag]
            at = iso_now()
            self.log.append(
                [
                    {"id": a.id, "op": "untag" if untag else "tag", "at": at, "by": by, "tag": t}
                    for t in changed
                ]
            )
            now = self.log.get(a.id)
            return {
                "id": a.id,
                "path": a.path,
                "tags": list(now.tags if now else a.tags),
                "changed": changed,
            }

        return self._write(run)

    def move(self, ref: str, to: str, by: str) -> dict[str, Any]:
        """Moves the working file and records it: "rename" within a folder, "move"
        to another. The asset keeps its id, so its history goes with it. A folder
        as the destination (or a path ending in /) keeps the file's name."""

        def run() -> dict[str, Any]:
            a = self._live(ref)
            dest_abs = Path(os.path.abspath(to))
            if re.search(r"[/\\]$", to) or dest_abs.is_dir():
                dest_abs = dest_abs / posixpath.basename(a.path)
            dest = self.rel(dest_abs)
            if dest == a.path:
                raise AssetError(f"{a.path} is already there")
            if dest_abs.exists():
                raise AssetError(f"{dest} already exists")
            if self.log.at_path(dest):
                raise AssetError(f"{dest} is already an asset")
            was = a.path
            src = self.abs(was)
            if src.exists():
                dest_abs.parent.mkdir(parents=True, exist_ok=True)
                os.rename(src, dest_abs)
            self.disk.forget(a.path)
            op = "rename" if posixpath.dirname(dest) == posixpath.dirname(a.path) else "move"
            self.log.append(
                [{"id": a.id, "op": op, "at": iso_now(), "by": by, "path": dest, "was": was}]
            )
            return {"id": a.id, "from": was, "path": dest, "op": op}

        return self._write(run)

    def remove(
        self, ref: str, *, by: str, delete_file: bool = False, force: bool = False
    ) -> dict[str, Any]:
        """Stops tracking an asset. Its history and bytes stay, and adding the path
        again continues it. The working file stays unless ``delete_file``;
        changes on disk no version holds are never deleted without ``force``."""

        def run() -> dict[str, Any]:
            a = self._live(ref)
            if delete_file and not force:
                self._refuse_unrecorded(a, "delete it")
            self.log.append([{"id": a.id, "op": "remove", "at": iso_now(), "by": by}])
            deleted = False
            if delete_file and self.abs(a.path).exists():
                self.abs(a.path).unlink()
                deleted = True
            self.disk.forget(a.path)
            return {"id": a.id, "path": a.path, "deleted": deleted}

        return self._write(run)

    def gc(self, *, dry_run: bool = False) -> dict[str, Any]:
        """Deletes objects no version of any asset names (crash leftovers, mostly)."""

        def run() -> dict[str, Any]:
            s = sweep(self.root, set(self.log.referenced()), dry_run=dry_run)
            return {"removed": s.removed, "bytes": s.bytes, "parts": s.parts}

        return self._write(run)

    # ── reads ────────────────────────────────────────────────────────────────

    def listing(
        self,
        *,
        query: str | None = None,
        tags: list[str] | None = None,
        format: str | None = None,  # noqa: A002 - the TypeScript's name, and the flag's
        animated: bool | None = None,
    ) -> list[dict[str, Any]]:
        """The assets in use, with what's on disk and their stats. ``query``
        matches the path or a clip name (case ignored); ``tags`` must all be on
        it; ``format`` is the extension; ``animated`` keeps models with clips
        (True) or without (False)."""
        self.log.refresh()
        q = query.lower() if query else None
        fmt = re.sub(r"^\.", "", format.lower()) if format else None
        tags = tags or []
        rows = []
        for a in self.log.in_use():
            if not all(t in a.tags for t in tags) or (fmt and _ext(a.path) != fmt):
                continue
            stats = model_stats(self.root, a.head["hash"], a.path) if is_model(a.path) else None
            clips = (stats or {}).get("clips") or []
            if q and q not in a.path.lower() and not any(q in c["name"].lower() for c in clips):
                continue
            if animated is not None and (len(clips) > 0) != animated:
                continue
            rows.append((a, stats))
        rows.sort(key=lambda r: locale_key(r[0].path))  # localeCompare's order
        disk = self.disk.statuses([a for a, _ in rows])
        return [
            {
                **a.as_json(),
                "name": posixpath.basename(a.path),
                "format": _ext(a.path),
                "disk": disk[a.id],
                "stats": stats,
            }
            for a, stats in rows
        ]
