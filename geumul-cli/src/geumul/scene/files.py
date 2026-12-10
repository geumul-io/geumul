# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""Scene files on disk, as src/scene/files.ts keeps them: finding them in a
project, the files they name, writing edits back atomically under
.geumul/scenes.lock, and the change log beside them in
.geumul/studio/<scene>.log.jsonl (the same lines either CLI appends)."""

from __future__ import annotations

import contextlib
import json
import math
import os
import re
import secrets
from dataclasses import dataclass, field
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from geumul.js import js_round, locale_key, stringify
from geumul.lock import locked, scenes_lock
from geumul.scene import jsonc
from geumul.scene.changes import MISSING, diff_scenes, is_agent, who_name
from geumul.scene.edit import Edit, apply_scene_edits
from geumul.scene.validate import BUILT_IN_HDRIS

SCENE_SUFFIX = ".scene.json"
SKIP_DIRS = frozenset({"node_modules", "dist", "build", "target", "vendor"})
MAX_DEPTH = 6
#: How recent a person's change an agent's write warns about overwriting.
OVERWRITE_WINDOW_MS = 60_000


@dataclass(frozen=True)
class SceneRef:
    #: The name in URLs and on the command line: the file name without .scene.usda (or .scene.json).
    name: str
    #: Absolute.
    file: Path
    #: From the project root, with forward slashes.
    rel: str


def _rel(root: Path, file: Path | str) -> str:
    return os.path.relpath(file, root).replace(os.sep, "/")


def scene_suffixes() -> tuple[str, ...]:
    """The endings a scene file has: .scene.usda, and .scene.json (read through 0.1.4)."""
    from geumul.scene import usd

    return (SCENE_SUFFIX, usd.SUFFIX)


def scene_name_of(given: str) -> str:
    """A scene's name as given on the command line, without its file's ending (.scene.json or
    .scene.usda): what a remote machine is asked for, which reads either."""
    from geumul.scene import usd

    for suffix in (SCENE_SUFFIX, usd.SUFFIX):
        if given.endswith(suffix):
            return given[: -len(suffix)]
    return given


def is_scene_file(given: Path | str) -> bool:
    """Whether a path is a scene's own file. A .scene.usda is a scene's, though
    .usda is also a model's format: a command that takes either asks this first."""
    return str(given).endswith(scene_suffixes())


def is_usd(file: Path | str) -> bool:
    from geumul.scene import usd

    return str(file).endswith(usd.SUFFIX)


def _suffix(file: Path | str) -> str:
    return next((x for x in scene_suffixes() if str(file).endswith(x)), SCENE_SUFFIX)


def _base_name(file: Path | str) -> str:
    return os.path.basename(file)[: -len(_suffix(file))]


def project_files(root: Path) -> list[tuple[Path, str]]:
    """Every file in the project, as (absolute, from the top), skipping hidden folders and
    dependencies: the files a scene could be, and a robot."""
    found: list[tuple[Path, str]] = []

    def walk(d: Path, depth: int) -> None:
        try:
            entries = list(os.scandir(d))
        except OSError:
            return
        for e in sorted(entries, key=lambda e: locale_key(e.name)):
            if e.name.startswith("."):
                continue
            full = d / e.name
            if e.is_dir(follow_symlinks=False):
                if depth < MAX_DEPTH and e.name not in SKIP_DIRS:
                    walk(full, depth + 1)
            elif e.is_file(follow_symlinks=False):
                found.append((full, _rel(root, full)))

    walk(Path(root), 0)
    return found


def find_scenes(root: Path) -> list[SceneRef]:
    """Every *.scene.usda and *.scene.json in the project, skipping hidden folders and
    dependencies; a USD scene hides a JSON one of its name."""
    return _named([(f, r) for f, r in project_files(root) if f.name.endswith(scene_suffixes())])


def scene_names(root: Path, rels: list[str]) -> dict[str, str]:
    """The name each scene would have, were the project's scenes at these paths (from the top):
    a move that renames a scene, or another one, asks this first."""
    return {r.rel: r.name for r in _named([(Path(root) / r, r) for r in rels])}


