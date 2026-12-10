# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Mycelium Contributors
# Copyright 2026 Julia Valenti
#
# From mycelium-cli's `mycelium upgrade` (commands/install.py): the latest
# version from GitHub's /releases/latest redirect, `--check` exiting 1 when
# there's a newer one, `--version` to pin (or go back). geumul's: the download
# is checked against checksums.txt (Mycelium's isn't), the new version is tried
# before it is made current, `--rollback`, channels, refusing installs it
# doesn't own, and the once-a-day notice Mycelium doesn't have.

"""`geumul update`: a newer release, downloaded, checked against checksums.txt,
unpacked beside the one in use, tried, and only then made current, by one
rename. The version it replaced is kept for ``--rollback``; older ones go.

And the daily notice: at most once a day, after a command on a terminal and
never with ``--json``, one stderr line when a newer release is out.
"""

from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
import tarfile
import tempfile
import time
from pathlib import Path

import typer

from geumul import __version__
from geumul.cli_options import emits_json
from geumul.config import GeumulConfig
from geumul.exceptions import UsageError
from geumul.home import geumul_home
from geumul.output import CHECK, OK, note, out_json, timing
from geumul.setup.layout import (
    VERSION_NAME,
    compare_versions,
    current_version,
    read_install,
    shim_path,
    swap_current,
    version_dir,
    versions_dir,
    write_install,
    write_shim,
)
from geumul.setup.release import (
    ReleaseError,
    fetch_verified,
    host_target,
    latest_release,
    release_base,
    tag_of,
)

DAY_MS = 24 * 60 * 60 * 1000


def _check_path() -> Path:
    return geumul_home() / "update-check.json"


def _now_ms() -> int:
    return int(time.time() * 1000)


def write_check(latest: str, channel: str, at: int | None = None) -> None:
    try:
        geumul_home().mkdir(parents=True, exist_ok=True)
        _check_path().write_text(
            json.dumps({"checkedAt": at or _now_ms(), "latest": latest, "channel": channel}) + "\n"
        )
    except OSError:
        pass  # a read-only home: the notice just comes back tomorrow


def read_check() -> dict | None:
    try:
        return json.loads(_check_path().read_text())
    except (OSError, ValueError):
        return None


def refusal(info: dict | None) -> str | None:
    """Why this install can't update itself, or None when it can."""
    method = (info or {}).get("method")
    if method == "standalone":
        return (
            None
            if current_version()
            else f"{geumul_home()}/current is missing; reinstall with install.sh"
        )
    if method == "pip":
        return "this Geumul came from pip: pip install -U geumul"
    if method == "desktop":
        return "this Geumul is the desktop app's: use its Check for Updates…"
    what = "running from source: git pull" if method == "dev" else "not an install.sh install"
    return (
        f"there's no Geumul installed in {geumul_home()} (this is {what}); install with install.sh"
    )


def _channel(flag: str | None, info: dict | None) -> str:
    c = (
        flag
        or (info or {}).get("channel")
        or GeumulConfig.load().value("update.channel")
        or "stable"
    )
    if c not in ("stable", "nightly"):
        raise UsageError(f'--channel is stable or nightly, not "{c}"')
    return c


def try_version(root: Path, version: str) -> str | None:
    """Runs a version's own geumul: it must say its version and give doctor's JSON. None if it does."""
    exe = root / "geumul"
    try:
        v = subprocess.run([str(exe), "--version"], capture_output=True, text=True, timeout=60)
    except (OSError, subprocess.TimeoutExpired) as e:
        return f"{exe} --version didn't run: {e}"
    if v.returncode != 0:
        tail = (v.stderr or "").strip().splitlines()[-1:] or [""]
        return f"{exe} --version failed ({v.returncode}): {tail[0]}"
    if version != "nightly" and v.stdout.strip() != version:
        return f"{exe} says it is {v.stdout.strip()}, not {version}"
    try:
        d = subprocess.run(
            [str(exe), "doctor", "--json"], capture_output=True, text=True, timeout=120
        )
        json.loads(d.stdout)
    except (OSError, subprocess.TimeoutExpired, ValueError):
        return f"{exe} doctor --json gave no JSON"
    return None


def _prune(keep: set[str | None]) -> list[str]:
    removed = []
    for d in sorted(versions_dir().iterdir()):
        if d.name in keep or d.name.startswith("."):
            continue
        shutil.rmtree(d, ignore_errors=True)
        removed.append(d.name)
    return removed


