# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""install.sh, run as a user would (bash, curl, tar, nothing of this machine's
in its environment), against fake releases served the way GitHub serves them.
#27's install.sh cases, ported."""

from __future__ import annotations

import json
import os
import subprocess
from collections.abc import Iterator
from pathlib import Path

import pytest

from release_fakes import ASSET, publish, serve

INSTALL_SH = Path(__file__).resolve().parents[2] / "install.sh"


@pytest.fixture
def releases(tmp_path: Path) -> Iterator[tuple[Path, str]]:
    root = tmp_path / "releases"
    root.mkdir()
    server, base = serve(root)
    yield root, base
    server.shutdown()


@pytest.fixture
def install_sh(home: Path, releases: tuple[Path, str]):
    _, base = releases

    def run(*args: str) -> subprocess.CompletedProcess[str]:
        env = {
            "HOME": str(home),
            "PATH": "/usr/local/bin:/usr/bin:/bin",
            "SHELL": "/bin/bash",
            "GEUMUL_DOWNLOAD_BASE": base,
        }
        return subprocess.run(
            ["bash", str(INSTALL_SH), *args], env=env, capture_output=True, text=True, timeout=120
        )

    return run


def _ghome(home: Path) -> Path:
    return home / ".geumul"


def _path_lines(home: Path) -> list[str]:
    return [
        line for line in (home / ".bashrc").read_text().split("\n") if line.endswith("# geumul")
    ]


def test_installs_the_latest_release(install_sh, releases, home: Path) -> None:
    publish(releases[0], "0.1.0")
    r = install_sh("--yes")
    assert r.returncode == 0, r.stderr
    assert "Checksum verified" in r.stdout
    g = _ghome(home)
    assert os.readlink(g / "current") == "versions/0.1.0"
    assert (
        subprocess.run([g / "bin/geumul", "--version"], capture_output=True, text=True).stdout
        == "0.1.0\n"
    )
    assert json.loads((g / "install.json").read_text()) == {
        "method": "standalone",
        "version": "0.1.0",
        "channel": "stable",
    }
    assert _path_lines(home) == [f'export PATH="{g}/bin:$PATH" # geumul']
    assert "fake geumul install --yes" in r.stdout  # it went on to `geumul install --yes`


def test_running_it_again_is_the_upgrade(install_sh, releases, home: Path) -> None:
    publish(releases[0], "0.1.0")
    assert install_sh("--no-setup").returncode == 0
    assert install_sh("--no-setup").returncode == 0  # the same version again changes nothing
    publish(releases[0], "0.2.0")
    r = install_sh("--no-setup")
    assert r.returncode == 0, r.stderr
    assert "geumul 0.1.0 → 0.2.0" in r.stdout
    g = _ghome(home)
    assert os.readlink(g / "current") == "versions/0.2.0"
    assert json.loads((g / "install.json").read_text())["previous"] == "0.1.0"
    assert sorted(p.name for p in (g / "versions").iterdir()) == ["0.1.0", "0.2.0"]
    assert len(_path_lines(home)) == 1
    assert "fake geumul install" not in r.stdout


def test_two_versions_are_kept(install_sh, releases, home: Path) -> None:
    for v in ("0.1.0", "0.2.0", "0.3.0"):
        publish(releases[0], v)
        assert install_sh("--no-setup").returncode == 0
    assert sorted(p.name for p in (_ghome(home) / "versions").iterdir()) == ["0.2.0", "0.3.0"]


def test_a_pinned_version(install_sh, releases, home: Path) -> None:
    publish(releases[0], "0.1.0")
    publish(releases[0], "0.2.0")
    assert install_sh("--no-setup", "--version", "0.1.0").returncode == 0
    assert os.readlink(_ghome(home) / "current") == "versions/0.1.0"


def test_a_wrong_checksum_installs_nothing(install_sh, releases, home: Path) -> None:
    publish(releases[0], "0.1.0", bad_sum=True)
    r = install_sh("--no-setup")
    assert r.returncode != 0
    assert f"checksum mismatch for {ASSET}" in r.stderr
    assert not (_ghome(home) / "current").exists()
    assert not (home / ".bashrc").exists()


def test_checksums_that_do_not_name_the_tarball_leave_the_install_alone(
    install_sh, releases, home: Path
) -> None:
    publish(releases[0], "0.1.0")
    assert install_sh("--no-setup").returncode == 0
    publish(releases[0], "0.2.0", no_entry=True)
    r = install_sh("--no-setup")
    assert r.returncode != 0
    assert f"checksums.txt for v0.2.0 has no entry for {ASSET}" in r.stderr
    assert os.readlink(_ghome(home) / "current") == "versions/0.1.0"


def test_a_release_that_does_not_run_here_is_refused(install_sh, releases, home: Path) -> None:
    publish(releases[0], "0.1.0")
    assert install_sh("--no-setup").returncode == 0
    publish(releases[0], "0.2.0", broken=True)
    r = install_sh("--no-setup")
    assert r.returncode != 0
    assert os.readlink(_ghome(home) / "current") == "versions/0.1.0"
    assert not (_ghome(home) / "versions/0.2.0").exists()