def _named(found: list[tuple[Path, str]]) -> list[SceneRef]:
    # A scene converted to USD is read from its .scene.usda; the .scene.json beside it is left as it was.
    usd_files = {str(f)[: -len(_suffix(f))] for f, _ in found if is_usd(f)}
    found = [(f, r) for f, r in found if is_usd(f) or str(f)[: -len(SCENE_SUFFIX)] not in usd_files]
    # Two scenes with the same file name are told apart by their folder.
    counts: dict[str, int] = {}
    for f, _ in found:
        counts[_base_name(f)] = counts.get(_base_name(f), 0) + 1
    return [
        SceneRef(
            rel[: -len(_suffix(f))].replace("/", "~")
            if counts[_base_name(f)] > 1
            else _base_name(f),
            f,
            rel,
        )
        for f, rel in found
    ]


_SHOT_NAME = re.compile(r"[A-Za-z0-9][A-Za-z0-9_-]*")


def shots_listed(file: Path) -> list[dict[str, Any]]:
    """A scene's shots as the project list names them: each one's name and length
    (seconds), as the file has them. Empty when it has none or can't be read; the
    studio says what's wrong with one."""
    if is_usd(file):
        from geumul.scene import usd

        try:
            raw = usd.read(file)
        except Exception:  # noqa: BLE001 - a file USD can't open lists no shots; the studio says why
            return []
        return _listed(raw.get("shots"))
    try:
        data = file.read_bytes()
    except OSError:
        return []
    # most scenes have no shots: those aren't parsed
    if b'"shots"' not in data:
        return []
    raw = jsonc.parse(data.decode("utf-8", "replace"), allow_trailing_comma=True)
    return _listed(raw.get("shots") if isinstance(raw, dict) else None)


def _listed(shots: Any) -> list[dict[str, Any]]:
    if not isinstance(shots, dict):
        return []
    return [
        {"name": name, "duration": s["duration"]}
        for name, s in shots.items()
        if _SHOT_NAME.fullmatch(name)
        and isinstance(s, dict)
        and isinstance(s.get("duration"), (int, float))
        and not isinstance(s["duration"], bool)
    ]


def resolve_scene(root: Path, name_or_path: str, cwd: Path | None = None) -> SceneRef | None:
    """A scene by its name, or by a path to its file."""
    if name_or_path.endswith(scene_suffixes()):
        file = Path(os.path.abspath(os.path.join(cwd or os.getcwd(), name_or_path)))
        for s in find_scenes(root):
            if s.file == file:
                return s
        if file.exists():
            return SceneRef(_base_name(file), file, _rel(root, file))
        return None
    return next((s for s in find_scenes(root) if s.name == name_or_path), None)


def inside(root: Path | str, file: Path | str) -> bool:
    rel = os.path.relpath(file, root)
    if rel.startswith("..") or os.path.isabs(rel):
        return False
    # Follow links: a link inside the project to a file outside it doesn't count.
    if not os.path.lexists(file):
        return True  # doesn't exist yet; the plain check above holds
    try:
        real = os.path.relpath(
            os.path.realpath(file, strict=True), os.path.realpath(root, strict=True)
        )
    except OSError:
        return True
    return not real.startswith("..") and not os.path.isabs(real)


def resolve_ref(root: Path, scene_file: Path, ref: str) -> Path | None:
    """Where a file a scene names lives: ./ and ../ from the scene's folder, else
    from the project root. None if it would leave the project."""
    base = os.path.dirname(scene_file) if ref.startswith(("./", "../")) else str(root)
    full = Path(os.path.abspath(os.path.join(base, ref)))
    return full if inside(root, full) else None


def exists_file(file: Path | None) -> bool:
    return file is not None and file.is_file()


def problem_line(ref: SceneRef, p: dict[str, Any]) -> str:
    """``scenes/logo.scene.usda lights.key.intensity: must be a number``."""
    return f"{ref.rel} {p['path']}: {p['message']}" if p["path"] else f"{ref.rel}: {p['message']}"


class SceneError(Exception):
    def __init__(self, ref: SceneRef, problems: list[dict[str, Any]]) -> None:
        super().__init__("\n".join(problem_line(ref, p) for p in problems))
        self.problems = problems


# ── the change log ───────────────────────────────────────────────────────────


def log_file(root: Path, ref: SceneRef) -> Path:
    return Path(root) / ".geumul" / "studio" / f"{ref.name}.log.jsonl"


