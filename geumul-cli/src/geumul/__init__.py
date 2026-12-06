# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Mycelium Contributors
# Copyright 2026 Julia Valenti
#
# From mycelium-cli's mycelium/__init__.py; geumul's: the distribution name, and
# a release's VERSION file first (a PyInstaller build carries one beside it).

"""geumul: a 3D pipeline for coding agents."""

import sys
from importlib.metadata import PackageNotFoundError, version
from pathlib import Path

__all__ = ["__version__"]


def _installed_version() -> str:
    """The version this copy is: a release's VERSION file, else the installed distribution's."""
    if getattr(sys, "frozen", False):
        stamped = Path(sys.executable).resolve().parent / "VERSION"
        try:
            return stamped.read_text().strip()
        except OSError:
            pass
    try:
        return version("geumul")
    except PackageNotFoundError:
        return "0.0.0.dev"


__version__ = _installed_version()
