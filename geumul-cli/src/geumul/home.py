# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""geumul's folder (``~/.geumul``; GEUMUL_HOME moves it), and the project registry.

A port of the TypeScript CLI's registry: the same ``projects.json``, byte for
byte, so the registry an older geumul wrote reads the same.
"""

from __future__ import annotations

import json
import os
import re
import shutil
import tempfile
from datetime import UTC, datetime
from pathlib import Path
from typing import Any


def geumul_home() -> Path:
    return Path(os.environ.get("GEUMUL_HOME") or Path.home() / ".geumul")


def said_first(key: str, said: str) -> bool:
    """Whether ``said`` is news for ``key``: true the first time, and again when it
    changes (a project added to the list, say). Remembered in ``told.json``, so a
    note that would be the same on every call is given once."""
    file = geumul_home() / "told.json"
    try:
        told = json.loads(file.read_text())
    except (OSError, ValueError):
        told = {}
    if not isinstance(told, dict):
        told = {}
    if told.get(key) == said:
        return False
    told[key] = said
    try:
        file.parent.mkdir(parents=True, exist_ok=True)
        tmp = file.with_name(f"told.{os.getpid()}.tmp")
        tmp.write_text(json.dumps(told, indent=2) + "\n")
        os.replace(tmp, file)
    except OSError:
        pass
    return True


def registry_path() -> Path:
    return geumul_home() / "projects.json"


#: Who an agent is: GEUMUL_AGENT, else its Mycelium handle. Its changes are signed
#: ``agent:<name>``, on this machine or on someone else's geumul over a link.
AGENT_NAME = re.compile(r"[a-z0-9-]{1,32}")
#: The header the CLI says it with.
AGENT_HEADER = "X-Geumul-Agent"


def agent_name() -> str | None:
    """This agent's name, if it has one that can sign a change."""
    for env in ("GEUMUL_AGENT", "MYCELIUM_AGENT_HANDLE"):
        name = (os.environ.get(env) or "").strip().lower()
        if name:
            return name if AGENT_NAME.fullmatch(name) else None
    return None


def home_id() -> str:
    """This geumul home's own id, made once. A server says it in /api/health, so a
    command never takes a geumul that came down a link (an SSH forward that puts
    someone else's geumul on this machine's 127.0.0.1) for its own."""
    file = geumul_home() / "id"
    try:
        got = file.read_text(encoding="utf-8").strip()
    except FileNotFoundError:
        got = None
    except OSError:
        got = ""
    if got and re.fullmatch(r"[0-9a-f]{32}", got):
        return got
    import secrets

    made = secrets.token_hex(16)
    file.parent.mkdir(parents=True, exist_ok=True)
    tmp = file.with_name(f"id.{os.getpid()}.tmp")
    tmp.write_text(made + "\n", encoding="utf-8")
    if got is None:
        try:
            # Two first runs at once: the one that lands first is the id.
            os.link(tmp, file)
            tmp.unlink(missing_ok=True)
            return made
        except FileExistsError:
            tmp.unlink(missing_ok=True)
            again = file.read_text(encoding="utf-8").strip()
            if re.fullmatch(r"[0-9a-f]{32}", again):
                return again
        except OSError:
            pass
    tmp.replace(file)
    return made


def project_root(start: Path | str) -> Path | None:
    """A project's top folder, for ``start`` in it: the nearest folder with its own
    project settings (``.geumul/config.toml``, a project in a repository's subfolder),
    else the git top level, else the nearest folder with a ``.geumul/`` in it (one
    added from the app, which has no git), else None. A ``.geumul/`` without settings
    inside a repository is the repository's (thumbnails, renders), so it doesn't split
    it. geumul's own folder (``~/.geumul``) doesn't make the home folder a project.
    Like the TypeScript's path.resolve, symlinks are kept as they are (on a Mac, /tmp
    stays /tmp, not /private/tmp), so both register the same path."""
    current = Path(os.path.abspath(start))
    marked: Path | None = None
    while True:
        if _marks_project(current) and (current / ".geumul" / "config.toml").is_file():
            return current
        if (current / ".git").exists():
            return current
        if marked is None and _marks_project(current):
            marked = current
        if current.parent == current:
            return marked
        current = current.parent


