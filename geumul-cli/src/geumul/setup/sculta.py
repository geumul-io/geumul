# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""Finding sculta (github.com/wrong-nebula/sculta), which `geumul make` runs on a
script to make a model. geumul never bundles it: it is GPL, so it stays a program
of its own, as Blender does.

Looked for in this order, and the first that runs wins: GEUMUL_SCULTA, ``sculta``
on PATH, then what ``geumul install --sculta`` downloaded into ~/.geumul/tools/.

The download is sculta's own release archive for this machine, from its GitHub
releases, checked against the SHA-256 pinned here for that version (the release's
own .sha256 files say the same; they come from the same place as the archive, so
they aren't what we trust).
"""

from __future__ import annotations

import os
import platform
import re
import shutil
import subprocess
import sys
import tarfile
import tempfile
import zipfile
from dataclasses import dataclass
from pathlib import Path

from geumul.setup.layout import tools_dir
from geumul.setup.release import ReleaseError, download

SCULTA_VERSION = "0.4.7"
SCULTA_PAGE = "https://github.com/wrong-nebula/sculta"
_URL = "https://github.com/wrong-nebula/sculta/releases/download/v{version}/{file}"
#: (sys.platform, machine) -> sculta's archive for it, and its SHA-256. The machine is
#: platform.machine() lowercased and put through _MACHINES, so a Mac's "arm64" is
#: "aarch64" here and Windows's "AMD64" is "x86_64".
SCULTA_FILES: dict[tuple[str, str], tuple[str, str]] = {
    ("linux", "x86_64"): ("sculta-linux-x86_64-musl.tar.gz", "6372c368ff2fd2c5525d400ef1746ea8765617c0c0f701809933027d6d107f29"),
    ("linux", "aarch64"): ("sculta-linux-aarch64-musl.tar.gz", "214a9b47ebfdcca1d7e2f16b012c8f73300663c81f85b783384d12f1ae4e532d"),
    ("darwin", "aarch64"): ("sculta-macos-aarch64.tar.gz", "5dad2c36edd2341759995ee164d1462e0f54d67aeedbf73d1cc2a4467e7ae554"),
    ("darwin", "x86_64"): ("sculta-macos-x86_64.tar.gz", "df10df3d161469af1540b35d14dcd3450871097845d17a4dda5904c4a93af9cc"),
    ("win32", "x86_64"): ("sculta-windows-x86_64.zip", "e3219806d314595138a8cba5ab9cbee6c8dc3f2d212ceaa5bbff75808eb30eea"),
}  # fmt: skip
#: What the archive weighs, about, for the question install asks.
SCULTA_MB = 4
_MACHINES = {"amd64": "x86_64", "x64": "x86_64", "arm64": "aarch64"}


@dataclass
class Sculta:
    path: str
    version: str
    #: Where it was found: "GEUMUL_SCULTA", "PATH" or "geumul install".
    source: str


def _exe() -> str:
    return "sculta.exe" if sys.platform == "win32" else "sculta"


def sculta_version(binary: str) -> str | None:
    """``sculta --version``'s version; None if it isn't a sculta that runs."""
    try:
        r = subprocess.run([binary, "--version"], capture_output=True, text=True, timeout=30)
    except (OSError, subprocess.TimeoutExpired):
        return None
    m = re.search(r"sculta (\d+\.\d+\.\d+)", r.stdout or "")
    return m.group(1) if r.returncode == 0 and m else None


def installed_dir(version: str = SCULTA_VERSION) -> Path:
    return tools_dir() / f"sculta-{version}"


def find_sculta() -> Sculta | None:
    """The sculta geumul runs: the first of GEUMUL_SCULTA, PATH and its own download that runs."""
    places: list[tuple[str | None, str]] = [
        (os.environ.get("GEUMUL_SCULTA"), "GEUMUL_SCULTA"),
        (shutil.which("sculta"), "PATH"),
        (str(installed_dir() / _exe()), "geumul install"),
    ]
    for path, source in places:
        if path and Path(path).is_file() and (v := sculta_version(path)):
            return Sculta(path, v, source)
    return None


def release_file() -> tuple[str, str] | None:
    """sculta's archive for this machine and its pinned SHA-256; None where it has none."""
    machine = platform.machine().lower()
    return SCULTA_FILES.get((sys.platform, _MACHINES.get(machine, machine)))


def download_sculta() -> str:
    """Downloads sculta's release into ~/.geumul/tools/sculta-<v>/, returning its binary."""
    found = release_file()
    if found is None:
        raise ReleaseError(f"sculta has no release for this machine; build it from {SCULTA_PAGE}")
    name, sha256 = found
    dest = installed_dir()
    tools_dir().mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=tools_dir(), prefix=".staging-") as staging:
        archive = Path(staging) / name
        got = download(_URL.format(version=SCULTA_VERSION, file=name), archive)
        if got != sha256:
            raise ReleaseError(
                f"the sculta download's SHA-256 is {got}, not {sha256}; not installed"
            )
        unpacked = Path(staging) / "unpacked"
        if name.endswith(".zip"):
            with zipfile.ZipFile(archive) as z:
                z.extractall(unpacked)
        else:
            with tarfile.open(archive, "r:gz") as tar:
                tar.extractall(unpacked, filter="data")
        binary = next((p for p in unpacked.rglob(_exe()) if p.is_file()), None)
        if binary is None:
            raise ReleaseError(f"the sculta archive had no {_exe()}")
        shutil.rmtree(dest, ignore_errors=True)
        binary.parent.replace(dest)
    out = dest / _exe()
    out.chmod(0o755)
    return str(out)
