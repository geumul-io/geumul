# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""geumul's folder (``~/.geumul``; GEUMUL_HOME moves it), and the project registry.

A port of the TypeScript ``src/registry.ts``: the same ``projects.json``, byte
for byte, so both CLIs share one registry while they live side by side.
"""

from __future__ import annotations

import json
import os
import re
from datetime import UTC, datetime
from pathlib import Path
from typing import Any


def geumul_home() -> Path:
    return Path(os.environ.get("GEUMUL_HOME") or Path.home() / ".geumul")


def registry_path() -> Path:
    return geumul_home() / "projects.json"


def project_root(start: Path | str) -> Path | None:
    """The git top level containing ``start``, or None outside a repository. Like
    the TypeScript's path.resolve, symlinks are kept as they are (on a Mac,
    /tmp stays /tmp, not /private/tmp), so both register the same path."""
    current = Path(os.path.abspath(start))
    while True:
        if (current / ".git").exists():
            return current
        if current.parent == current:
            return None
        current = current.parent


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


def _write_registry(projects: list[dict[str, Any]]) -> None:
    file = registry_path()
    file.parent.mkdir(parents=True, exist_ok=True)
    tmp = file.with_name(f"{file.name}.{os.getpid()}.tmp")
    # JSON.stringify(…, null, 2) + "\n", as the TypeScript CLI writes it.
    tmp.write_text(
        json.dumps({"version": 1, "projects": projects}, indent=2, ensure_ascii=False) + "\n",
        encoding="utf-8",
    )
    tmp.replace(file)


def slugify(name: str) -> str:
    return re.sub(r"^-+|-+$", "", re.sub(r"[^a-z0-9]+", "-", name.lower())) or "project"


def iso_now() -> str:
    """The time as JavaScript's toISOString writes it: milliseconds, and Z."""
    return datetime.now(UTC).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def register_project(start: Path | str) -> dict[str, Any] | None:
    """Registers the project containing ``start``; its entry, or None outside a repository."""
    root = project_root(start)
    if root is None:
        return None
    projects = read_registry()
    for p in projects:
        if p["path"] == str(root):
            return p
    base = slugify(root.name)
    taken = {p["slug"] for p in projects}
    slug, n = base, 2
    while slug in taken:
        slug, n = f"{base}-{n}", n + 1
    entry = {"slug": slug, "name": root.name, "path": str(root), "addedAt": iso_now()}
    _write_registry([*projects, entry])
    return entry


def forget_project(slug: str) -> bool:
    """Takes a project off the list; False when there was no such project."""
    projects = read_registry()
    rest = [p for p in projects if p["slug"] != slug]
    if len(rest) == len(projects):
        return False
    _write_registry(rest)
    return True


def list_projects() -> list[dict[str, Any]]:
    """The project list, each with whether its folder is gone and its scenes' names."""
    from geumul.scene.files import find_scenes

    out = []
    for p in read_registry():
        missing = not Path(p["path"]).is_dir()
        out.append(
            {
                **p,
                "missing": missing,
                "scenes": [] if missing else [s.name for s in find_scenes(Path(p["path"]))],
            }
        )
    return out