def _marks_project(folder: Path) -> bool:
    """A ``.geumul/`` that says this is a project's top folder: not geumul's own,
    and not one in the home folder or above it, which would make a whole tree a
    project."""
    marker = folder / ".geumul"
    home = _home()
    if not marker.is_dir() or folder == home or home.is_relative_to(folder):
        return False
    try:
        return not marker.samefile(geumul_home())
    except OSError:
        return True


def _home() -> Path:
    return Path(os.path.abspath(Path.home()))


class FolderRefused(ValueError):
    """A folder that can't be added as a project; the message is for the person, as is."""


def add_folder(path: object) -> dict[str, Any]:
    """Adds the folder at ``path`` (absolute) to the project list, as the app's
    "Add a folder…" does: its project's top folder if it's in one, else the folder
    itself, which gets a ``.geumul/`` so commands run in it find it too. A folder
    inside a repository that has its own ``.geumul/`` is a project of its own: it
    gets a ``.geumul/config.toml``, the marker project_root looks for (#155). Its entry
    as GET /api/projects lists it; one already on the list is returned as it is.
    Refuses (FolderRefused) what isn't a folder, the home folder and the disk."""
    if not isinstance(path, str) or not path or not os.path.isabs(os.path.expanduser(path)):
        raise FolderRefused("Give the folder's full path.")
    folder = Path(os.path.abspath(os.path.expanduser(path)))
    if not folder.exists():
        raise FolderRefused("That folder doesn't exist.")
    if not folder.is_dir():
        raise FolderRefused("That's a file; choose the folder it's in.")
    _refuse_too_wide(folder)
    root = project_root(folder) or folder
    _refuse_too_wide(root)
    try:
        if root != folder and _marks_project(folder):
            # a project in a repository's subfolder (#155): its .geumul/ says so, and a
            # config.toml makes it its own project rather than the repository's
            (folder / ".geumul" / "config.toml").write_text(SUBFOLDER_CONFIG, encoding="utf-8")
            root = folder
        (root / ".geumul").mkdir(exist_ok=True)
    except OSError as e:
        raise FolderRefused(f"Geumul can't write in that folder: {e.strerror or e}.") from None
    return project_item(_register(root))


#: Written into a repository's subfolder that is a project of its own, when it's added.
SUBFOLDER_CONFIG = (
    "# This folder is a Geumul project of its own, inside its repository.\n"
    "# Project settings go here (geumul config --project).\n"
)


EXAMPLE = "geumul-example"


def add_example(source: Path) -> dict[str, Any]:
    """The app's "Try an example": a copy of ``source`` (the package's example/)
    in a new folder in the home folder (``~/geumul-example``, else ``-2``, ``-3``…,
    never over anything), on the project list. A copy already on the list, and
    still there, is returned instead of making another."""
    for p in read_registry():
        if (Path(p["path"]) / ".geumul" / EXAMPLE).is_file():
            return project_item(p)
    if not source.is_dir():
        raise FileNotFoundError(f"this Geumul has no example to copy ({source} is missing)")
    n = 1
    while (dest := _home() / (EXAMPLE if n == 1 else f"{EXAMPLE}-{n}")).exists():
        n += 1
    shutil.copytree(source, dest, ignore=shutil.ignore_patterns("__pycache__", "__init__.py"))
    (dest / ".geumul").mkdir(exist_ok=True)
    (dest / ".geumul" / EXAMPLE).write_text(
        "This folder is Geumul's example, copied from the app's \"Try an example\".\n",
        encoding="utf-8",
    )
    return project_item(_register(dest))


def _refuse_too_wide(folder: Path) -> None:
    if folder == _home():
        raise FolderRefused("That's your whole home folder; choose a folder inside it.")
    if folder.parent == folder:
        raise FolderRefused("That's the whole disk; choose a folder inside it.")


def read_registry() -> list[dict[str, Any]]:
    try:
        raw = registry_path().read_text(encoding="utf-8")
    except OSError:
        return []
    try:
        parsed = json.loads(raw)
    except json.JSONDecodeError:
        raise ValueError(f"{registry_path()} isn't valid JSON; fix or delete it") from None
    projects = parsed.get("projects") if isinstance(parsed, dict) else None
    if not isinstance(projects, list):
        return []
    return [
        p
        for p in projects
        if isinstance(p, dict) and all(isinstance(p.get(k), str) for k in ("slug", "path", "name"))
    ]


