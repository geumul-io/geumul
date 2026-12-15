# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Mycelium Contributors
# Copyright 2026 Julia Valenti
#
# From mycelium-cli's `mycelium install` (commands/install.py): first-run setup
# as a run of steps, idempotent, each saying what it did, non-interactive with
# --yes and never asking on a stdin that isn't a terminal. geumul's: its own
# steps (settings, the headless Chromium, Blender, this project, the agent
# skill, then doctor). `geumul uninstall` is geumul's own: Mycelium has none.

"""`geumul install`: first-run setup, safe to run again. Each step says ok
(already so), done (it did it) or skipped (and why), and asks before anything
big or outside ~/.geumul. ``--yes`` answers yes, for an agent.

`geumul uninstall`: takes away what install.sh and ``geumul install`` put here,
and keeps what is the user's: settings, the project list, and every project's
.geumul/ (its assets and their versions).
"""

from __future__ import annotations

import os
import shutil
import sys
import time
import urllib.request
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import typer

from geumul import __version__
from geumul.cli_options import confirms, emits_json
from geumul.commands.doctor import (
    doctor_checks,
    running_server,
    server_port,
    skill_source,
)
from geumul.config import GeumulConfig, drop_value, set_value, user_config_path
from geumul.exceptions import UsageError
from geumul.home import geumul_home, project_root, register_project
from geumul.output import CHECK, OK, out_json, timing
from geumul.setup.blender import (
    BLENDER_LTS,
    BLENDER_PAGE,
    can_download_blender,
    choose_blender,
    download_blender,
)
from geumul.setup.browser import (
    NoBrowserError,
    install_deps_command,
    install_headless_shell,
    try_launch,
)
from geumul.setup.layout import (
    bin_dir,
    current_link,
    install_json_path,
    read_install,
    shim_path,
    this_install,
    tools_dir,
    versions_dir,
    write_install,
)
from geumul.setup.sculta import (
    SCULTA_MB,
    SCULTA_PAGE,
    SCULTA_VERSION,
    download_sculta,
    find_sculta,
    release_file,
)
from geumul.setup.skill import OTHER_AGENTS_HINT, link_skill, skill_links, unlink_skill

NO_TTY = "no terminal to ask on; rerun with --yes"


def ask(question: str) -> bool | None:
    """A yes/no question on the terminal; None when there's no terminal to ask on."""
    if not sys.stdin.isatty():
        return None
    return typer.confirm(question, default=True, err=True)


#: Said by a step that needed to ask and couldn't.
NO_TTY_SAYS, NO_TTY_FIX = "there's no terminal to ask on", "rerun with --yes"


@dataclass
class Step:
    step: str
    status: str  # ok | done | skipped | failed
    #: What happened, one sentence.
    says: str
    #: What to do about it, when there's something to do.
    fix: str | None = None
    #: The facts behind ``says``, each its own field: path, version…
    facts: dict[str, Any] = field(default_factory=dict)

    def as_json(self) -> dict[str, Any]:
        d: dict[str, Any] = {"step": self.step, "status": self.status, "says": self.says}
        if self.fix:
            d["fix"] = self.fix
        return {**d, **{k: v for k, v in self.facts.items() if v is not None}}


def _settings_step() -> Step:
    file = user_config_path()
    had = file.exists()
    info = read_install()
    if info is None:
        method, _ = this_install()
        write_install(
            {
                "method": "standalone" if method == "tarball" else method,
                "version": __version__,
                "channel": "stable",
            }
        )
    name = GeumulConfig.load().get("user.name")
    if (
        not name.source.startswith("user")
        and isinstance(name.value, str)
        and name.value != "someone"
    ):
        set_value(file, "user.name", name.value)
    if not file.exists():
        file.parent.mkdir(parents=True, exist_ok=True)
        file.write_text("")
    return Step(
        "settings",
        "ok" if had and info else "done",
        f"{file}, user.name = {name.value}",
        facts={"path": str(file), "user": name.value},
    )


