# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""Live scenes, the server side of the studio, as src/server/scene-hub.ts runs
them. For each scene a page has open, the hub watches the scene file and every
file it names, and pushes the scene again when any of them changes. A file that
doesn't parse keeps the last good scene on the page, with the error beside it.

Node's hub uses fs.watch on the folders; this one polls the files' stats (a
stat each every POLL_S), which sees an editor's write-and-rename the same way
and needs nothing platform-specific.
"""

from __future__ import annotations

import asyncio
import contextlib
import os
from collections.abc import Callable
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from geumul.home import find_project
from geumul.scene.changes import diff_scenes
from geumul.scene.edit import Edit
from geumul.scene.files import (
    LoadedScene,
    SceneRef,
    load_scene,
    log_outside,
    problem_line,
    pushed_file,
    read_log,
    resolve_scene,
    write_scene,
)
from geumul.server.base import encode_uri_component

Listener = Callable[[dict[str, Any]], None]

LOG_TAIL = 50
POLL_S = 0.1


class SceneNotFound(Exception):
    pass


def file_url(slug: str, rel: str) -> str:
    """Where the page fetches a project file: a GLB, a texture, an HDRI."""
    return f"/api/projects/{encode_uri_component(slug)}/files/" + "/".join(
        encode_uri_component(s) for s in rel.split(os.sep)
    )


def _stat_key(file: Path) -> tuple[int, int, int] | None:
    try:
        st = file.stat()
    except OSError:
        return None
    return st.st_mtime_ns, st.st_size, st.st_ino


@dataclass(eq=False)
class Live:
    key: str
    slug: str
    root: Path
    ref: SceneRef
    listeners: list[Listener] = field(default_factory=list)
    #: The files that matter, with the stat each had when last read.
    watched: dict[Path, tuple[int, int, int] | None] = field(default_factory=dict)
    last: tuple[Any, dict[str, Any], LoadedScene] | None = None
    push: dict[str, Any] | None = None
    version: int = 0
    task: asyncio.Task[None] | None = None


class SceneHub:
    def __init__(self, poll_s: float = POLL_S) -> None:
        self.live: dict[str, Live] = {}
        self.poll_s = poll_s

    def _project(self, slug: str) -> Path:
        p = find_project(slug)
        if not p:
            raise SceneNotFound(f'no project "{slug}"')
        return Path(p["path"])

    def _open(self, slug: str, name: str) -> Live:
        key = f"{slug}/{name}"
        if key in self.live:
            return self.live[key]
        root = self._project(slug)
        ref = resolve_scene(root, name, root)
        if not ref:
            raise SceneNotFound(f'no scene "{name}" in {slug}')
        entry = Live(key, slug, root, ref)
        self.live[key] = entry
        self._reload(entry, log=False)
        return entry

    def snapshot(self, slug: str, name: str) -> dict[str, Any]:
        """The scene as a page would get it now. Raises SceneNotFound."""
        entry = self._open(slug, name)
        push = entry.push
        if not entry.listeners:
            self.close(entry)  # nobody is watching: don't keep watches open
        assert push is not None
        return push

    # ── versions (scene/versions.py) ─────────────────────────────────────────

    def _done_with(self, entry: Live) -> None:
        if not entry.listeners:
            self.close(entry)  # nobody is watching: don't keep watches open

    def versions(self, slug: str, name: str) -> dict[str, Any]:
        """The scene's versions, oldest first. Raises SceneNotFound."""
        from geumul.scene.files import read_lines
        from geumul.scene.versions import versions

        entry = self._open(slug, name)
        try:
            return {"path": entry.ref.rel, "versions": versions(read_lines(entry.root, entry.ref))}
        finally:
            self._done_with(entry)

    def at(self, slug: str, name: str, v: int) -> dict[str, Any]:
        """The scene as it was after version ``v``, in a push's shape (``data``, ``raw``,
        ``files``, ``warnings``, ``errors``) with ``v`` and ``latest``, for a page to show
        and not edit. Raises SceneNotFound, or ValueError saying why it can't be rebuilt."""
        from geumul.linked import scene_at
        from geumul.scene.files import file_entry, read_lines, resolve_ref, scene_files
        from geumul.scene.robot import robots_in
        from geumul.scene.validate import check_scene
        from geumul.scene.versions import is_change, through, versions

        entry = self._open(slug, name)
        try:
            lines = read_lines(entry.root, entry.ref)
            rows = versions(lines)
            latest = rows[-1]["v"] if rows else 0
            seen = through(lines, v)
            if seen is None:
                raise ValueError(
                    f"{name} has no v{v}; it has {latest} {'version' if latest == 1 else 'versions'}"
                )
            now = load_scene(entry.root, entry.ref).raw
            raw = scene_at(now, [e for e in lines if is_change(e)], seen)
            if raw is None:
                raise ValueError(
                    f"{name}'s file was changed outside Geumul since v{v}, so the log can't rebuild v{v}"
                )
            file = entry.ref.file
            exists = lambda f: (r := resolve_ref(entry.root, file, f)) is not None and r.exists()  # noqa: E731
            read = check_scene(raw, exists, robots_in(entry.root, file))
            files = []
            for ref in scene_files(raw):
                found = resolve_ref(entry.root, file, ref)
                if found is not None and found.exists():
                    files.append(file_entry(entry.root, ref, found))
            return {
                "type": "scene",
                "project": slug,
                "scene": entry.ref.name,
                "file": entry.ref.rel,
                "v": v,
                "latest": latest,
                "data": read.scene,
                "raw": raw,
                "warnings": [p for p in read.problems if p["level"] == "warn"],
                "errors": [
                    problem_line(entry.ref, p) for p in read.problems if p["level"] == "error"
                ],
                "files": {f["ref"]: pushed_file(slug, entry.root, f) for f in files},
            }
        finally:
            self._done_with(entry)

    def restore(
        self,
        slug: str,
        name: str,
        v: int,
        who: str | None,
        thread: dict[str, str] | None = None,
        note: str | None = None,
    ) -> dict[str, Any]:
        """Puts the scene back as it was after version ``v``, as one new version (marked as
        restoring it), written and pushed as ``write`` does. Raises SceneNotFound, or ValueError
        saying why it can't."""
        from geumul.scene.files import read_log
        from geumul.scene.versions import restore_edits, said_of

        entry = self._open(slug, name)
        try:
            raw = load_scene(entry.root, entry.ref).raw
            edits = restore_edits(raw, read_log(entry.root, entry.ref), v)
        except BaseException:
            self._done_with(entry)
            raise
        if not edits:
            self._done_with(entry)
            return {"file": entry.ref.rel, "changes": [], "warnings": [], "restored": f"v{v}"}
        said = {"restored": f"v{v}", **said_of({"note": note})}
        return {**self.write(slug, name, edits, who, thread, said), "restored": f"v{v}"}

    def undo(
        self, slug: str, name: str, v: int, who: str | None, thread: dict[str, str] | None = None
    ) -> dict[str, Any]:
        """Takes back version ``v``'s own changes, as one new version (marked as undoing it),
        written and pushed as ``write`` does. Raises SceneNotFound, LookupError for a version
        it hasn't, or versions.Refused saying what changed since (scene/versions.undo_edits)."""
        from geumul.scene.files import read_lines
        from geumul.scene.versions import undo_edits

        entry = self._open(slug, name)
        try:
            raw = load_scene(entry.root, entry.ref).raw
            edits = undo_edits(raw, read_lines(entry.root, entry.ref), v)
        except BaseException:
            self._done_with(entry)
            raise
        return {**self.write(slug, name, edits, who, thread, {"undoes": f"v{v}"}), "undid": f"v{v}"}

    def subscribe(self, slug: str, name: str, listener: Listener) -> Callable[[], None]:
        entry = self._open(slug, name)
        entry.listeners.append(listener)
        assert entry.push is not None
        listener(entry.push)
        if entry.task is None:
            entry.task = asyncio.get_running_loop().create_task(self._watch(entry))

        def off() -> None:
            if listener in entry.listeners:
                entry.listeners.remove(listener)
            if not entry.listeners:
                self.close(entry)

        return off

    def write(
        self,
        slug: str,
        name: str,
        edits: list[Edit],
        who: str | None,
        thread: dict[str, str] | None = None,
        said: dict[str, str] | None = None,
    ) -> dict[str, Any]:
        """Writes edits through the scene writer, as ``who``, or (None) the person at this
        machine, by the project's ``user.name``, as asset writes are (in ``thread``, when
        given; ``said``: the version's note, or what it restored), and pushes the result at once."""
        from geumul.server.assets import person

        entry = self._open(slug, name)
        try:
            by = who or person(entry.root)
            result = write_scene(entry.root, entry.ref, edits, by, thread=thread, said=said)
            if result.ref is not None:
                entry.ref = result.ref  # a JSON scene's first change made it USD
            self._reload(entry, log=False)
            assert entry.push is not None
            self._emit(entry, entry.push)
            if result.changes:
                entries = read_log(entry.root, entry.ref)[-len(result.changes) :]
                self._emit(
                    entry, {"type": "log", "project": slug, "scene": name, "entries": entries}
                )
            return {
                "text": result.text,
                "raw": result.raw,
                "changes": result.changes,
                "warnings": result.warnings,
                "file": entry.ref.rel,
                **({"note": result.note} if result.note else {}),
            }
        finally:
            if not entry.listeners:
                self.close(entry)

    def close(self, entry: Live | None = None) -> None:
        for e in [entry] if entry else list(self.live.values()):
            if e.task is not None:
                e.task.cancel()
                e.task = None
            if self.live.get(e.key) is e:
                del self.live[e.key]

    def send(self, slug: str, name: str, message: dict[str, Any]) -> None:
        """Sends to the pages watching a scene, if any (a feed's pose); opens nothing."""
        entry = self.live.get(f"{slug}/{name}")
        if entry:
            self._emit(entry, message)

    def _emit(self, entry: Live, message: dict[str, Any]) -> None:
        for listener in list(entry.listeners):
            with contextlib.suppress(Exception):  # one broken page doesn't stop the others
                listener(message)

    async def _watch(self, entry: Live) -> None:
        while self.live.get(entry.key) is entry:
            await asyncio.sleep(self.poll_s)
            if any(_stat_key(f) != k for f, k in entry.watched.items()):
                before = "\n".join(entry.push["errors"]) if entry.push else None
                self._reload(entry, log=True)
                assert entry.push is not None
                # The echo of a write already pushed, or a save that changed nothing.
                if not entry.push["changed"] and "\n".join(entry.push["errors"]) == before:
                    continue
                self._emit(entry, entry.push)

    def _reload(self, entry: Live, *, log: bool) -> None:
        """Reads the scene again and builds the push. With ``log``, a change no one logged is logged as the agent's."""
        loaded: LoadedScene | None = None
        read_error = None
        try:
            loaded = load_scene(entry.root, entry.ref)
        except FileNotFoundError:
            read_error = f"{entry.ref.rel}: the file is gone"
        except OSError as e:
            read_error = f"{entry.ref.rel}: {e}"
        if read_error or loaded is None:
            errors = [read_error or ""]
        else:
            errors = [problem_line(entry.ref, p) for p in loaded.problems if p["level"] == "error"]
        changed: list[str] = []
        if loaded is not None and loaded.scene:
            diff = diff_scenes(entry.last[0], loaded.raw) if entry.last else []
            changed = [c["path"] for c in diff]
            if entry.last:
                before = {f["file"]: (f["mtime"], f.get("stamp")) for f in entry.last[2].files}
                changed += [
                    f"file:{f['ref']}"
                    for f in loaded.files
                    if before.get(f["file"]) != (f["mtime"], f.get("stamp"))
                ]
            if log and diff:
                # an edit outside geumul: a version of its own (scene/files.log_outside)
                assert entry.last is not None
                entries = log_outside(entry.root, entry.ref, before=entry.last[0])
                if entries:
                    self._emit(
                        entry,
                        {
                            "type": "log",
                            "project": entry.slug,
                            "scene": entry.ref.name,
                            "entries": entries,
                        },
                    )
            entry.last = (loaded.raw, loaded.scene, loaded)
        shown = entry.last
        entry.version += 1
        push: dict[str, Any] = {
            "type": "scene",
            "project": entry.slug,
            "scene": entry.ref.name,
            "file": entry.ref.rel,
            "version": entry.version,
        }
        if shown:
            push["data"] = shown[1]
            push["raw"] = shown[0]
        push |= {
            "warnings": [p for p in shown[2].problems if p["level"] == "warn"] if shown else [],
            "errors": errors,
            "files": {
                f["ref"]: pushed_file(entry.slug, entry.root, f)
                for f in (shown[2].files if shown else [])
            },
            "changed": changed,
            "log": read_log(entry.root, entry.ref)[-LOG_TAIL:],
        }
        entry.push = push
        from geumul.scene.files import is_usd
        from geumul.scene.usd import base_path

        files = [
            entry.ref.file,
            *([base_path(entry.ref.file)] if is_usd(entry.ref.file) else []),
            *(f["file"] for f in ((loaded or (shown[2] if shown else None)) or _NO_FILES).files),
            *(
                m
                for f in ((loaded or (shown[2] if shown else None)) or _NO_FILES).files
                for m in f.get("meshes", {}).values()
            ),
            # what a USD source references, and its textures
            *(
                u
                for f in ((loaded or (shown[2] if shown else None)) or _NO_FILES).files
                for u in f.get("uses", [])
            ),
        ]
        entry.watched = {Path(f): _stat_key(Path(f)) for f in files}


class _NoFiles:
    files: list[dict[str, Any]] = []


_NO_FILES: Any = _NoFiles()
