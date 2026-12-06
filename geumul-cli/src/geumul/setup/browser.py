# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""Finding a Chromium to drive, as the TypeScript ``src/render/browser.ts`` does.

Playwright pins one browser build per release and refuses others. That suits a
test suite and not a tool that runs on whatever the machine has, so a failed
launch falls through to any Chromium on disk. Order: GEUMUL_CHROMIUM,
Playwright's own headless shell, Playwright's Chromium, then the headless
shells and Chromiums in Playwright's cache (newest first), then a system one.
"""

from __future__ import annotations

import os
import subprocess
import sys
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Any


def browsers_dir() -> Path:
    if env := os.environ.get("PLAYWRIGHT_BROWSERS_PATH"):
        return Path(env)
    if sys.platform == "darwin":
        return Path.home() / "Library/Caches/ms-playwright"
    return Path.home() / ".cache/ms-playwright"


_INNER = {
    "chromium_headless_shell": {
        "linux": [
            "chrome-headless-shell-linux64/chrome-headless-shell",
            "chrome-linux/headless_shell",
        ],
        "darwin": [
            "chrome-headless-shell-mac-arm64/chrome-headless-shell",
            "chrome-headless-shell-mac-x64/chrome-headless-shell",
            "chrome-mac/headless_shell",
        ],
    },
    "chromium": {
        "linux": ["chrome-linux64/chrome", "chrome-linux/chrome"],
        "darwin": [
            "chrome-mac-arm64/Chromium.app/Contents/MacOS/Chromium",
            "chrome-mac/Chromium.app/Contents/MacOS/Chromium",
        ],
    },
}
_SYSTEM = {
    "darwin": [
        "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
        "/Applications/Chromium.app/Contents/MacOS/Chromium",
    ],
    "linux": ["/usr/bin/chromium", "/usr/bin/chromium-browser", "/usr/bin/google-chrome"],
}
#: WebGL with no GPU: ANGLE on SwiftShader, Chromium's software GL (what CI has too).
ARGS = (
    []
    if sys.platform == "darwin"
    else ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"]
)


def _cached(prefix: str) -> list[str]:
    d = browsers_dir()
    if not d.is_dir():
        return []
    inner = _INNER[prefix].get(sys.platform, [])
    dirs = sorted(
        (x for x in d.iterdir() if x.name.startswith(f"{prefix}-")),
        key=lambda x: (
            -int(x.name.rsplit("-", 1)[-1] or 0) if x.name.rsplit("-", 1)[-1].isdigit() else 0
        ),
    )
    return [str(x / i) for x in dirs for i in inner if (x / i).exists()]


def candidates() -> list[str]:
    """Browsers on disk, best first."""
    found = [
        os.environ.get("GEUMUL_CHROMIUM"),
        *_cached("chromium_headless_shell"),
        *_cached("chromium"),
        *_SYSTEM.get(sys.platform, []),
    ]
    return [p for p in found if p and Path(p).exists()]


@dataclass
class Launched:
    which: str
    version: str
    ms: int


class NoBrowserError(Exception):
    pass


def try_launch() -> Launched:
    """Starts a browser and closes it again: the first that starts, or NoBrowserError with why each didn't."""
    from playwright.sync_api import sync_playwright

    t0 = time.perf_counter()
    _same_browsers_as_install()
    errors: list[str] = []
    with sync_playwright() as pw:
        for which, opts in _tries():
            try:
                browser = pw.chromium.launch(
                    args=ARGS,
                    handle_sigint=False,
                    handle_sigterm=False,
                    handle_sighup=False,
                    **opts,
                )
            except Exception as e:  # noqa: BLE001 - every failure is a reason to try the next
                errors.append(f"{which}: {str(e).splitlines()[0] if str(e) else type(e).__name__}")
                continue
            version = browser.version
            browser.close()
            return Launched(which, version, round((time.perf_counter() - t0) * 1000))
    raise NoBrowserError("; ".join(errors) or "no browser found")


def _same_browsers_as_install() -> None:
    """Frozen, playwright-python looks for browsers inside the package
    (PLAYWRIGHT_BROWSERS_PATH=0, unless it's set), and geumul bundles none:
    `geumul install` puts them in the user's cache. Point the launch there too."""
    if getattr(sys, "frozen", False) and "PLAYWRIGHT_BROWSERS_PATH" not in os.environ:
        os.environ["PLAYWRIGHT_BROWSERS_PATH"] = str(browsers_dir())


def _tries() -> list[tuple[str, dict[str, Any]]]:
    env = os.environ.get("GEUMUL_CHROMIUM")
    return [
        *([(env, {"executable_path": env})] if env else []),
        ("chromium-headless-shell", {}),
        ("chromium", {"channel": "chromium"}),
        *[(p, {"executable_path": p}) for p in candidates() if p != env],
    ]


async def launch_chromium(chromium: Any) -> tuple[Any, str]:
    """(browser, which) from Playwright's async ``chromium``: the first that
    starts, or NoBrowserError saying how to get one. The server handles signals
    itself (closing the browser on the way out), so Playwright's are off."""
    _same_browsers_as_install()
    errors: list[str] = []
    for which, opts in _tries():
        try:
            browser = await chromium.launch(
                args=ARGS, handle_sigint=False, handle_sigterm=False, handle_sighup=False, **opts
            )
        except Exception as e:  # noqa: BLE001 - every failure is a reason to try the next
            errors.append(f"{which}: {str(e).splitlines()[0] if str(e) else type(e).__name__}")
            continue
        return browser, which
    raise NoBrowserError(
        f"no headless browser to render with (tried {len(errors)}); `geumul install` fetches one, "
        "or point GEUMUL_CHROMIUM at a Chromium"
    )


def driver() -> tuple[str, str]:
    """Playwright's own Node and CLI script (they ship inside the playwright package)."""
    from playwright._impl._driver import compute_driver_executable

    node, cli = compute_driver_executable()
    return node, cli


def install_headless_shell() -> int:
    """Downloads Playwright's headless shell into its shared cache, its progress on stderr; the exit code."""
    from playwright._impl._driver import get_driver_env

    node, cli = driver()
    return subprocess.run(
        [node, cli, "install", "chromium-headless-shell"], stdout=sys.stderr, env=get_driver_env()
    ).returncode


def install_deps_command() -> str:
    """The command that installs the system libraries Chromium needs on Linux (needs sudo, so it's printed)."""
    node, cli = driver()
    return f"sudo {node} {cli} install-deps chromium-headless-shell"