def _browser_step(yes: bool) -> Step:
    try:
        b = try_launch()
        return Step(
            "browser",
            "ok",
            f"{b.which} {b.version} starts",
            facts={"browser": b.which, "version": b.version},
        )
    except NoBrowserError:
        pass
    answer = (
        True
        if yes
        else ask(
            "geumul renders with Playwright's headless Chromium (about 100 MB, into its shared cache). Download it?"
        )
    )
    if answer is None:
        return Step("browser", "skipped", f"none starts, and {NO_TTY_SAYS}", fix=NO_TTY_FIX)
    if not answer:
        return Step(
            "browser", "skipped", "none starts", fix="`geumul install` again when you want it"
        )
    code = install_headless_shell()
    if code != 0:
        return Step("browser", "failed", f"the download failed (exit {code})", facts={"exit": code})
    try:
        b = try_launch()
        return Step(
            "browser",
            "done",
            f"{b.which} {b.version} starts",
            facts={"browser": b.which, "version": b.version},
        )
    except NoBrowserError as e:
        return Step(
            "browser",
            "failed",
            "downloaded, but it doesn't start",
            fix=f"install the system libraries it needs: {install_deps_command()}"
            if sys.platform == "linux"
            else None,
            facts={"error": str(e)[:120]},
        )


def _blender_step(want: bool, yes: bool) -> Step:
    chosen, setting, _ = choose_blender()
    if chosen:
        if chosen.source == "settings":
            return Step(
                "Blender",
                "ok",
                f"{chosen.version} at {chosen.path} (tools.blender)",
                facts={"version": chosen.version, "path": str(chosen.path)},
            )
        set_value(user_config_path(), "tools.blender", chosen.path)
        status = "ok" if setting == chosen.path else "done"
        return Step(
            "Blender",
            status,
            f"{chosen.version} at {chosen.path}, found ({chosen.source}); recorded as tools.blender",
            facts={"version": chosen.version, "path": str(chosen.path), "source": chosen.source},
        )
    if not can_download_blender():
        return Step(
            "Blender",
            "skipped",
            "not found, and it's optional",
            fix=f"install it from {BLENDER_PAGE}, then `geumul config set tools.blender <path to its binary>`",
        )
    if not want:
        return Step(
            "Blender",
            "skipped",
            "not found, and it's optional",
            fix=f"`geumul install --blender` downloads Blender {BLENDER_LTS['version']} LTS ({BLENDER_LTS['mb']} MB) into {tools_dir()}",
        )
    answer = (
        True
        if yes
        else ask(
            f"Download Blender {BLENDER_LTS['version']} LTS ({BLENDER_LTS['mb']} MB, GPL, from download.blender.org) into {tools_dir()}?"
        )
    )
    if answer is None:
        return Step("Blender", "skipped", f"not found, and {NO_TTY_SAYS}", fix=NO_TTY_FIX)
    if not answer:
        return Step("Blender", "skipped", "not found; not now")
    binary = download_blender()
    set_value(user_config_path(), "tools.blender", binary)
    return Step(
        "Blender",
        "done",
        f"{BLENDER_LTS['version']} at {binary}; recorded as tools.blender",
        facts={"version": BLENDER_LTS["version"], "path": str(binary)},
    )


def _sculta_step(want: bool, yes: bool) -> Step:
    """sculta, which `geumul make` runs: found, else downloaded with --sculta."""
    found = find_sculta()
    if found:
        return Step(
            "sculta",
            "ok",
            f"{found.version} at {found.path} ({found.source})",
            facts={"version": found.version, "path": found.path, "source": found.source},
        )
    if release_file() is None:
        return Step(
            "sculta",
            "skipped",
            "not found, and it's optional",
            fix=f"build it from {SCULTA_PAGE}, then put it on PATH or set GEUMUL_SCULTA",
        )
    if not want:
        return Step(
            "sculta",
            "skipped",
            "not found, and it's optional: `geumul make` needs it",
            fix=f"`geumul install --sculta` downloads sculta {SCULTA_VERSION} ({SCULTA_MB} MB) into {tools_dir()}",
        )
    answer = (
        True
        if yes
        else ask(
            f"Download sculta {SCULTA_VERSION} ({SCULTA_MB} MB, GPL, from its GitHub releases) into {tools_dir()}?"
        )
    )
    if answer is None:
        return Step("sculta", "skipped", f"not found, and {NO_TTY_SAYS}", fix=NO_TTY_FIX)
    if not answer:
        return Step("sculta", "skipped", "not found; not now")
    binary = download_sculta()
    return Step(
        "sculta",
        "done",
        f"{SCULTA_VERSION} at {binary}",
        facts={"version": SCULTA_VERSION, "path": binary},
    )