@emits_json()
def update(
    ctx: typer.Context,
    check: bool = typer.Option(
        False, "--check", help="Only say whether there's a newer release (exit 1 when there is)."
    ),
    version: str | None = typer.Option(
        None, "--version", help="Install this version (newer or older) instead of the latest."
    ),
    channel: str | None = typer.Option(None, "--channel", help="stable (the default) or nightly."),
    rollback: bool = typer.Option(False, "--rollback", help="Go back to the version before."),
) -> None:
    """Update Geumul to the newest release."""
    started = time.perf_counter()

    info = read_install()
    current = current_version()

    if rollback:
        if version or check or channel:
            raise UsageError("--rollback goes alone")
        if why := refusal(info):
            raise UsageError(why)
        assert info is not None  # refusal() said it is an install
        back = info.get("previous")
        if not back or not version_dir(back).is_dir():
            raise UsageError(f"there's no earlier version installed to go back to, only {current}")
        swap_current(back)
        write_install({**info, "version": back, "previous": current})
        out_json({"version": back, "previous": current, "rolledBack": True})
        timing("update --rollback", started, f"{current} → {back}")
        raise typer.Exit(OK)

    chan = _channel(channel, info)
    pinned = version.removeprefix("v") if version else None
    if pinned is not None and not VERSION_NAME.fullmatch(pinned):
        raise UsageError(f'--version is a version such as 0.2.0, not "{version}"')

    if check:  # needs no install of its own: a checkout can ask too
        latest = pinned or latest_release(chan)
        write_check(latest, chan)
        have = current or __version__
        newer = latest == "nightly" or compare_versions(latest, have) > 0
        # where it asked: GEUMUL_DOWNLOAD_BASE when set, else the default releases
        out_json(
            {
                "latest": latest,
                "current": have,
                "channel": chan,
                "update": newer,
                "source": release_base(),
            }
        )
        timing("update --check", started, f"latest {latest}", release_base())
        raise typer.Exit(CHECK if newer else OK)

    if why := refusal(info):
        raise UsageError(why)
    assert info is not None
    target = host_target()
    wanted = pinned or latest_release(chan)
    if wanted == current:
        out_json(
            {"version": wanted, "previous": info.get("previous"), "channel": chan, "updated": False}
        )
        timing("update", started, f"{wanted} is current already")
        raise typer.Exit(OK)

    # Everything happens in versions/.staging-*, on the same disk, so the last step is a rename.
    versions_dir().mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=versions_dir(), prefix=".staging-") as staging_s:
        staging = Path(staging_s)
        tarball = staging / "release.tar.gz"
        fetch_verified(tag_of(wanted), target, tarball)
        unpacked = staging / "unpacked"
        unpacked.mkdir()
        try:
            with tarfile.open(tarball, "r:gz") as tar:
                tar.extractall(unpacked, filter="tar")
        except (tarfile.TarError, OSError) as e:
            raise ReleaseError(f"couldn't unpack the {tag_of(wanted)} tarball: {e}") from None
        root = unpacked / "geumul"
        try:
            real = (root / "VERSION").read_text().strip()
        except OSError:
            raise ReleaseError(
                "the release has no geumul/VERSION; it isn't a Geumul release"
            ) from None
        if not VERSION_NAME.fullmatch(real) or (wanted != "nightly" and real != wanted):
            raise ReleaseError(f"the {tag_of(wanted)} tarball says it is {real}")
        if real == current:
            out_json(
                {
                    "version": real,
                    "previous": info.get("previous"),
                    "channel": chan,
                    "updated": False,
                }
            )
            timing("update", started, f"{real} is current already")
            raise typer.Exit(OK)
        if problem := try_version(root, real):
            raise ReleaseError(
                f"{real} didn't start, so it isn't installed and {current} stays: {problem}"
            )

        shutil.rmtree(version_dir(real), ignore_errors=True)
        root.replace(version_dir(real))
    swap_current(real)
    write_shim()
    # Once more through the shim, as a user would run it; if that fails, back it goes.
    after = subprocess.run(
        [str(shim_path()), "--version"], capture_output=True, text=True, timeout=60
    )
    if after.returncode != 0 or after.stdout.strip() != real:
        if current:
            swap_current(current)
        shutil.rmtree(version_dir(real), ignore_errors=True)
        raise ReleaseError(f"{real} didn't run once current, so {current} is current again")
    write_install({**info, "version": real, "previous": current, "channel": chan})
    removed = _prune({real, current})
    write_check(real, chan)
    out_json(
        {"version": real, "previous": current, "channel": chan, "updated": True, "removed": removed}
    )
    timing(
        "update",
        started,
        f"{current} → {real}",
        chan,
        *([f"removed {', '.join(removed)}"] if removed else []),
    )
    raise typer.Exit(OK)


def notice_after(
    argv: list[str], code: int, *, tty: bool | None = None, now: int | None = None, refresh=None
) -> None:  # noqa: ARG001
    """The daily notice, after a command. It prints from the last check only (no
    network on the way out), and when that is a day old it starts
    ``geumul update --check`` in the background to refresh it for next time."""
    try:
        tty = sys.stderr.isatty() if tty is None else tty
        command = argv[0] if argv else ""
        if not tty or "--json" in argv or os.environ.get("GEUMUL_NO_UPDATE_CHECK"):
            return
        if not command or command.startswith("-") or command in ("update", "uninstall", "app"):
            return
        if (read_install() or {}).get("method") != "standalone":
            return
        if GeumulConfig.load().value("update.check") is False:
            return
        now = now or _now_ms()
        last = read_check()
        have = current_version() or __version__
        if (
            last
            and last.get("latest") not in (None, "nightly")
            and compare_versions(last["latest"], have) > 0
        ):
            note(f"{last['latest']} is out (you have {have}): geumul update")
        if not last or now - int(last.get("checkedAt", 0)) > DAY_MS:
            # Record the attempt first, so a machine offline isn't asked on every command.
            write_check(
                (last or {}).get("latest") or have, (last or {}).get("channel") or "stable", now
            )
            (refresh or _refresh_in_background)()
    except Exception:  # noqa: BLE001 - the notice never gets in the way of a command
        pass


def _refresh_in_background() -> None:
    cmd = [sys.executable] if getattr(sys, "frozen", False) else [sys.executable, "-m", "geumul"]
    subprocess.Popen(
        [*cmd, "update", "--check", "--json"],
        stdin=subprocess.DEVNULL,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        start_new_session=True,
    )