def append_log(root: Path, ref: SceneRef, entries: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Appends one save's lines: each gets the save's version number, ``v`` (scene/versions.py).
    Returns them as written."""
    if not entries:
        return []
    from geumul.scene.versions import next_v

    v = next_v(read_lines(root, ref), made=any(e.get("op") == "create" for e in entries))
    entries = [{**e, "v": v} for e in entries]
    file = log_file(root, ref)
    file.parent.mkdir(parents=True, exist_ok=True)
    with open(file, "ab") as f:
        f.write("".join(stringify(e) + "\n" for e in entries).encode("utf-8"))
    return entries


# ── the scene as last saved: what an edit outside geumul is found against ────


def saved_file(root: Path, ref: SceneRef) -> Path:
    """The scene's values as they read after its newest version (``<name>.saved.json``,
    beside its log): a file that reads otherwise was edited outside geumul since."""
    return Path(root) / ".geumul" / "studio" / f"{ref.name}.saved.json"


def _read_saved(root: Path, ref: SceneRef) -> tuple[bool, Any]:
    try:
        return True, json.loads(saved_file(root, ref).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return False, None


def _scene_now(root: Path, ref: SceneRef) -> tuple[bool, Any]:
    """The scene's values as its file reads now; (False, None) when it can't be read."""
    try:
        return True, load_scene(root, ref).raw
    except Exception:  # noqa: BLE001 - a file mid-edit, gone, or not a scene yet
        return False, None


def note_saved(root: Path, ref: SceneRef) -> None:
    """Keeps the scene's values as its file reads now, after a version was logged."""
    ok, raw = _scene_now(root, ref)
    if not ok:
        return
    file = saved_file(root, ref)
    file.parent.mkdir(parents=True, exist_ok=True)
    tmp = file.with_name(f"{file.name}.{os.getpid()}.{secrets.token_hex(3)}.tmp")
    try:
        tmp.write_text(json.dumps(raw), encoding="utf-8")
        tmp.replace(file)
    except OSError:
        tmp.unlink(missing_ok=True)


def log_outside(
    root: Path, ref: SceneRef, now: datetime | None = None, *, before: Any = MISSING
) -> list[dict[str, Any]]:
    """Logs an edit made to the scene's file outside geumul since its newest version, as a
    version of its own (``via: "disk"``), and returns its lines (none when there was none).
    A scene with nothing kept yet (from before versions) is compared with ``before`` when
    given (the studio's last reading of it), else has its values kept, unlogged."""
    root = Path(root)
    with locked(scenes_lock(root)):
        ok, raw = _scene_now(root, ref)
        if not ok:
            return []
        had, saved = _read_saved(root, ref)
        if not had:
            if before is MISSING:
                note_saved(root, ref)
                return []
            saved = before
        changes = diff_scenes(saved, raw)
        if not changes:
            return []
        at = iso(now or datetime.now(UTC))
        written = append_log(
            root, ref, [{**c, "who": "agent", "at": at, "via": "disk"} for c in changes]
        )
        note_saved(root, ref)
        return written


def log_made(
    root: Path,
    file: Path,
    who: str,
    thread: dict[str, str] | None = None,
    now: datetime | None = None,
) -> None:
    """Logs a new scene's v1: who made it, when, and in which thread (scene/versions.py)."""
    root = Path(root)
    ref = SceneRef(_base_name(file), file, _rel(root, file))
    line: dict[str, Any] = {"op": "create", "who": who, "at": iso(now or datetime.now(UTC))}
    append_log(root, ref, [{**line, **({"thread": thread} if thread else {})}])
    note_saved(root, ref)


def _json_line(line: str) -> Any:
    def reject(c: str) -> Any:
        raise ValueError(c)

    return json.loads(
        line, object_pairs_hook=lambda p: jsonc.js_ordered(dict(p)), parse_constant=reject
    )


def read_log(root: Path, ref: SceneRef) -> list[dict[str, Any]]:
    """The scene's changes, one line per value a save changed, oldest first. "Change N"
    counts these. A version's own line (``op``: the scene being made) isn't one."""
    from geumul.scene.versions import is_change

    return [e for e in read_lines(root, ref) if is_change(e)]


def read_lines(root: Path, ref: SceneRef) -> list[dict[str, Any]]:
    """Every line of the scene's log, its versions' own lines too (scene/versions.py)."""
    try:
        text = log_file(root, ref).read_bytes().decode("utf-8", "replace")
    except OSError:
        return []
    out = []
    for line in text.split("\n"):
        if not line.strip():
            continue
        try:
            out.append(_json_line(line))
        except ValueError:
            continue  # a torn last line from a crash: skip it
    return out