def _project_step(cwd: Path) -> Step:
    root = project_root(cwd)
    if root is None:
        return Step(
            "project",
            "skipped",
            f"{cwd} isn't in a project (no git repository or .geumul folder)",
            facts={"path": str(cwd)},
        )
    entry = register_project(cwd)
    if entry is None:
        return Step("project", "skipped", f"{root} couldn't be added", facts={"path": str(root)})
    if entry["path"] != str(root):
        # a worktree of a listed repository: one of that project's checkouts, not a project (#201)
        return Step(
            "project",
            "ok",
            f"{root} is a worktree of {entry['slug']}, which is in the project list",
            facts={"path": str(root), "slug": entry["slug"]},
        )
    return Step(
        "project",
        "ok",
        f"{root} is in the project list as {entry['slug']}",
        facts={"path": str(root), "slug": entry["slug"]},
    )


def _skill_steps(skip: bool, yes: bool) -> list[Step]:
    if skip:
        return [Step("skill", "skipped", "--no-skill")]
    source = skill_source()
    if not (source / "SKILL.md").is_file():
        return [Step("skill", "failed", f"{source}/SKILL.md isn't there")]
    pending = [s for s in skill_links(source) if not s.linked]
    if pending and not yes:
        answer = ask(f"Link geumul's agent skill into {', '.join(str(s.link) for s in pending)}?")
        if not answer:
            if answer is None:
                return [Step("skill", "skipped", NO_TTY_SAYS, fix=NO_TTY_FIX)]
            return [Step("skill", "skipped", "not now")]
    results = link_skill(source)
    if not results:
        hint = OTHER_AGENTS_HINT.format(skill=source / "SKILL.md")
        return [Step("skill", "skipped", "no agent skill folders here (~/.claude)", fix=hint)]
    return [
        Step("skill", r.status, f"{r.agent}: {r.detail}", facts={"agent": r.agent}) for r in results
    ]


@confirms()
@emits_json()
def install(
    ctx: typer.Context,
    yes: bool = False,
    blender: bool = typer.Option(
        False, "--blender", help="Download Blender (Linux x64, 360 MB) if none is found."
    ),
    sculta: bool = typer.Option(
        False,
        "--sculta",
        help=f"Download sculta, which `geumul make` runs ({SCULTA_MB} MB), if none is found.",
    ),
    no_browser: bool = typer.Option(False, "--no-browser", help="Leave the headless Chromium out."),
    no_skill: bool = typer.Option(False, "--no-skill", help="Don't link the agent skill."),
    no_doctor: bool = typer.Option(False, "--no-doctor", help="Don't run doctor at the end."),
) -> None:
    """Set up geumul on this machine."""
    started = time.perf_counter()
    steps: list[Step] = []

    def run(name: str, fn) -> None:
        try:
            got = fn()
        except Exception as e:  # noqa: BLE001 - one step failing doesn't stop the rest
            got = Step(name, "failed", str(e) or type(e).__name__)
        steps.extend(got if isinstance(got, list) else [got])

    run("settings", _settings_step)
    run(
        "browser",
        lambda: Step("browser", "skipped", "--no-browser") if no_browser else _browser_step(yes),
    )
    run("Blender", lambda: _blender_step(blender, yes))
    run("sculta", lambda: _sculta_step(sculta, yes))
    run("project", lambda: _project_step(Path.cwd()))
    run("skill", lambda: _skill_steps(no_skill, yes))

    checks = [] if no_doctor else doctor_checks(project_root(Path.cwd()))
    failed = sum(s.status == "failed" for s in steps) + sum(not c.ok for c in checks)
    out_json(
        {
            "ok": failed == 0,
            # the steps that did something, and every step or check that failed
            "done": sum(s.status == "done" for s in steps),
            "failed": failed,
            "steps": [s.as_json() for s in steps],
            "checks": [c.as_json() for c in checks],
        }
    )
    timing("install", started)
    raise typer.Exit(CHECK if failed else OK)