def _in_temp(path: str) -> bool:
    """Whether ``path`` is inside the system's temp folder, where a gone folder never comes back."""
    temps = {
        Path(tempfile.gettempdir()),
        Path(tempfile.gettempdir()).resolve(),
        Path("/tmp"),
        Path("/private/tmp"),
    }
    p = Path(path)
    return any(p == t or t in p.parents for t in temps)


def _write_registry(projects: list[dict[str, Any]]) -> None:
    """Writes the list. A gone folder that was in the temp folder is dropped on the way: it was
    a scratch copy. Other gone folders stay listed (hidden), since a drive can come back."""
    projects = [p for p in projects if not (_in_temp(p["path"]) and not Path(p["path"]).is_dir())]
    file = registry_path()
    file.parent.mkdir(parents=True, exist_ok=True)
    tmp = file.with_name(f"{file.name}.{os.getpid()}.tmp")
    # JSON.stringify(…, null, 2) + "\n", as the TypeScript CLI writes it.
    tmp.write_text(
        json.dumps({"version": 1, "projects": projects}, indent=2, ensure_ascii=False) + "\n",
        encoding="utf-8",
    )
    tmp.replace(file)


#: Slugs no project is given (it gets "scene-2" and on).
RESERVED_SLUGS = frozenset({"scene"})


def slugify(name: str) -> str:
    return re.sub(r"^-+|-+$", "", re.sub(r"[^a-z0-9]+", "-", name.lower())) or "project"


def iso_now() -> str:
    """The time as JavaScript's toISOString writes it: milliseconds, and Z."""
    return datetime.now(UTC).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def register_project(start: Path | str) -> dict[str, Any] | None:
    """Adds the project containing ``start`` to the list; its entry, or None outside a project.
    Only for an explicit step (`geumul project add`, `geumul app` in a folder): other commands
    look a project up with ``named_project`` and leave the list as it is. A worktree of a
    listed repository is never added (#201): it's one of that project's checkouts, so this
    gives that project's entry and leaves the list as it is."""
    root = project_root(start)
    if root is None:
        return None
    return worktree_of(root) or _register(root)


def worktree_of(root: Path | str) -> dict[str, Any] | None:
    """The listed project ``root`` is a worktree of (#201): ``root`` is a git worktree other
    than its repository's main checkout, and the same folder in the main checkout (its top,
    or the same subfolder for a project in one, #155) is on the list. None otherwise, and
    outside git."""
    import subprocess

    root = Path(root)
    try:
        r = subprocess.run(
            [
                "git",
                "-C",
                str(root),
                "rev-parse",
                "--show-toplevel",
                "--git-dir",
                "--git-common-dir",
            ],
            capture_output=True,
            text=True,
            timeout=5,
            check=False,
        )
    except (OSError, subprocess.TimeoutExpired):
        return None
    lines = r.stdout.splitlines()
    if r.returncode != 0 or len(lines) != 3:
        return None
    top = Path(lines[0])
    git_dir, common = (Path(x) if os.path.isabs(x) else root / x for x in lines[1:])
    try:
        git_dir, common = git_dir.resolve(), common.resolve()
        inside = root.resolve().relative_to(top.resolve())
    except (OSError, ValueError):
        return None
    # the main checkout's own .git is the shared one; a bare repository has no main checkout
    if git_dir == common or common.name != ".git":
        return None
    main = common.parent / inside
    return next((p for p in read_registry() if _same_folder(Path(p["path"]), main)), None)


def _same_folder(a: Path, b: Path) -> bool:
    try:
        return a == b or a.resolve() == b.resolve()
    except OSError:
        return a == b


def listed_project(start: Path | str) -> dict[str, Any] | None:
    """The list's entry for the project containing ``start``; None when it isn't on the list."""
    root = project_root(start)
    if root is None:
        return None
    return next((p for p in read_registry() if p["path"] == str(root)), None)


