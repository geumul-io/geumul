# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Mycelium Contributors
# Copyright 2026 Julia Valenti
#
# The latest-release lookup follows mycelium-cli's commands/install.py
# (_get_latest_release_tag: GitHub's /releases/latest redirect, no API token).
# geumul's: every download is checked against the release's checksums.txt, which
# Mycelium's `upgrade` skips, and there is no fallback to any other registry.

"""Where releases come from, and getting one safely: the same rules install.sh
follows, so the two never disagree.

    GEUMUL_DOWNLOAD_BASE   default https://github.com/geumul-io/geumul/releases
      <base>/latest                   redirects to <base>/tag/v<newest stable>
      <base>/download/<tag>/<file>    geumul-<target>.tar.gz and checksums.txt

The nightly channel's tag is ``nightly`` (phase 3; nothing publishes it yet).
"""

from __future__ import annotations

import hashlib
import os
import platform
import re
import subprocess
import sys
import urllib.error
import urllib.request
from pathlib import Path
from urllib.parse import unquote

from geumul.exceptions import GeumulError

DEFAULT_BASE = "https://github.com/geumul-io/geumul/releases"
TARGETS = ("linux-x64", "linux-arm64", "darwin-arm64")
TIMEOUT_S = float(os.environ.get("GEUMUL_DOWNLOAD_TIMEOUT_S", "30"))
USER_AGENT = "geumul-cli"


class ReleaseError(GeumulError):
    """A release that couldn't be found, fetched or trusted (exit 3)."""


def release_base() -> str:
    return (os.environ.get("GEUMUL_DOWNLOAD_BASE") or DEFAULT_BASE).rstrip("/")


def host_target() -> str:
    """This machine's release target. On a Mac the hardware is asked: under Rosetta, Python says x86_64."""
    os_name = {"linux": "linux", "darwin": "darwin"}.get(sys.platform, sys.platform)
    machine = platform.machine().lower()
    arch = {"x86_64": "x64", "amd64": "x64", "arm64": "arm64", "aarch64": "arm64"}.get(
        machine, machine
    )
    if os_name == "darwin" and arch == "x64":
        try:
            out = subprocess.run(
                ["sysctl", "-n", "hw.optional.arm64"], capture_output=True, text=True, timeout=5
            )
            if out.stdout.strip() == "1":
                arch = "arm64"
        except OSError:
            pass  # an Intel Mac
    target = f"{os_name}-{arch}"
    if target not in TARGETS:
        raise ReleaseError(
            f"Geumul has no release for {target} yet (it builds {', '.join(TARGETS)})"
        )
    return target


def tag_of(version: str) -> str:
    return "nightly" if version == "nightly" else f"v{version.removeprefix('v')}"


def asset_name(target: str) -> str:
    return f"geumul-{target}.tar.gz"


def asset_url(tag: str, file: str) -> str:
    return f"{release_base()}/download/{tag}/{file}"


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args: object, **kwargs: object) -> None:  # noqa: ARG002
        return None


def latest_release(channel: str = "stable", timeout: float = TIMEOUT_S) -> str:
    """The newest release on a channel: the version /latest redirects to, or ``nightly``."""
    if channel == "nightly":
        return "nightly"
    url = f"{release_base()}/latest"
    opener = urllib.request.build_opener(_NoRedirect)
    request = urllib.request.Request(url, method="HEAD", headers={"User-Agent": USER_AGENT})
    try:
        with opener.open(request, timeout=timeout) as res:
            status, where = res.status, res.headers.get("Location", "")
    except urllib.error.HTTPError as e:
        status, where = e.code, e.headers.get("Location", "") if e.headers else ""
    except (urllib.error.URLError, OSError) as e:
        raise ReleaseError(f"couldn't reach {release_base()}: {getattr(e, 'reason', e)}") from None
    m = re.search(r"/tag/v?([^/?#]+)$", where or "")
    if not (300 <= status < 400) or not m:
        raise ReleaseError(
            f"{url} named no release (HTTP {status}{f', to {where}' if where else ''})"
        )
    return unquote(m.group(1))


def download(url: str, file: Path) -> str:
    """Fetches ``url`` into ``file``, returning its SHA-256. A failed download leaves no file."""
    digest = hashlib.sha256()
    request = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    try:
        with (
            urllib.request.urlopen(request, timeout=max(TIMEOUT_S, 600)) as res,
            open(file, "wb") as f,
        ):
            while chunk := res.read(1 << 20):
                digest.update(chunk)
                f.write(chunk)
    except (urllib.error.URLError, OSError) as e:
        file.unlink(missing_ok=True)
        detail = (
            f"HTTP {e.code}"
            if isinstance(e, urllib.error.HTTPError)
            else str(getattr(e, "reason", e))
        )
        raise ReleaseError(f"couldn't download {url}: {detail}") from None
    return digest.hexdigest()


def parse_checksums(text: str) -> dict[str, str]:
    """checksums.txt (sha256sum's format) as file name -> hash."""
    sums: dict[str, str] = {}
    for line in text.splitlines():
        m = re.match(r"^([0-9a-fA-F]{64})\s+\*?(.+?)\s*$", line)
        if m:
            sums[m.group(2).rsplit("/", 1)[-1]] = m.group(1).lower()
    return sums


def release_checksums(tag: str) -> dict[str, str]:
    request = urllib.request.Request(
        asset_url(tag, "checksums.txt"), headers={"User-Agent": USER_AGENT}
    )
    try:
        with urllib.request.urlopen(request, timeout=TIMEOUT_S) as res:
            return parse_checksums(res.read().decode("utf-8", "replace"))
    except urllib.error.HTTPError as e:
        raise ReleaseError(
            f"couldn't download checksums.txt for {tag} (HTTP {e.code}), so nothing can be verified; nothing was changed"
        ) from None
    except (urllib.error.URLError, OSError) as e:
        raise ReleaseError(
            f"couldn't download checksums.txt for {tag}: {getattr(e, 'reason', e)}"
        ) from None


def fetch_verified(tag: str, target: str, file: Path) -> None:
    """Downloads a release's tarball for ``target`` to ``file``, checked against its checksums.txt."""
    sums = release_checksums(tag)
    name = asset_name(target)
    expected = sums.get(name)
    if not expected:
        raise ReleaseError(f"checksums.txt for {tag} has no entry for {name}; nothing was changed")
    actual = download(asset_url(tag, name), file)
    if actual != expected:
        file.unlink(missing_ok=True)
        raise ReleaseError(
            f"checksum mismatch for {name} (expected {expected}, got {actual}); nothing was changed"
        )