#: The PATH lines install.sh adds each end with this marker.
RC_MARKER = "# geumul"
RC_FILES = (".bashrc", ".zshrc", ".bash_profile", ".profile", ".config/fish/config.fish")


def _remove_rc_lines(home: Path) -> list[Path]:
    changed = []
    for name in RC_FILES:
        f = home / name
        try:
            text = f.read_text()
        except OSError:
            continue
        lines = text.split("\n")
        kept = [line for line in lines if not line.rstrip().endswith(RC_MARKER)]
        if len(kept) != len(lines):
            f.write_text("\n".join(kept))
            changed.append(f)
    return changed


@confirms()
@emits_json()
def uninstall(
    ctx: typer.Context,
    yes: bool = False,
    purge: bool = typer.Option(
        False, "--purge", help="Also remove ~/.geumul's settings and project list."
    ),
) -> None:
    """Remove geumul. Your projects stay. --purge also removes your settings and project list."""
    started = time.perf_counter()
    home = geumul_home()
    info = read_install()
    if not yes:
        answer = ask(
            f"Remove geumul from {home}{', settings and project list included' if purge else ''}? Projects' .geumul folders stay."
        )
        if answer is None:
            raise UsageError(f"uninstall asks first; {NO_TTY}")
        if not answer:
            # asked, and the answer was no: nothing removed because nothing was to be
            out_json({"removed": [], "kept": [], "declined": True})
            timing("uninstall", started)
            raise typer.Exit(OK)
    removed: list[str] = []
    kept: list[str] = []

    # The server first, so nothing runs out of the folders about to go.
    port = server_port()
    if running_server(port):
        try:
            req = urllib.request.Request(
                f"http://127.0.0.1:{port}/api/stop",
                data=b"{}",
                headers={"content-type": "application/json"},
                method="POST",
            )
            urllib.request.urlopen(req, timeout=5).close()
        except OSError:
            pass
        removed.append(f"the server on port {port} (stopped)")
    removed += [str(p) for p in unlink_skill(skill_source())]
    if (info or {}).get("method") == "standalone" or versions_dir().exists():
        for p in (
            shim_path(),
            current_link(),
            versions_dir(),
            install_json_path(),
            home / "update-check.json",
        ):
            if p.is_symlink() or p.is_file():
                p.unlink()
                removed.append(str(p))
            elif p.is_dir():
                shutil.rmtree(p)
                removed.append(str(p))
        if bin_dir().is_dir() and not any(bin_dir().iterdir()):
            bin_dir().rmdir()
        removed += [f"the PATH line in {f}" for f in _remove_rc_lines(Path.home())]
    elif (info or {}).get("method") == "dev":
        install_json_path().unlink(missing_ok=True)
        removed.append(str(install_json_path()))
        kept.append(f"this copy ({this_install()[1]}): it is yours to delete")
    # Blender, only if geumul downloaded it (into tools/); the settings' pointer to it goes too.
    if tools_dir().exists():
        setting = GeumulConfig.load().get("tools.blender")
        if (
            isinstance(setting.value, str)
            and setting.value.startswith(str(tools_dir()) + os.sep)
            and setting.source.startswith("user")
            and not purge
        ):
            drop_value(user_config_path(), "tools.blender")
        shutil.rmtree(tools_dir(), ignore_errors=True)
        removed.append(str(tools_dir()))
    if purge:
        shutil.rmtree(home, ignore_errors=True)
        removed.append(f"{home} (settings and project list)")
    else:
        kept.append(f"{home}: config.toml and projects.json (--purge removes them)")
    kept.append("every project's .geumul/ folder: its assets and their versions")
    kept.append("Playwright's browser cache (shared with other tools)")

    out_json({"removed": removed, "kept": kept, "declined": False})
    timing("uninstall", started)
    raise typer.Exit(OK)