def named_project(start: Path | str) -> dict[str, Any] | None:
    """The project containing ``start`` as links name it: its entry on the list, else the name
    it's known by, its folder's (so an agent's clone of furniture-studio makes links that open
    in the person's furniture-studio). Never adds it. None outside a project."""
    root = project_root(start)
    if root is None:
        return None
    entry = next((p for p in read_registry() if p["path"] == str(root)), None)
    if entry:
        return entry
    slug = slugify(root.name)
    return {
        "slug": "scene-2" if slug in RESERVED_SLUGS else slug,
        "name": root.name,
        "path": str(root),
    }


def _register(root: Path) -> dict[str, Any]:
    """Puts ``root`` on the project list as it is; its entry."""
    projects = read_registry()
    for p in projects:
        if p["path"] == str(root):
            return p
    base = slugify(root.name)
    # "scene" is never a project's: geumul:scene/<x> is a scene in a message's older form
    # (context_line.py), so a project called that would read as one.
    taken = {p["slug"] for p in projects} | RESERVED_SLUGS
    slug, n = base, 2
    while slug in taken:
        slug, n = f"{base}-{n}", n + 1
    entry = {"slug": slug, "name": root.name, "path": str(root), "addedAt": iso_now()}
    _write_registry([*projects, entry])
    return entry


#: Projects this server renders in without their being on the list (an agent's scratch copy):
#: by a name for this run, kept in memory and never written. The renderer reaches a project's
#: files by its name, so even an unlisted one needs one while it renders.
_UNLISTED: dict[str, dict[str, Any]] = {}


def unlisted_project(start: Path | str) -> dict[str, Any] | None:
    """The project containing ``start`` for this server's work: its entry on the list, else a
    name for this run only ("unlisted-<folder>"), which no listed project has. None outside a
    project. The list isn't written."""
    root = project_root(start)
    if root is None:
        return None
    projects = read_registry()
    listed = next((p for p in projects if p["path"] == str(root)), None)
    if listed:
        return listed
    known = next((p for p in _UNLISTED.values() if p["path"] == str(root)), None)
    if known:
        return known
    taken = {p["slug"] for p in projects} | set(_UNLISTED)
    base = f"unlisted-{slugify(root.name)}"
    slug, n = base, 2
    while slug in taken:
        slug, n = f"{base}-{n}", n + 1
    _UNLISTED[slug] = {"slug": slug, "name": root.name, "path": str(root)}
    return _UNLISTED[slug]


def find_project(slug: str) -> dict[str, Any] | None:
    """The project by its name: on the list, else one this server is rendering in unlisted."""
    return next((p for p in read_registry() if p["slug"] == slug), None) or _UNLISTED.get(slug)


def forget_project(slug: str) -> bool:
    """Takes a project off the list; False when there was no such project."""
    projects = read_registry()
    rest = [p for p in projects if p["slug"] != slug]
    if len(rest) == len(projects):
        return False
    _write_registry(rest)
    return True


def list_projects() -> list[dict[str, Any]]:
    """The project list, each with whether its folder is gone, its scenes' names, their shots and
    when each was last edited."""
    return [project_item(p) for p in read_registry()]


def project_item(p: dict[str, Any]) -> dict[str, Any]:
    """A registry entry as GET /api/projects lists it."""
    from geumul.scene.files import find_scenes, last_edited, shots_listed

    root = Path(p["path"])
    missing = not root.is_dir()
    scenes = [] if missing else find_scenes(root)
    shots = {s.name: listed for s in scenes if (listed := shots_listed(s.file))}
    edited = {s.name: when for s in scenes if (when := last_edited(root, s))}
    return {
        **p,
        "missing": missing,
        "scenes": [s.name for s in scenes],
        "sceneFiles": {s.name: s.rel for s in scenes},
        "shots": shots,
        "edited": edited,
        "room": None if missing else project_room(Path(p["path"])),
    }


def project_room(root: Path) -> str | None:
    """The project's Mycelium room: `mycelium.room` in its own .geumul/config.toml, and only
    there (a project is one room's, so the user's config.toml never names it). None when unset
    or unreadable."""
    import tomllib

    from geumul.config import ConfigError, check, project_config_path

    try:
        doc = tomllib.loads(project_config_path(root).read_text(encoding="utf-8"))
        return check("mycelium.room", doc["mycelium"]["room"])
    except (OSError, tomllib.TOMLDecodeError, KeyError, TypeError, ConfigError, ValueError):
        return None
