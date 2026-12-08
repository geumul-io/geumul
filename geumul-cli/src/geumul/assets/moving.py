# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""Moving files and folders in a project, as `geumul mv` and the Library do:
the files move on disk, each asset among them is recorded as moved (so its id
and versions stay its own), and every scene that names a moved file is changed
to name it where it is now, as a change in that scene's log.

A move is refused, and nothing moves, when it would break something: a scene
that doesn't read (so what it names can't be told), two scenes left with one
name, or a robot moved away from its meshes (or its meshes from it). The work
is done in order (files, then scene logs, then scenes, then the assets' log)
and taken back if a step fails.

Each move has an id (m_…). It's on every row it writes to the assets' log and
every change it makes to a scene's log, and the move itself is one line of
``.geumul/moves.jsonl``: what moved where, the folders it made, and the
scenes' changes. ``undo`` runs a move backwards, the same way, refused if
anything it moved, or a path it changed in a scene, has changed since."""

from __future__ import annotations

import importlib
import json
import os
import posixpath
import secrets
from dataclasses import dataclass, field
from pathlib import Path
from typing import TYPE_CHECKING, Any

from geumul.assets.ref import parse_ref
from geumul.assets.store import AssetError
from geumul.home import iso_now

if TYPE_CHECKING:
    from geumul.assets.store import AssetStore
    from geumul.scene.edit import Edit
    from geumul.scene.files import SceneRef


@dataclass
class _Scene:
    ref: SceneRef
    #: Where it is after the move, from the top.
    to: str
    name: str
    raw: Any
    edits: list[Edit] = field(default_factory=list)
    undo: list[Edit] = field(default_factory=list)


def move(store: AssetStore, sources: list[str], to: str, by: str) -> dict[str, Any]:
    """Moves each source (a file, a folder or an asset: an absolute path, or an asset's id or
    link) to ``to``. Several sources, or ``to`` ending in / or naming a folder, put each one in
    that folder under its own name; else the one source becomes ``to``. Runs under the assets lock."""
    from geumul.scene.files import find_scenes

    root = store.root
    if not sources:
        raise AssetError("nothing to move")
    to_abs = Path(os.path.abspath(root / to))  # the app sends paths from the top; the CLI, absolute
    into = len(sources) > 1 or to.endswith(("/", os.sep)) or to_abs.is_dir()
    moves: list[tuple[str, str]] = []  # what's renamed on disk, from the top: (from, to)
    for given in sources:
        src = _source(store, given)
        dest = store.rel(to_abs / posixpath.basename(src)) if into else store.rel(to_abs)
        if posixpath.dirname(dest):
            _folder_path(store, posixpath.dirname(dest))  # not through a link out
        moves.append((src, dest))
    moves += _usd_folders(store, moves, find_scenes(root))
    return _run(store, moves, by, one=len(sources) == 1)


def _run(
    store: AssetStore,
    moves: list[tuple[str, str]],
    by: str,
    *,
    one: bool = False,
    undoes: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Does the moves (from → to, from the top), as one move with its own id, and records it."""
    from geumul.scene.files import find_scenes

    root = store.root
    mid = f"m_{secrets.token_hex(5)}"
    scenes_before = find_scenes(root)
    _refuse_bad_moves(store, moves)

    files = _files(store, moves)  # every file that moves: from → to
    scenes = _scenes(store, scenes_before, files)
    _refuse_split_usd(store, files, scenes_before)
    robots = _robots(store, files)

    done: list[tuple[str, str]] = []
    logs: list[tuple[Path, Path]] = []
    layers: list[tuple[str, str]] = []  # USD layers whose paths were changed: (was, is)
    written: list[_Scene] = []
    made: list[str] = []  # folders the move makes, from the top, outermost first
    try:
        for src, dest in moves:
            if not os.path.lexists(store.abs(src)):
                continue  # an asset whose file is gone: only recorded as moved
            d = store.abs(dest)
            missing = []
            for up in [*Path(dest).parents][:-1]:
                if os.path.lexists(store.abs(up.as_posix())):
                    break
                missing.append(up.as_posix())
            d.parent.mkdir(parents=True, exist_ok=True)
            made += reversed(missing)
            os.rename(store.abs(src), d)
            done.append((src, dest))
        _check_robots(store, robots, files)
        _usd_scene_paths(store, scenes, files, layers)
        for s in scenes:
            if s.name != s.ref.name:
                logs += _move_log(store, s.ref.name, s.name)
        for s in scenes:
            if s.edits:
                _write(store, s, s.edits, by, mid)
                written.append(s)
    except BaseException:
        _take_back(store, done, logs, layers, written, files, by, mid)
        for f in reversed(made):
            _rmdir_if_empty(store, f)
        raise

    moved = []
    rows = []
    at = iso_now()
    for was, now in files.items():
        a = store.log.at_path(was)
        if a and not a.removed:
            op = "rename" if posixpath.dirname(was) == posixpath.dirname(now) else "move"
            rows.append(
                {"id": a.id, "op": op, "at": at, "by": by, "path": now, "was": was, "move": mid}
            )
            moved.append({"id": a.id, "from": was, "path": now, "op": op})
        store.disk.forget(was)
    if rows:
        store.log.append(rows)
    if undoes:
        for f in reversed(undoes.get("made", [])):
            _rmdir_if_empty(store, f)  # a folder the move made, and nothing else is in now
    record: dict[str, Any] = {
        "id": mid,
        "at": at,
        "by": by,
        "moved": [{"from": s, "path": d} for s, d in moves],
        "files": len(files),
        "made": made,
        "scenes": [
            {"file": s.to, "edits": [{"path": e.path, "to": e.value} for e in s.edits]}
            for s in scenes
            if s.edits
        ],
        **({"undoes": undoes["id"]} if undoes else {}),
    }
    _record(store, record)
    changed = [{"scene": s.name, "file": s.to, "changes": len(s.edits)} for s in scenes if s.edits]
    said = {"move": mid, **({"undoes": undoes["id"]} if undoes else {})}
    if one and len(moved) == 1 and moved[0]["from"] == moves[0][0]:
        # one asset, said as `geumul mv` always has
        return {**moved[0], **({"scenes": changed} if changed else {}), **said}
    return {
        "moved": [{"from": s, "path": d} for s, d in moves],
        "assets": moved,
        "scenes": changed,
        **said,
    }


# ── the record of moves, and undo ────────────────────────────────────────────


def _journal_file(store: AssetStore) -> Path:
    return store.root / ".geumul" / "moves.jsonl"


def moves(store: AssetStore) -> list[dict[str, Any]]:
    """Every move recorded, oldest first. A line that doesn't read is skipped."""
    try:
        lines = _journal_file(store).read_text("utf-8").splitlines()
    except OSError:
        return []
    out = []
    for line in lines:
        try:
            e = json.loads(line)
        except ValueError:
            continue
        if (
            isinstance(e, dict)
            and isinstance(e.get("id"), str)
            and isinstance(e.get("moved"), list)
        ):
            out.append(e)
    return out


def _record(store: AssetStore, entry: dict[str, Any]) -> None:
    f = _journal_file(store)
    f.parent.mkdir(parents=True, exist_ok=True)
    with f.open("a", encoding="utf-8") as out:
        out.write(
            json.dumps(entry, sort_keys=True, separators=(",", ":"), ensure_ascii=False) + "\n"
        )


def _rmdir_if_empty(store: AssetStore, rel: str) -> None:
    try:
        store.abs(rel).rmdir()
    except OSError:
        pass  # something else is in it now, or it's gone: as it is


def undo(store: AssetStore, by: str, mid: str | None = None) -> dict[str, Any]:
    """Runs a move backwards: ``mid``, or else the last move ``by`` made that isn't undone (an undo
    isn't one). Refused, with nothing moved, if anything it moved has moved since, a path it
    emptied is taken, or a path it changed in a scene has changed since."""
    entries = moves(store)
    undone = {e["undoes"] for e in entries if isinstance(e.get("undoes"), str)}
    if mid is None:
        mine = [
            e for e in entries if e.get("by") == by and "undoes" not in e and e["id"] not in undone
        ]
        if not mine:
            raise AssetError("there's no move of yours to undo")
        entry = mine[-1]
    else:
        found = [e for e in entries if e["id"] == mid]
        if not found:
            raise AssetError(f"no move {mid}")
        entry = found[-1]
        if mid in undone:
            raise AssetError(f"the move {mid} is already undone")
    pairs = [(m["from"], m["path"]) for m in entry["moved"] if isinstance(m, dict)]
    for was, now in pairs:
        if not os.path.lexists(store.abs(now)):
            a = store.log.at_path(now)
            if not a or a.removed:
                raise AssetError(f"{now} has moved or gone since; nothing was undone")
        if os.path.lexists(store.abs(was)):
            raise AssetError(f"{was} is taken now; nothing was undone")
    for s in entry.get("scenes", []):
        raw = _scene_raw(store, s["file"])
        for e in s.get("edits", []):
            if raw is None or _at(raw, e["path"]) != e["to"]:
                where = ".".join(str(p) for p in e["path"])
                raise AssetError(f"{s['file']} changed {where} since the move; nothing was undone")
    return _run(store, [(now, was) for was, now in reversed(pairs)], by, undoes=entry)


def _scene_raw(store: AssetStore, rel: str) -> Any:
    from geumul.scene.files import is_usd
    from geumul.scene.validate import read_scene

    full = store.abs(rel)
    if not full.is_file():
        return None
    if is_usd(rel):
        from geumul.scene import usd

        return usd.read(full)
    return read_scene(full.read_bytes().decode("utf-8", "replace")).raw


_GONE = object()


def _at(raw: Any, path: list[Any]) -> Any:
    for p in path:
        if (
            isinstance(raw, dict)
            and isinstance(p, str)
            and p in raw
            or isinstance(raw, list)
            and isinstance(p, int)
            and 0 <= p < len(raw)
        ):
            raw = raw[p]
        else:
            return _GONE
    return raw


# ── folders, for the Library ─────────────────────────────────────────────────


def folders(store: AssetStore) -> list[dict[str, Any]]:
    """Every folder in the project, from the top, skipping hidden ones and dependencies (as scenes
    are found), and whether it's empty."""
    from geumul.scene.files import MAX_DEPTH, SKIP_DIRS

    out: list[dict[str, Any]] = []

    def walk(d: Path, depth: int) -> None:
        try:
            entries = sorted(os.scandir(d), key=lambda e: e.name)
        except OSError:
            return
        for e in entries:
            if e.name.startswith(".") or e.name in SKIP_DIRS or not e.is_dir(follow_symlinks=False):
                continue
            full = Path(e.path)
            out.append({"path": store.rel(full), "empty": not any(os.scandir(full))})
            if depth < MAX_DEPTH:
                walk(full, depth + 1)

    walk(store.root, 0)
    return out


def _folder_path(store: AssetStore, path: str) -> tuple[str, Path]:
    """A folder the app names, from the top, and where it really is: inside the
    project, not Geumul's or git's own, and not reached through a link out."""
    rel = store.rel(store.root / path)  # refuses .., an absolute path, .geumul/ and .git/
    full = store.abs(rel)
    # the deepest part that exists, links followed: a new folder is made there
    there = full
    while not os.path.lexists(there):
        there = there.parent
    top = store.root.resolve()
    real = there.resolve()
    if real != top and top not in real.parents:
        raise AssetError(f"{rel} is outside the project ({store.root})")
    if real != top and real.relative_to(top).parts[0] in (".geumul", ".git"):
        raise AssetError(f"{rel} is Geumul's or git's own")
    return rel, full


def make_folder(store: AssetStore, path: str) -> dict[str, Any]:
    """A new, empty folder, from the top."""
    rel, full = _folder_path(store, path)
    if os.path.lexists(full):
        raise AssetError(f"{rel} already exists")
    if any(p.startswith(".") for p in rel.split("/")):
        raise AssetError(f"{rel}: a hidden folder doesn't show in the Library")
    full.mkdir(parents=True)
    return {"path": rel}


def remove_folder(store: AssetStore, path: str) -> dict[str, Any]:
    """Deletes a folder, only an empty one: Geumul never deletes files by deleting a folder."""
    rel, full = _folder_path(store, path)
    if full.is_symlink() or not full.is_dir():
        raise AssetError(f"{rel} isn't a folder")
    if any(os.scandir(full)):
        raise AssetError(f"{rel} isn't empty")
    full.rmdir()
    return {"path": rel}


# ── what moves ───────────────────────────────────────────────────────────────


def _source(store: AssetStore, given: str) -> str:
    """A source, from the top: a file or folder on disk, else an asset (whose file may be gone)."""
    if parse_ref(given):
        return store.resolve(given).path
    if not os.path.isabs(given):  # from the top, as the app sends it
        if not os.path.lexists(store.root / given):
            return store.resolve(given).path
        given = os.path.abspath(store.root / given)
    rel = store.rel(given)
    if os.path.lexists(given):
        return rel
    a = store.log.at_path(rel)
    if a:
        return a.path
    raise AssetError(f"{rel}: no such file, folder or asset")


def _usd_folders(
    store: AssetStore, moves: list[tuple[str, str]], scenes: list[SceneRef]
) -> list[tuple[str, str]]:
    """A USD scene's folder of layers (<name>/ beside <name>.scene.usda) moves with it, and so
    does the .scene.json it was converted from, which it hides."""
    from geumul.scene import usd
    from geumul.scene.files import SCENE_SUFFIX, is_usd

    out = []
    for src, dest in moves:
        if not is_usd(src) or not any(s.rel == src for s in scenes):
            continue
        name, to = src[: -len(usd.SUFFIX)], dest[: -len(usd.SUFFIX)]
        for a, b in ((name, to), (name + SCENE_SUFFIX, to + SCENE_SUFFIX)):
            if os.path.lexists(store.abs(a)) and not any(_under(a, m) for m, _ in moves):
                out.append((a, b))
    return out


def _under(path: str, folder: str) -> bool:
    return path == folder or path.startswith(folder + "/")


def _refuse_bad_moves(store: AssetStore, moves: list[tuple[str, str]]) -> None:
    taken: set[str] = set()
    for src, dest in moves:
        if src == dest:
            raise AssetError(f"{src} is already there")
        if _under(dest, src):
            raise AssetError(f"{src} can't move into itself")
        if os.path.lexists(store.abs(dest)) or dest in taken:
            raise AssetError(f"{dest} already exists")
        taken.add(dest)
        held = store.log.at_path(dest)
        if held and not held.removed:
            raise AssetError(f"{dest} is already an asset")
        if store.abs(src).is_dir():
            for a in store.log.in_use():
                if _under(a.path, dest):
                    raise AssetError(f"{a.path} is already an asset")
    for src, _ in moves:
        for other, _ in moves:
            if other != src and _under(src, other):
                raise AssetError(f"{src} is in {other}, which moves too")


def _files(store: AssetStore, moves: list[tuple[str, str]]) -> dict[str, str]:
    """Every file that moves, and every asset (on disk or not), from the top: from → to."""
    out: dict[str, str] = {}
    for src, dest in moves:
        full = store.abs(src)
        if full.is_dir():
            for d, dirs, names in os.walk(full):
                dirs.sort()  # the same order on every machine
                for n in sorted(names):
                    rel = store.rel(Path(d) / n)
                    out[rel] = dest + rel[len(src) :]
            for a in store.log.in_use():
                if _under(a.path, src):
                    out.setdefault(a.path, dest + a.path[len(src) :])
        else:
            out[src] = dest
    return out


# ── scenes ───────────────────────────────────────────────────────────────────


def _named_files(raw: Any) -> list[tuple[list[str | int], str]]:
    """Each file a scene names, and where it says it: sources, textures and the HDRI, in the scene
    and in each variant."""
    from geumul.scene.validate import BUILT_IN_HDRIS

    def d(v: Any) -> dict[str, Any]:
        return v if isinstance(v, dict) else {}

    def part(at: list[str | int], p: dict[str, Any]) -> list[tuple[list[str | int], str]]:
        out = []
        for name, o in d(p.get("objects")).items():
            if isinstance(d(o).get("source"), str):
                out.append(([*at, "objects", name, "source"], o["source"]))
        for name, m in d(p.get("materials")).items():
            if isinstance(d(m).get("baseColorTexture"), str):
                out.append(([*at, "materials", name, "baseColorTexture"], m["baseColorTexture"]))
        hdri = d(p.get("environment")).get("hdri")
        if isinstance(hdri, str) and hdri not in BUILT_IN_HDRIS:
            out.append(([*at, "environment", "hdri"], hdri))
        return out

    r = d(raw)
    found = part([], r)
    for name, v in d(r.get("variants")).items():
        found += part(["variants", name], d(v))
    return found


def written_as(given: str, target: str, scene: str) -> str:
    """How a scene at ``scene`` names ``target`` (both from the top), in the form it used:
    from the scene's folder (./ or ../) if it did, else from the top."""
    if not given.startswith(("./", "../")):
        return target
    rel = posixpath.relpath(target, posixpath.dirname(scene) or ".")
    return rel if rel.startswith("../") else f"./{rel}"


def _scenes(store: AssetStore, before: list[SceneRef], files: dict[str, str]) -> list[_Scene]:
    """The scenes the move changes: those it moves, and those naming a file it moves, with their
    edits. Refuses a scene that doesn't read, and a move that changes another scene's name."""
    from geumul.scene.edit import Edit
    from geumul.scene.files import is_usd, resolve_ref, scene_names
    from geumul.scene.validate import read_scene

    root = store.root
    after_names = scene_names(root, [files.get(s.rel, s.rel) for s in before])
    out = []
    for s in before:
        to = files.get(s.rel, s.rel)
        name = after_names.get(to, s.name)
        if name != s.name and to == s.rel:
            raise AssetError(
                f"the move would rename the scene {s.name} to {name}, as another scene would have "
                "its file name; give one of them another name"
            )
        if is_usd(s.file):
            from geumul.scene import usd

            raw = usd.read(s.file)
        else:
            raw = read_scene(s.file.read_bytes().decode("utf-8", "replace")).raw
        if raw is None:
            raise AssetError(
                f"{s.rel} doesn't read, so Geumul can't tell whether it names a file that moves; "
                "fix it first (`geumul inspect " + s.name + "`)"
            )
        scene = _Scene(s, to, name, raw)
        for path, given in _named_files(raw):
            full = resolve_ref(root, s.file, given)
            if full is None:
                continue
            target = os.path.relpath(full, root).replace(os.sep, "/")
            # a file that moves, or one named from a scene that moves (./, ../)
            if target not in files and not (to != s.rel and given.startswith(("./", "../"))):
                continue
            now = written_as(given, files.get(target, target), to)
            if now != given:
                scene.edits.append(Edit(path, now))
                scene.undo.append(Edit(path, given))
        if scene.edits or to != s.rel:
            out.append(scene)
    return out


def _usd_scene_paths(
    store: AssetStore, scenes: list[_Scene], files: dict[str, str], saved: list[tuple[str, str]]
) -> None:
    """A USD scene that moves: each asset path in its two layers (the scene file's reference to
    its base, and the paths in the base) is made relative to where the layer is now. Each layer
    saved is added to ``saved``, as (where it was, where it is), so that taking the move back
    takes back exactly those."""
    from geumul.scene import usd
    from geumul.scene.files import is_usd

    base = lambda top: top[: -len(usd.SUFFIX)] + "/base.usda"  # noqa: E731
    for s in scenes:
        if not is_usd(s.to) or s.to == s.ref.rel:
            continue
        for was, now in ((s.ref.rel, s.to), (base(s.ref.rel), base(s.to))):
            if _remap_layer(store, was, now, files):
                saved.append((was, now))


def _remap_layer(store: AssetStore, old: str, new: str, mapping: dict[str, str]) -> bool:
    """The layer now at ``new`` (from the top), which was at ``old``: each asset path in it, by
    UsdUtils.ModifyAssetPaths, made relative to ``new`` for the file it named from ``old`` (moved
    as ``mapping`` says, or where it was). Says whether it saved the layer."""
    from geumul.scene import usd

    _, Sdf, _, _, _, _ = usd._pxr()
    UsdUtils: Any = importlib.import_module("pxr.UsdUtils")
    layer = Sdf.Layer.FindOrOpen(str(store.abs(new)))
    if layer is None:
        return False
    layer.Reload(True)  # one cached from before the move would have its old paths

    def moved(path: str) -> str:
        if not path or "://" in path or os.path.isabs(path):
            return path
        target = posixpath.normpath(posixpath.join(posixpath.dirname(old), path))
        to = mapping.get(target)
        if to is None:
            if not store.abs(target).exists():
                return path  # not a file in the project: as it was
            to = target
        rel = posixpath.relpath(to, posixpath.dirname(new))
        return rel if rel.startswith("../") else f"./{rel}"

    UsdUtils.ModifyAssetPaths(layer, moved)
    layer.Save()
    return True


#: Another tool's USD model: it may name files beside it, which Geumul never rewrites.
USD_MODEL = (".usd", ".usda", ".usdc")


def _refuse_split_usd(store: AssetStore, files: dict[str, str], scenes: list[SceneRef]) -> None:
    """Refuses a move that would part a USD model from a file it uses (a texture, a sublayer, a
    part) where it names it relative to itself. A .usdz holds its own files; a scene's own layers
    are Geumul's, and change with the scene."""
    from geumul.scene import usd
    from geumul.scene.files import is_usd, project_files

    try:
        UsdUtils: Any = importlib.import_module("pxr.UsdUtils")
    except ImportError:
        return
    own = tuple(s.rel[: -len(usd.SUFFIX)] + "/" for s in scenes if is_usd(s.rel))
    for full, rel in project_files(store.root):
        if not rel.lower().endswith(USD_MODEL) or rel.endswith(usd.SUFFIX) or rel.startswith(own):
            continue
        layers, assets, _ = UsdUtils.ComputeAllDependencies(str(full))
        uses = set()
        for p in [*(layer.realPath for layer in layers), *map(str, assets)]:
            if p and os.path.abspath(p) != str(full):
                try:
                    uses.add(store.rel(p))
                except AssetError:
                    pass  # outside the project: a move here doesn't change it
        if rel not in files and not uses & files.keys():
            continue
        now = files.get(rel, rel)
        for u in sorted(uses):
            if posixpath.relpath(u, posixpath.dirname(rel)) != posixpath.relpath(
                files.get(u, u), posixpath.dirname(now)
            ):
                raise AssetError(
                    f"{rel} uses {u}, and the move would part them; move them together"
                )


def _move_log(store: AssetStore, was: str, now: str) -> list[tuple[Path, Path]]:
    """A renamed scene's change log, and its values as last saved (scene/files.saved_file),
    renamed with it: (from, to) for each, for taking the move back."""
    from geumul.scene.files import SceneRef, log_file, saved_file

    old_ref, new_ref = SceneRef(was, Path(), ""), SceneRef(now, Path(), "")
    old = log_file(store.root, old_ref)
    new = log_file(store.root, new_ref)
    if not old.exists():
        return []
    if new.exists():
        raise AssetError(
            f"the scene {was} would be named {now}, and a change log for a scene called {now} "
            f"is already in .geumul/studio; give it another name"
        )
    os.rename(old, new)
    moved = [(old, new)]
    kept_old, kept_new = saved_file(store.root, old_ref), saved_file(store.root, new_ref)
    if kept_old.exists():
        os.replace(kept_old, kept_new)
        moved.append((kept_old, kept_new))
    return moved


def _write(store: AssetStore, s: _Scene, edits: list[Edit], by: str, mid: str) -> None:
    from geumul.scene.files import SceneRef, write_scene

    # a move's path fix-ups leave a JSON scene JSON: its undo puts the file back as it was
    write_scene(
        store.root, SceneRef(s.name, store.abs(s.to), s.to), edits, by, move=mid, convert=False
    )


# ── robots ───────────────────────────────────────────────────────────────────


def _robots(store: AssetStore, files: dict[str, str]) -> dict[str, set[str]]:
    """Each robot the move touches (it moves, or a mesh it names does), and the meshes it finds
    now, as it writes them."""
    from geumul.scene.files import project_files
    from geumul.scene.robot import RobotError, is_robot, robot_file

    out: dict[str, set[str]] = {}
    for full, rel in project_files(store.root):
        if not is_robot(rel):
            continue
        try:
            rf = robot_file(store.root, full)
        except (RobotError, OSError):
            continue
        meshes = {
            m: os.path.relpath(p, store.root).replace(os.sep, "/") for m, p in rf.meshes.items()
        }
        if rel in files or any(p in files for p in meshes.values()):
            out[rel] = set(meshes)
    return out


def _check_robots(store: AssetStore, robots: dict[str, set[str]], files: dict[str, str]) -> None:
    from geumul.scene.robot import RobotError, robot_file

    for rel, had in robots.items():
        now = files.get(rel, rel)
        try:
            found = set(robot_file(store.root, store.abs(now)).meshes)
        except (RobotError, OSError):
            found = set()
        lost = sorted(had - found)
        if lost:
            raise AssetError(
                f"the move would leave {rel} without {', '.join(lost)}; "
                "move the robot and its meshes together"
            )


# ── taking it back ───────────────────────────────────────────────────────────


def _take_back(
    store: AssetStore,
    done: list[tuple[str, str]],
    logs: list[tuple[Path, Path]],
    layers: list[tuple[str, str]],
    written: list[_Scene],
    files: dict[str, str],
    by: str,
    mid: str,
) -> None:
    from geumul.scene.files import SceneRef, write_scene

    for src, dest in reversed(done):
        os.rename(store.abs(dest), store.abs(src))
    back = {now: was for was, now in files.items()}
    for was, now in reversed(layers):
        _remap_layer(store, now, was, back)
    for old, new in reversed(logs):
        os.rename(new, old)
    for s in written:
        write_scene(
            store.root,
            SceneRef(s.ref.name, s.ref.file, s.ref.rel),
            s.undo,
            by,
            move=mid,
            convert=False,
        )