def parse_time_ms(text: Any) -> float:
    """Date.parse for the times geumul writes (ISO 8601); NaN for anything else."""
    if not isinstance(text, str):
        return math.nan
    try:
        t = datetime.fromisoformat(text.replace("Z", "+00:00"))
    except ValueError:
        return math.nan
    if t.tzinfo is None:
        # Date.parse: a date alone is UTC, a date with a time is local.
        t = t.replace(tzinfo=UTC) if len(text) <= 10 else t.astimezone()
    return t.timestamp() * 1000


def iso(now: datetime) -> str:
    return now.astimezone(UTC).isoformat(timespec="milliseconds").replace("+00:00", "Z")


# ── when a scene was last edited ─────────────────────────────────────────────

#: A scene's file this much newer than its last change was changed on disk, not through geumul:
#: geumul writes a change's log line (its time taken first) and then the file, a moment apart.
DISK_SLACK_MS = 2000
#: How much of a log's end last_change reads: one line is far shorter.
_TAIL = 64 * 1024


def file_time_ms(ref: SceneRef) -> float:
    """When the scene's files were last written, epoch ms: its file, and a USD scene's layers
    (``<name>/*.usda`` beside it) too. NaN when it can't be read."""
    files = [ref.file]
    if is_usd(ref.file):
        from geumul.scene import usd

        layers = usd.base_path(ref.file).parent
        if layers.is_dir():
            files += sorted(layers.glob("*.usda"))
    times = []
    for f in files:
        try:
            times.append(f.stat().st_mtime * 1000)
        except OSError:
            continue
    return max(times) if times else math.nan


def last_change(root: Path, ref: SceneRef) -> dict[str, Any] | None:
    """The scene's newest change-log entry, read from the log's end only; None for none."""
    try:
        with open(log_file(root, ref), "rb") as f:
            f.seek(0, os.SEEK_END)
            f.seek(max(0, f.tell() - _TAIL))
            tail = f.read().decode("utf-8", "replace")
    except OSError:
        return None
    for line in reversed(tail.split("\n")):
        if line.strip():
            try:
                entry = _json_line(line)
            except ValueError:
                continue  # a torn last line from a crash, or the first, cut by the seek
            if isinstance(entry, dict):
                return entry
    return None


def last_edited(root: Path, ref: SceneRef) -> dict[str, Any] | None:
    """When the scene was last edited, and who did it: ``{ at, who }`` from its newest change,
    or ``{ at }`` from its files' time when they're newer (changed on disk) or it has no changes.
    None when neither can be read."""
    entry = last_change(root, ref)
    file_ms = file_time_ms(ref)
    entry_ms = parse_time_ms(entry.get("at")) if entry else math.nan
    if entry is not None and not math.isnan(entry_ms) and not (file_ms - entry_ms > DISK_SLACK_MS):
        who = entry.get("who")
        return {"at": entry["at"], **({"who": who} if isinstance(who, str) else {})}
    if math.isnan(file_ms):
        return None
    return {"at": iso(datetime.fromtimestamp(file_ms / 1000, UTC))}


# ── writing ──────────────────────────────────────────────────────────────────


@dataclass
class WriteResult:
    text: str
    raw: Any
    changes: list[dict[str, Any]]
    #: A person's recent values this write overwrote, as warning lines.
    warnings: list[str] = field(default_factory=list)
    #: The scene after the write: a JSON scene's first change converts it to USD.
    ref: SceneRef | None = None
    #: Said once, when that conversion happened: where the scene is now, and where its JSON went.
    note: str | None = None


def write_scene(
    root: Path,
    ref: SceneRef,
    edits: list[Edit],
    who: str,
    now: datetime | None = None,
    thread: dict[str, str] | None = None,
    move: str | None = None,
    convert: bool = True,
    said: dict[str, str] | None = None,
) -> WriteResult:
    """Writes edits into a scene file and logs them, holding the project's scenes
    lock, so another process writing the same file waits its turn. Refuses any
    edit that would leave the file with an error; the write is atomic. ``move``
    is the id of the move (geumul mv) the edits are part of, kept on each entry.
    A JSON scene's first change makes it USD, unless ``convert`` is off: `geumul mv`'s
    path fix-ups, which its own undo has to be able to put back. ``said`` is the
    version's own words, on each of its lines: ``note``, ``restored`` (scene/versions.py)."""
    with locked(scenes_lock(Path(root))):
        return _write_locked(
            Path(root),
            ref,
            edits,
            who,
            now or datetime.now(UTC),
            thread=thread,
            move=move,
            convert=convert,
            said=said,
        )


