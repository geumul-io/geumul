# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""Where an installed geumul lives, all of it in one folder, as Mycelium keeps
``~/.mycelium`` (GEUMUL_HOME moves it)::

    ~/.geumul/
      versions/<v>/          an unpacked release: geumul (the program), _internal/, VERSION, skills/
      current -> versions/<v>    the one in use; swapped by renaming a new link over it
      bin/geumul             a shim that runs current/geumul; this folder goes on PATH
      install.json           how it was installed: {method, version, previous, channel}
      update-check.json      the last look for a newer release (the daily notice)
      tools/                 what `geumul install` downloaded (Blender), and only that
      config.toml, projects.json   settings and the project list: kept by uninstall

install.sh makes the first install; ``geumul update`` and ``--rollback`` swap
``current``; ``geumul uninstall`` takes it all away but the settings.
"""

from __future__ import annotations

import json
import os
import re
import sys
from importlib.resources import files
from pathlib import Path
from typing import Any

from geumul.home import geumul_home

#: A version name as a folder: digits, letters, dots, dashes and plus only.
VERSION_NAME = re.compile(r"^[0-9][0-9A-Za-z.+-]{0,63}$")


def versions_dir() -> Path:
    return geumul_home() / "versions"


def version_dir(v: str) -> Path:
    return versions_dir() / v


def current_link() -> Path:
    return geumul_home() / "current"


def bin_dir() -> Path:
    return geumul_home() / "bin"


def shim_path() -> Path:
    return bin_dir() / "geumul"


def install_json_path() -> Path:
    return geumul_home() / "install.json"


def tools_dir() -> Path:
    return geumul_home() / "tools"


def read_install() -> dict[str, Any] | None:
    try:
        info = json.loads(install_json_path().read_text())
    except (OSError, json.JSONDecodeError):
        return None
    return info if isinstance(info, dict) and isinstance(info.get("method"), str) else None


def write_install(info: dict[str, Any]) -> None:
    geumul_home().mkdir(parents=True, exist_ok=True)
    tmp = install_json_path().with_name(f"install.json.{os.getpid()}.tmp")
    tmp.write_text(json.dumps(info, indent=2) + "\n")
    tmp.replace(install_json_path())


def current_version() -> str | None:
    """The version ``current`` points at, or None when there's no install."""
    try:
        return Path(os.readlink(current_link())).name
    except OSError:
        return None


def swap_current(v: str) -> None:
    """Points ``current`` at versions/<v>: a new link made beside it, then renamed over it."""
    if not version_dir(v).is_dir():
        raise FileNotFoundError(f"{version_dir(v)} isn't there")
    tmp = current_link().with_name(f"current.{os.getpid()}.tmp")
    tmp.unlink(missing_ok=True)
    tmp.symlink_to(Path("versions") / v)
    tmp.replace(current_link())


def write_shim() -> None:
    """The shim on PATH: it runs whatever ``current`` is, so it survives every swap."""
    bin_dir().mkdir(parents=True, exist_ok=True)
    tmp = shim_path().with_name(f"geumul.{os.getpid()}.tmp")
    tmp.write_text(
        f"#!/bin/sh\n# geumul: runs the version {current_link()} points at (see geumul update).\n"
        f'exec "{current_link()}/geumul" "$@"\n'
    )
    tmp.chmod(0o755)
    tmp.replace(shim_path())


def is_link(p: Path) -> bool:
    return p.is_symlink()


def this_install() -> tuple[str, Path]:
    """How this running copy came to be here: (method, its folder).

    standalone: a release in ~/.geumul/versions; tarball: a release unpacked
    elsewhere; dev: Python running the package from a checkout or a venv.
    """
    if not getattr(sys, "frozen", False):
        return "dev", Path(__file__).resolve().parents[3]
    root = Path(sys.executable).resolve().parent
    try:
        root.relative_to(versions_dir().resolve())
    except ValueError:
        return "tarball", root
    return (read_install() or {}).get("method", "standalone"), root


def package_dir(name: str) -> Path:
    """A folder shipped inside the package (web/, skills/)."""
    return Path(str(files("geumul") / name))


def skill_dir() -> Path:
    """The agent skill: a release's top-level skills/geumul, the package's copy, or the checkout's."""
    method, root = this_install()
    for candidate in (
        root / "skills" / "geumul",
        package_dir("skills") / "geumul",
        Path(__file__).resolve().parents[4] / "skills" / "geumul",
    ):
        if (candidate / "SKILL.md").is_file():
            return candidate
    return root / "skills" / "geumul"


def web_dir() -> Path:
    """The built studio: GEUMUL_WEB_DIR, the package's copy, or the checkout's dist/web."""
    if env := os.environ.get("GEUMUL_WEB_DIR"):
        return Path(env)
    packaged = package_dir("web")
    if (packaged / "index.html").is_file():
        return packaged
    return Path(__file__).resolve().parents[4] / "dist" / "web"


def compare_versions(a: str, b: str) -> int:
    """Compares X.Y.Z[-pre] versions; a prerelease sorts before its release."""

    def split(v: str) -> tuple[list[int], str | None]:
        core, _, pre = v.removeprefix("v").partition("-")
        nums = [int(n) if n.isdigit() else 0 for n in core.split(".")]
        return nums, pre or None

    (x, xp), (y, yp) = split(a), split(b)
    for i in range(max(len(x), len(y))):
        d = (x[i] if i < len(x) else 0) - (y[i] if i < len(y) else 0)
        if d:
            return 1 if d > 0 else -1
    if xp == yp:
        return 0
    if xp is None:
        return 1
    if yp is None:
        return -1

    def key(p: str) -> list[tuple[int, int | str]]:
        return [(0, int(t)) if t.isdigit() else (1, t) for t in re.split(r"[.-]", p)]

    return (key(xp) > key(yp)) - (key(xp) < key(yp))
