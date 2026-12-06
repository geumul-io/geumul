# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""Finding Blender, which geumul never bundles (it is GPL, and ~350 MB).

Looked for in this order, and the newest found wins, unless the settings name
one (``[tools] blender``), which always wins: GEUMUL_BLENDER, ``blender`` on
PATH, /Applications and ~/Applications on a Mac, ~/opt/blender-*, /opt/blender*,
and what ``geumul install`` downloaded into ~/.geumul/tools/.

The download is Linux x64 only: the 4.5 LTS archive from download.blender.org,
checked against the SHA-256 pinned here (Blender's own .sha256 says the same).
On a Mac, Blender ships as a disk image; geumul prints the link instead.
"""

from __future__ import annotations

import platform
import re
import shutil
import subprocess
import sys
import tarfile
import tempfile
from dataclasses import dataclass
from functools import cmp_to_key
from pathlib import Path

from geumul.config import GeumulConfig
from geumul.setup.layout import compare_versions, tools_dir
from geumul.setup.release import ReleaseError, download

BLENDER_LTS = {
    "version": "4.5.17",
    "url": "https://download.blender.org/release/Blender4.5/blender-4.5.17-linux-x64.tar.xz",
    "sha256": "b7d09d1aa7c346fed1e56390e815dbf1589d47324734fbad9e2007fe75ca0b8d",
    "mb": 360,
}
BLENDER_PAGE = "https://www.blender.org/download/"


@dataclass
class Blender:
    path: str
    version: str
    #: Where it was found: "settings", "GEUMUL_BLENDER", "PATH", or a folder.
    source: str


def blender_version(binary: str) -> str | None:
    """``blender --version``'s version; None if it isn't a Blender that runs."""
    try:
        r = subprocess.run([binary, "--version"], capture_output=True, text=True, timeout=30)
    except (OSError, subprocess.TimeoutExpired):
        return None
    m = re.search(r"Blender (\d+\.\d+(?:\.\d+)?)", r.stdout or "")
    return m.group(1) if r.returncode == 0 and m else None


def _glob(parent: Path, prefix: str, inner: str) -> list[tuple[str, str]]:
    try:
        return [
            (str(d / inner), str(parent))
            for d in sorted(parent.iterdir())
            if d.name.startswith(prefix) and (d / inner).exists()
        ]
    except OSError:
        return []


def find_blenders() -> list[Blender]:
    """Every Blender on this machine that runs, with where it came from."""
    import os

    home = Path.home()
    places: list[tuple[str | None, str]] = [
        (os.environ.get("GEUMUL_BLENDER"), "GEUMUL_BLENDER"),
        (shutil.which("blender"), "PATH"),
        ("/Applications/Blender.app/Contents/MacOS/Blender", "/Applications"),
        (str(home / "Applications/Blender.app/Contents/MacOS/Blender"), "~/Applications"),
        *[(p, "~/opt") for p, _ in _glob(home / "opt", "blender", "blender")],
        *[(p, "/opt") for p, _ in _glob(Path("/opt"), "blender", "blender")],
        *[(p, "geumul install") for p, _ in _glob(tools_dir(), "blender-", "blender")],
    ]
    seen: set[str] = set()
    found: list[Blender] = []
    for path, source in places:
        if not path or path in seen or not Path(path).exists():
            continue
        seen.add(path)
        if v := blender_version(path):
            found.append(Blender(path, v, source))
    return found


def choose_blender() -> tuple[Blender | None, str | None, bool | None]:
    """(the Blender geumul uses, the setting, whether the setting runs)."""
    setting = GeumulConfig.load().value("tools.blender")
    if setting and Path(setting).exists() and (v := blender_version(setting)):
        return Blender(setting, v, "settings"), setting, True
    found = sorted(
        find_blenders(),
        key=cmp_to_key(lambda a, b: compare_versions(a.version, b.version)),
        reverse=True,
    )
    return (found[0] if found else None), setting, (False if setting else None)


def can_download_blender() -> bool:
    return sys.platform == "linux" and platform.machine().lower() in ("x86_64", "amd64")


def download_blender() -> str:
    """Downloads and unpacks the LTS into ~/.geumul/tools/blender-<v>/, returning its binary."""
    dest = tools_dir() / f"blender-{BLENDER_LTS['version']}"
    tools_dir().mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=tools_dir(), prefix=".staging-") as staging:
        archive = Path(staging) / "blender.tar.xz"
        got = download(str(BLENDER_LTS["url"]), archive)
        if got != BLENDER_LTS["sha256"]:
            raise ReleaseError(
                f"the Blender download's SHA-256 is {got}, not {BLENDER_LTS['sha256']}; not installed"
            )
        with tarfile.open(archive, "r:xz") as tar:
            tar.extractall(staging, filter="data")
        inner = next(
            (d for d in Path(staging).iterdir() if d.is_dir() and d.name.startswith("blender-")),
            None,
        )
        if inner is None:
            raise ReleaseError("the Blender archive had no blender-* folder")
        shutil.rmtree(dest, ignore_errors=True)
        inner.replace(dest)
    return str(dest / "blender")