def _write_locked(
    root: Path,
    ref: SceneRef,
    edits: list[Edit],
    who: str,
    now: datetime,
    thread: dict[str, str] | None = None,
    move: str | None = None,
    convert: bool = True,
    said: dict[str, str] | None = None,
) -> WriteResult:
    from geumul.scene.robot import robots_in
    from geumul.scene.validate import read_scene

    ref = _still(root, ref)
    # an edit made to the file outside geumul since its newest version is a version first
    log_outside(root, ref, now)
    exists = lambda f: exists_file(resolve_ref(root, ref.file, f))  # noqa: E731
    if is_usd(ref.file):
        from geumul.scene import usd
        from geumul.scene.validate import check_scene

        before_raw = usd.read(ref.file)
        after_raw = apply_raw_edits(before_raw, edits)
        after = check_scene(after_raw, exists, robots_in(root, ref.file))
        before = text = ""
    else:
        before = ref.file.read_bytes().decode("utf-8", "replace")
        text = apply_scene_edits(before, edits)
        after = read_scene(text, exists=exists, robots=robots_in(root, ref.file))
        before_raw = read_scene(before).raw
    errors = [p for p in after.problems if p["level"] == "error"]
    if errors:
        raise SceneError(ref, errors)
    changes = diff_scenes(before_raw, after.raw)

    warnings: list[str] = []
    if is_agent(who):
        log = read_log(root, ref)
        now_ms = now.timestamp() * 1000
        for c in changes:
            last = next((e for e in reversed(log) if e.get("path") == c["path"]), None)
            age = now_ms - parse_time_ms(last.get("at")) if last else math.inf
            by = last.get("who") if last else None
            if isinstance(by, str) and by and not is_agent(by) and age < OVERWRITE_WINDOW_MS:
                warnings.append(
                    f"overwrote {who_name(by)}'s {c['path']} ({_short(c.get('from', MISSING))} → {_short(c.get('to', MISSING))}), "
                    f"set {int(js_round(age / 1000))}s ago"
                )

    if is_usd(ref.file) and changes:
        from geumul.scene import usd
        from geumul.scene.paths import parse_path

        parts = list(
            {
                json.dumps(p): p
                for c in changes
                for p in usd.parts_of(parse_path(c["path"]), before_raw, after.raw)
            }.values()
        )
        usd.write_scene_raw(ref.file, before_raw, after.raw, parts, project=root)
        made_in = {
            **({"thread": thread} if thread else {}),
            **({"move": move} if move else {}),
            **(said or {}),
        }
        append_log(root, ref, [{**c, "who": who, "at": iso(now), **made_in} for c in changes])
        note_saved(root, ref)
    elif convert and changes and (moved := _to_usd(root, ref, after.raw)):
        # A JSON scene's first change makes it USD (0.1.4): the change goes in the new file.
        made_in = {**({"thread": thread} if thread else {}), **(said or {})}
        append_log(root, moved[0], [{**c, "who": who, "at": iso(now), **made_in} for c in changes])
        note_saved(root, moved[0])
        return WriteResult("", after.raw, changes, warnings, moved[0], moved[1])
    elif text != before:
        tmp = ref.file.with_name(f"{ref.file.name}.{os.getpid()}.{secrets.token_hex(3)}.tmp")
        try:
            tmp.write_bytes(text.encode("utf-8"))
            tmp.replace(ref.file)
        except BaseException:
            tmp.unlink(missing_ok=True)
            raise
        # the thread the change was made in, as a version says it (assets/log.py)
        made_in = {
            **({"thread": thread} if thread else {}),
            **({"move": move} if move else {}),
            **(said or {}),
        }
        append_log(root, ref, [{**c, "who": who, "at": iso(now), **made_in} for c in changes])
        note_saved(root, ref)
    return WriteResult(text, after.raw, changes, warnings, ref)


