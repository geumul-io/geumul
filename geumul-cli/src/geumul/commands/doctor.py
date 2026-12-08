# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Mycelium Contributors
# Copyright 2026 Julia Valenti
#
# From mycelium-cli's mycelium/commands/doctor.py: one function per check, each
# returning a result with its fix in words, then a verdict (errors exit 1,
# warnings don't). geumul's: its own checks (the TypeScript `geumul doctor`'s,
# plus what an install needs), and the TypeScript CLI's JSON shape for
# `doctor --json`. Like Mycelium's, there is no --fix: none
# of these has one geumul should run unasked.

"""`geumul doctor`: what geumul needs, whether it's here, and the fix when it isn't.

FAIL is something geumul can't work without (exit 1); warn is worth knowing and
fixing, but nothing breaks (Blender is optional, a stale server restarts).
"""

from __future__ import annotations

import json
import os
import shutil
import sys
import time
import urllib.request
from dataclasses import asdict, dataclass
from datetime import UTC, datetime
from pathlib import Path

import typer

from geumul import __version__
from geumul.cli_options import emits_json, in_project
from geumul.config import GeumulConfig, short
from geumul.home import geumul_home
from geumul.output import CHECK, OK, out, out_json, timing
from geumul.setup.blender import choose_blender
from geumul.setup.browser import NoBrowserError, candidates, try_launch
from geumul.setup.layout import (
    compare_versions,
    current_link,
    current_version,
    read_install,
    shim_path,
    skill_dir,
    this_install,
    web_dir,
)
from geumul.setup.skill import skill_links

DEFAULT_PORT = 5180


@dataclass
class Check:
    name: str
    ok: bool
    detail: str
    #: Worth fixing, but nothing fails for it.
    warn: bool = False

    def as_json(self) -> dict:
        d = asdict(self)
        if not self.warn:
            del d["warn"]
        return d


def server_port() -> int:
    try:
        return int(os.environ.get("GEUMUL_PORT") or DEFAULT_PORT)
    except ValueError:
        return DEFAULT_PORT


def skill_source() -> Path:
    """The skill folder agents should link to: through ``current`` for an install, this copy's otherwise."""
    if (read_install() or {}).get("method") == "standalone":
        return current_link() / "skills" / "geumul"
    return skill_dir()


def running_server(port: int, timeout: float = 0.5) -> dict | None:
    """A geumul server's /api/health on this port, or None."""
    try:
        with urllib.request.urlopen(f"http://127.0.0.1:{port}/api/health", timeout=timeout) as res:
            body = json.loads(res.read())
    except (OSError, ValueError):
        return None
    return body if isinstance(body, dict) and body.get("name") == "geumul" else None


# ── the checks ───────────────────────────────────────────────────────────────


def _check_install() -> list[Check]:
    checks: list[Check] = []
    method, root = this_install()
    info = read_install()
    where = {
        "dev": f"running from source at {short(root)}",
        "tarball": f"an unpacked release at {short(root)}",
    }.get(method, f"installed in {short(geumul_home())} ({method})")
    channel = (info or {}).get("channel")
    checks.append(
        Check(
            "geumul",
            True,
            f"{__version__}, {where}{f', {channel} channel' if channel and channel != 'stable' else ''}",
        )
    )
    if (info or {}).get("method") == "standalone":
        cur = current_version()
        if not cur or not current_link().exists():
            checks.append(
                Check(
                    "install",
                    False,
                    f"{short(current_link())} is missing or broken; run install.sh again",
                )
            )
        first = shutil.which("geumul")
        bin_ = shim_path().parent
        if not first:
            checks.append(
                Check(
                    "PATH",
                    True,
                    f'{short(bin_)} isn\'t on PATH; open a new terminal, or add: export PATH="{bin_}:$PATH"',
                    warn=True,
                )
            )
        elif Path(first).resolve() != shim_path().resolve():
            checks.append(
                Check(
                    "PATH",
                    True,
                    f"{short(first)} comes first on PATH, not {short(shim_path())}; remove it, or put {short(bin_)} earlier",
                    warn=True,
                )
            )
        else:
            checks.append(Check("PATH", True, f"geumul is {short(shim_path())} → {cur or '?'}"))
    return checks


def _check_skill() -> list[Check]:
    source = skill_source()
    states = skill_links(source)
    if not states:
        return [Check("skill", True, "no agent skill folders here (~/.claude)")]
    checks = []
    for s in states:
        if s.linked:
            checks.append(Check("skill", True, f"{s.agent}: {short(s.link)} → {short(source)}"))
        elif s.present and s.points is None:
            checks.append(
                Check(
                    "skill",
                    True,
                    f"{s.agent}: {short(s.link)} is a folder of its own, not Geumul's link; it may be out of date",
                    warn=True,
                )
            )
        else:
            was = f" ({short(s.link)} → {s.points})" if s.points else ""
            checks.append(
                Check(
                    "skill",
                    True,
                    f"{s.agent}: Geumul's skill isn't linked{was}; `geumul install` links it",
                    warn=True,
                )
            )
    return checks


