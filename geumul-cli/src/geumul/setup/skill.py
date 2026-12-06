# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""Linking geumul's agent skill where agents look for skills: a link, not a
copy, and to ``current``, so every update brings the skill along with it.

One row per agent, used only when that agent is here (its folder exists). For
every row: the link is made inside the user's home and nowhere else; an
existing link is replaced (it is ours, or stale); a real file or folder there
is the user's, and is never touched.
"""

from __future__ import annotations

import os
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path


@dataclass(frozen=True)
class SkillTarget:
    agent: str
    #: The agent's own folder: if it isn't there, the agent isn't either.
    agent_dir: Callable[[Path], Path]
    #: Where geumul's skill folder goes.
    link: Callable[[Path], Path]


SKILL_TARGETS: list[SkillTarget] = [
    SkillTarget(
        "Claude Code", lambda h: h / ".claude", lambda h: h / ".claude" / "skills" / "geumul"
    ),
]

#: What to tell agents that read instructions from a file rather than a skills folder.
OTHER_AGENTS_HINT = "other agents (Codex, Cursor…): add a line to AGENTS.md or the rules file saying to read {skill} before 3D work"


@dataclass
class LinkState:
    agent: str
    link: Path
    present: bool
    linked: bool
    points: str | None = None


@dataclass
class LinkResult:
    agent: str
    link: Path
    status: str  # done | ok | skipped
    detail: str


def _inside(child: Path, parent: Path) -> bool:
    try:
        child.relative_to(parent)
    except ValueError:
        return False
    return True


def _real_parent(p: Path) -> Path:
    """The real path of the deepest existing folder above ``p``, so a link can't lead out of home."""
    d = p.parent
    while not d.exists():
        d = d.parent
    return d.resolve()


def skill_links(source: Path, home: Path | None = None) -> list[LinkState]:
    """Where each agent's link is, and whether it points at ``source``."""
    home = home or Path.home()
    states = []
    for t in SKILL_TARGETS:
        if not t.agent_dir(home).exists():
            continue
        link = t.link(home)
        if link.is_symlink():
            points = os.readlink(link)
            states.append(LinkState(t.agent, link, True, points == str(source), points))
        else:
            states.append(LinkState(t.agent, link, link.exists(), False))
    return states


def link_skill(source: Path, home: Path | None = None) -> list[LinkResult]:
    """Links the skill for each agent that is here. ``source`` is the skill folder (through ``current``)."""
    home = home or Path.home()
    real_home = home.resolve()
    results: list[LinkResult] = []
    for t in SKILL_TARGETS:
        if not t.agent_dir(home).exists():
            continue
        link = t.link(home)
        if not _inside(Path(os.path.abspath(link)), home) or not _inside(
            _real_parent(link), real_home
        ):
            results.append(
                LinkResult(t.agent, link, "skipped", f"{link} leads outside {home}; not linked")
            )
            continue
        if link.exists() and not link.is_symlink():
            results.append(
                LinkResult(
                    t.agent, link, "skipped", f"{link} is a real folder, not a link; left as it is"
                )
            )
            continue
        if link.is_symlink() and os.readlink(link) == str(source):
            results.append(LinkResult(t.agent, link, "ok", f"{link} → {source}"))
            continue
        link.parent.mkdir(parents=True, exist_ok=True)
        tmp = link.with_name(f"{link.name}.{os.getpid()}.tmp")
        tmp.unlink(missing_ok=True)
        tmp.symlink_to(source)
        tmp.replace(link)
        results.append(LinkResult(t.agent, link, "done", f"{link} → {source}"))
    return results


def unlink_skill(source: Path, home: Path | None = None) -> list[Path]:
    """Removes the links that point at ``source`` (and only those)."""
    removed = []
    for s in skill_links(source, home):
        if s.linked:
            s.link.unlink()
            removed.append(s.link)
    return removed