def _still(root: Path, ref: SceneRef) -> SceneRef:
    """A JSON scene's ref, or its USD one when an earlier write converted it: a caller may hold
    the ref it had before."""
    from geumul.scene import usd

    if is_usd(ref.file) or ref.file.exists():
        return ref
    now = ref.file.with_name(ref.file.name[: -len(SCENE_SUFFIX)] + usd.SUFFIX)
    return SceneRef(ref.name, now, _rel(root, now)) if now.exists() else ref


def converted_json(root: Path, name: str) -> Path:
    """Where a JSON scene's file goes when its first change makes it USD."""
    return Path(root) / ".geumul" / "studio" / f"{name}{SCENE_SUFFIX}"


def _to_usd(root: Path, ref: SceneRef, raw: Any) -> tuple[SceneRef, str] | None:
    """Writes a JSON scene, with its change made (``raw``), as ``<name>.scene.usda``, and moves
    the JSON into .geumul/studio, so there is one file to edit. Its change log and links go by
    name, so they carry on. None, writing nothing, when the USD wouldn't read back as ``raw``:
    the JSON is then written as before."""
    from geumul.scene import usd

    target = ref.file.with_name(ref.file.name[: -len(SCENE_SUFFIX)] + usd.SUFFIX)
    base = usd.base_path(target)
    if target.exists() or base.exists() or not isinstance(raw, dict):
        return None
    moved = converted_json(root, ref.name)
    if moved.exists():
        moved = moved.with_name(f"{ref.name}.{secrets.token_hex(3)}{SCENE_SUFFIX}")
    try:
        usd.convert(raw, target, project=root)
        same = usd.read(target) == raw
    except Exception:  # noqa: BLE001 - usd-core refused it: the JSON stays the scene
        same = False
    if not same:
        target.unlink(missing_ok=True)
        base.unlink(missing_ok=True)
        with contextlib.suppress(OSError):
            base.parent.rmdir()
        return None
    moved.parent.mkdir(parents=True, exist_ok=True)
    ref.file.replace(moved)
    now = SceneRef(ref.name, target, _rel(root, target))
    said = f"{ref.name} is now {now.rel}; its JSON moved to {_rel(root, moved)}"
    if _git_ignores(root, moved):
        said += ", which git ignores; git's history has it if it was committed"
    return now, said


def _git_ignores(root: Path, file: Path) -> bool:
    """Whether the project is a git repository that ignores ``file``."""
    import subprocess

    try:
        done = subprocess.run(
            ["git", "check-ignore", "-q", str(file)], cwd=root, capture_output=True, timeout=5
        )
    except (OSError, subprocess.SubprocessError):
        return False
    return done.returncode == 0


def apply_raw_edits(raw: Any, edits: list[Edit]) -> Any:
    """A scene's parsed values with the edits made, as writing them into the file would."""
    from geumul.scene.paths import set_at

    out = json.loads(json.dumps(raw))
    for e in edits:
        if e.remove:
            parent = out
            for seg in e.path[:-1]:
                parent = parent.get(seg) if isinstance(parent, dict) else None
            if isinstance(parent, dict):
                parent.pop(e.path[-1], None)  # type: ignore[call-overload]
        else:
            out = set_at(out, e.path, e.value)
    return out


def _short(v: Any) -> str:
    if v is MISSING:
        return "undefined"  # as the template string writes JSON.stringify(undefined)
    return v if isinstance(v, str) else stringify(v)


# ── loading ──────────────────────────────────────────────────────────────────


def scene_files(raw: Any) -> list[str]:
    """The files a scene names, as written: sources, textures, the HDRI."""

    def obj(v: Any) -> dict[str, Any]:
        return v if isinstance(v, dict) else {}

    out: dict[str, None] = {}
    r = obj(raw)
    for o in obj(r.get("objects")).values():
        if isinstance(obj(o).get("source"), str):
            out[o["source"]] = None
    for m in obj(r.get("materials")).values():
        if isinstance(obj(m).get("baseColorTexture"), str):
            out[m["baseColorTexture"]] = None
    hdri = obj(r.get("environment")).get("hdri")
    if isinstance(hdri, str) and hdri not in BUILT_IN_HDRIS:
        out[hdri] = None
    return list(out)


@dataclass
class LoadedScene:
    ref: SceneRef
    text: str
    raw: Any
    scene: dict[str, Any] | None
    problems: list[dict[str, Any]]
    #: Each file the scene names, resolved, with its mtime in ms (0 if missing).
    files: list[dict[str, Any]]


