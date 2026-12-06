# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Mycelium Contributors
# Copyright 2026 Julia Valenti
#
# From mycelium-cli's mycelium/caller.py: each answer a command needs comes from
# one place, tried in one order, and says where it came from (Answer). geumul
# needs two of Mycelium's four answers, so this keeps the shape and the order
# (flag, environment, files, default) and leaves out hubs, panes, memberships
# and credentials.

"""Who is calling, and in which project.

1. **Who writes**: ``GEUMUL_AGENT``, then Mycelium's ``MYCELIUM_AGENT_HANDLE``
   (an agent's writes say ``agent:<handle>``), then ``user.name`` from the
   settings (the person at the machine), then the login name.
2. **Which project**: ``--project <dir>``, else the git repository the command
   runs in.

``geumul config --sources`` prints each answer and where it came from (:func:`explain`).
"""

from __future__ import annotations

import os
from pathlib import Path

from geumul.config import NAME, Answer, GeumulConfig
from geumul.exceptions import UsageError
from geumul.home import project_root

AGENT_ENVS = ("GEUMUL_AGENT", "MYCELIUM_AGENT_HANDLE")


def writes_as(config: GeumulConfig) -> Answer:
    """Who the CLI writes as: the agent from the environment, else user.name."""
    for env in AGENT_ENVS:
        n = (os.environ.get(env) or "").strip().lstrip("@").lower()
        if n and NAME.fullmatch(n):
            return Answer(f"agent:{n}", f"env {env}")
    return config.get("user.name")


def project(flag: str | None, cwd: Path | None = None) -> Answer:
    """The project: ``--project``'s repository, or the one the command runs in (value None outside one)."""
    if flag:
        given = Path(flag).expanduser()
        if not given.is_dir():
            raise UsageError(f"--project {flag} isn't a folder")
        root = project_root(given)
        if root is None:
            raise UsageError(
                f"--project {flag} isn't in a project (no git repository or .geumul folder)"
            )
        return Answer(root, "flag --project")
    root = project_root(cwd or Path.cwd())
    return Answer(root, "the project here" if root else "none: not in a project")


def project_folder(flag: str | None, cwd: Path | None = None) -> Path:
    """The folder a project command works in, as the TypeScript's projectFor
    finds it: ``--project`` (or GEUMUL_PROJECT) as given, else the git
    repository here, else here."""
    here = Path(cwd or os.getcwd())
    given = flag or os.environ.get("GEUMUL_PROJECT")
    if given:
        root = Path(os.path.abspath(here / given))
        if not root.is_dir():
            raise UsageError(f"no such project folder {given}")
        return root
    return project_root(here) or Path(os.path.abspath(here))


def explain(config: GeumulConfig) -> list[tuple[str, str | None, str]]:
    """(what, value, where from) for each answer, as ``config --sources`` prints them."""
    w = writes_as(config)
    p = project(None)
    return [
        ("writes as", w.value, w.source),
        ("project", str(p.value) if p.value else None, p.source),
    ]