def _check_python() -> Check:
    ok = sys.version_info >= (3, 12)
    return Check(
        "python",
        ok,
        f"{sys.version.split()[0]} (needs 3.12 or later)"
        + (", bundled" if getattr(sys, "frozen", False) else ""),
    )


def _check_web() -> Check:
    d = web_dir()
    built = (d / "index.html").is_file()
    return Check(
        "web app",
        built,
        f"built, in {d}" if built else "not built; run `npm run build` (a release has it built in)",
    )


def _check_browser() -> Check:
    try:
        b = try_launch()
    except NoBrowserError as e:
        found = candidates()
        lead = f"found {found[0]} but it didn't start" if found else "none found"
        return Check(
            "browser",
            False,
            f"{lead}; `geumul install` fetches one, or set GEUMUL_CHROMIUM ({str(e)[:160]})",
        )
    except Exception as e:  # noqa: BLE001 - Playwright itself didn't start
        return Check(
            "browser",
            False,
            f"Playwright couldn't start: {str(e).splitlines()[0] if str(e) else type(e).__name__}",
        )
    label = (
        f"Playwright's {b.which}" if b.which in ("chromium-headless-shell", "chromium") else b.which
    )
    return Check("browser", True, f"{label} {b.version}, starts in {b.ms}ms")


def _check_blender() -> Check:
    chosen, setting, works = choose_blender()
    if setting and not works:
        using = f"; using Blender {chosen.version} at {short(chosen.path)}" if chosen else ""
        return Check(
            "Blender",
            True,
            f"tools.blender is {setting}, which doesn't run{using}; `geumul config set tools.blender <path>`",
            warn=True,
        )
    if not chosen:
        return Check(
            "Blender",
            True,
            "not found (optional: only final renders and modelling need it); `geumul install --blender`",
            warn=True,
        )
    return Check("Blender", True, f"{chosen.version} at {short(chosen.path)} ({chosen.source})")


def _check_server() -> Check:
    port = server_port()
    running = running_server(port)
    if not running:
        return Check("server", True, f"not running on port {port} (Geumul starts it when needed)")
    v = running.get("version")
    if v and v != __version__:
        return Check(
            "server",
            True,
            f"port {port} runs Geumul {v}, this is {__version__}; it restarts for the next command that writes",
            warn=True,
        )
    return Check("server", True, f"running on port {port}, {v or __version__}")


def _check_settings(project: Path | None) -> list[Check]:
    c = GeumulConfig.load(project)
    checks = [
        Check("settings", True, "; ".join(c.problems), warn=True)
        if c.problems
        else Check("settings", True, "config.toml reads (`geumul config --sources`)")
    ]
    home = geumul_home()
    try:
        home.mkdir(parents=True, exist_ok=True)
        writable = os.access(home, os.W_OK)
    except OSError:
        writable = False
    checks.append(
        Check("home", True, f"{short(home)} is writable")
        if writable
        else Check(
            "home",
            False,
            f"{short(home)} isn't writable. Geumul stores its settings and project list there",
        )
    )
    return checks


def _check_update() -> Check | None:
    try:
        last = json.loads((geumul_home() / "update-check.json").read_text())
    except (OSError, ValueError):
        return None  # never checked: no line
    have = current_version() or __version__
    latest = last.get("latest", "")
    if latest and latest != "nightly" and compare_versions(latest, have) > 0:
        return Check("update", True, f"{latest} is out (you have {have}): geumul update", warn=True)
    day = datetime.fromtimestamp(last.get("checkedAt", 0) / 1000, UTC).date().isoformat()
    return Check("update", True, f"{have} is the newest as of {day}")


def doctor_checks(project: Path | None) -> list[Check]:
    """Every check, in the order doctor prints them."""
    checks = [
        *_check_install(),
        *_check_skill(),
        _check_python(),
        _check_web(),
        _check_browser(),
        _check_blender(),
        _check_server(),
        *_check_settings(project),
    ]
    if u := _check_update():
        checks.append(u)
    return checks


def print_checks(checks: list[Check]) -> None:
    width = max(len(c.name) for c in checks)
    for c in checks:
        label = "FAIL" if not c.ok else "warn" if c.warn else "ok  "
        out(f"{label}  {c.name.ljust(width)}  {c.detail}")


@in_project()
@emits_json()
def doctor(ctx: typer.Context, project: Path | None = None) -> None:
    """Check this machine for what geumul needs.

    Prints the fix for each check that fails.
    """
    started = time.perf_counter()
    checks = doctor_checks(project)
    failed = sum(not c.ok for c in checks)
    warned = sum(c.ok and c.warn for c in checks)
    if ctx.obj.get("json"):
        out_json({"ok": failed == 0, "checks": [c.as_json() for c in checks]})
    else:
        print_checks(checks)
    timing(
        "doctor",
        started,
        # "all ok" only when nothing needs a look
        *([f"{failed} failed"] if failed else []),
        *([f"{warned} to look at"] if warned else []),
        *([] if failed or warned else ["all ok"]),
    )
    raise typer.Exit(CHECK if failed else OK)