def _mtime_ms(file: Path) -> float:
    from geumul.assets.disk import mtime_ms

    try:
        return mtime_ms(file.stat())
    except OSError:
        return 0


def is_usd_source(ref: str) -> bool:
    from geumul.scene.validate import USD_KINDS

    return ref.lower().endswith(USD_KINDS)


def file_entry(root: Path, ref: str, file: Path) -> dict[str, Any]:
    """A file a scene names, resolved, with its mtime in ms (0 if missing). A
    robot's also has its meshes (each as written, and where it is), and its
    mtime is its newest file's, so a changed mesh reloads it too. A USD's has the files
    it uses (``uses``) and their hash (``stamp``), so a changed reference reloads it."""
    from geumul.scene.robot import RobotError, is_robot, robot_file

    entry: dict[str, Any] = {"ref": ref, "file": file, "mtime": _mtime_ms(file)}
    if is_usd_source(ref) and file.is_file():
        # what its USDZ is kept by: a change to a file it references or a texture is a change to it
        from geumul.assets.display import usd_key

        found = usd_key(file)
        if found:
            entry["stamp"] = found[0][:16]
            entry["uses"] = [p for p in found[1] if p != file.resolve()]
    if is_robot(ref) and file.is_file():
        try:
            meshes = robot_file(root, file).meshes
        except (RobotError, OSError):
            return entry
        entry["meshes"] = meshes
        entry["mtime"] = max([entry["mtime"], *(_mtime_ms(m) for m in meshes.values())])
    return entry


def pushed_file(slug: str, root: Path, f: dict[str, Any]) -> dict[str, Any]:
    """A scene's file as the page gets it: its URL and mtime, and a robot's mesh URLs."""
    from geumul.scene.validate import USD_KINDS
    from geumul.server.hub import file_url

    url = file_url(slug, os.path.relpath(f["file"], root))
    # a USD model is shown through the USDZ the files route flattens it into, named by what it uses
    if str(f["file"]).lower().endswith(USD_KINDS):
        url += "?as=usdz" + (f"&k={f['stamp']}" if f.get("stamp") else "")
    out: dict[str, Any] = {
        "url": url,
        "mtime": f["mtime"],
    }
    if "meshes" in f:
        out["meshes"] = {
            k: file_url(slug, os.path.relpath(m, root)) for k, m in f["meshes"].items()
        }
    return out


def load_scene(root: Path, ref: SceneRef) -> LoadedScene:
    from geumul.scene.robot import robots_in
    from geumul.scene.validate import read_scene

    root = Path(root)
    exists = lambda f: exists_file(resolve_ref(root, ref.file, f))  # noqa: E731
    if is_usd(ref.file):
        from geumul.scene import usd
        from geumul.scene.validate import check_scene

        if not ref.file.exists():
            raise FileNotFoundError(ref.file)
        raw = usd.read(ref.file)
        text = json.dumps(raw, ensure_ascii=False, indent=2)
        result = check_scene(raw, exists, robots_in(root, ref.file))
    else:
        text = ref.file.read_bytes().decode("utf-8", "replace")
        result = read_scene(text, exists=exists, robots=robots_in(root, ref.file))
    return _loaded(root, ref, text, result)


def load_raw(root: Path, ref: SceneRef, raw: dict[str, Any]) -> LoadedScene:
    """A scene that isn't written anywhere, as if it were ``ref``'s: checked, and its files
    found from ``ref``'s folder (``geumul layout``'s scene with its copies in it)."""
    from geumul.scene.robot import robots_in
    from geumul.scene.validate import check_scene

    root = Path(root)
    exists = lambda f: exists_file(resolve_ref(root, ref.file, f))  # noqa: E731
    result = check_scene(raw, exists, robots_in(root, ref.file))
    return _loaded(root, ref, json.dumps(raw, ensure_ascii=False, indent=2), result)


def _loaded(root: Path, ref: SceneRef, text: str, result: Any) -> LoadedScene:
    files = []
    for r in scene_files(result.raw):
        file = resolve_ref(root, ref.file, r)
        if file is not None:
            files.append(file_entry(root, r, file))
    return LoadedScene(ref, text, result.raw, result.scene, result.problems, files)
