# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""`geumul update` against a release server on 127.0.0.1 that answers the way
GitHub does (scripts/serve_release.py), with releases whose `geumul` is a
small script: the download, the checksum, trying it, the swap, rollback."""

from __future__ import annotations

import hashlib
import io
import json
import os
import sys
import tarfile
from collections.abc import Iterator
from pathlib import Path

import pytest

from conftest import Run

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "scripts"))
from serve_release import serve  # noqa: E402

from geumul.commands import update as update_cmd  # noqa: E402
from geumul.setup.release import asset_name, host_target  # noqa: E402

TARGET = host_target()


def _program(version: str, *, broken: bool = False) -> bytes:
    if broken:
        return b"#!/bin/sh\nexit 7\n"
    return f'#!/bin/sh\ncase "$1" in --version) echo {version} ;; doctor) echo "{{}}" ;; esac\n'.encode()


def publish(releases: Path, version: str, *, broken: bool = False, bad_sum: bool = False) -> None:
    buf = io.BytesIO()
    with tarfile.open(fileobj=buf, mode="w:gz") as tar:
        for name, data, mode in (
            ("geumul/geumul", _program(version, broken=broken), 0o755),
            ("geumul/VERSION", f"{version}\n".encode(), 0o644),
            ("geumul/skills/geumul/SKILL.md", b"# geumul\n", 0o644),
        ):
            info = tarfile.TarInfo(name)
            info.size, info.mode = len(data), mode
            tar.addfile(info, io.BytesIO(data))
    d = releases / f"v{version}"
    d.mkdir(parents=True)
    (d / asset_name(TARGET)).write_bytes(buf.getvalue())
    digest = "0" * 64 if bad_sum else hashlib.sha256(buf.getvalue()).hexdigest()
    (d / "checksums.txt").write_text(f"{digest}  {asset_name(TARGET)}\n")


@pytest.fixture
def releases(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[Path]:
    root = tmp_path / "releases"
    root.mkdir()
    server, base = serve(root)
    monkeypatch.setenv("GEUMUL_DOWNLOAD_BASE", base)
    yield root
    server.shutdown()


@pytest.fixture
def installed(home: Path) -> Path:
    """An install.sh install of 0.1.0 (by hand: what install.sh leaves)."""
    g = home / ".geumul"
    v = g / "versions/0.1.0"
    (v / "skills/geumul").mkdir(parents=True)
    (v / "geumul").write_bytes(_program("0.1.0"))
    (v / "geumul").chmod(0o755)
    (v / "VERSION").write_text("0.1.0\n")
    (g / "current").symlink_to("versions/0.1.0")
    (g / "install.json").write_text(
        json.dumps({"method": "standalone", "version": "0.1.0", "channel": "stable"})
    )
    return g


def test_check_says_a_newer_release_is_out_and_exits_1(
    geumul: Run, releases: Path, installed: Path
) -> None:
    publish(releases, "0.1.1")
    code, out, _ = geumul("update", "--check", "--json")
    assert code == 1
    assert json.loads(out) == {
        "latest": "0.1.1",
        "current": "0.1.0",
        "channel": "stable",
        "update": True,
    }


def test_update_then_rollback(geumul: Run, releases: Path, installed: Path) -> None:
    publish(releases, "0.1.1")
    code, out, err = geumul("update", "--json")
    assert code == 0, err
    assert json.loads(out) == {
        "version": "0.1.1",
        "previous": "0.1.0",
        "updated": True,
        "removed": [],
    }
    assert os.readlink(installed / "current") == "versions/0.1.1"
    assert f'exec "{installed}/current/geumul"' in (installed / "bin/geumul").read_text()
    assert json.loads((installed / "install.json").read_text())["previous"] == "0.1.0"

    assert geumul("update")[1] == "0.1.1\n"  # current already
    code, out, _ = geumul("update", "--rollback")
    assert (code, out) == (0, "0.1.0\n")
    assert os.readlink(installed / "current") == "versions/0.1.0"


def test_two_versions_are_kept(geumul: Run, releases: Path, installed: Path) -> None:
    publish(releases, "0.1.1")
    geumul("update")
    publish(releases, "0.2.0")
    code, out, _ = geumul("update", "--json")
    assert json.loads(out)["removed"] == ["0.1.0"]
    assert sorted(p.name for p in (installed / "versions").iterdir()) == ["0.1.1", "0.2.0"]


def test_a_wrong_checksum_changes_nothing(geumul: Run, releases: Path, installed: Path) -> None:
    publish(releases, "0.1.1", bad_sum=True)
    code, out, err = geumul("update")
    assert (code, out) == (3, "")
    assert "checksum mismatch" in err
    assert os.readlink(installed / "current") == "versions/0.1.0"
    assert sorted(p.name for p in (installed / "versions").iterdir()) == ["0.1.0"]


def test_a_release_that_does_not_start_is_not_installed(
    geumul: Run, releases: Path, installed: Path
) -> None:
    publish(releases, "0.1.1", broken=True)
    code, _, err = geumul("update")
    assert code == 3
    assert "0.1.1 didn't start" in err
    assert os.readlink(installed / "current") == "versions/0.1.0"


def test_a_pinned_older_version(geumul: Run, releases: Path, installed: Path) -> None:
    publish(releases, "0.1.1")
    publish(releases, "0.0.9")
    code, out, _ = geumul("update", "--version", "0.0.9")
    assert (code, out) == (0, "0.0.9\n")
    assert geumul("update", "--version", "../x")[0] == 2


def test_the_daily_notice(
    installed: Path, capsys: pytest.CaptureFixture[str], monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.delenv("GEUMUL_NO_UPDATE_CHECK")
    refreshed: list[int] = []
    now = 1_800_000_000_000
    (installed / "update-check.json").write_text(
        json.dumps({"checkedAt": now - 1000, "latest": "0.2.0", "channel": "stable"})
    )
    update_cmd.notice_after(["doctor"], 0, tty=True, now=now, refresh=lambda: refreshed.append(1))
    assert (
        capsys.readouterr().err == "[geumul] note: 0.2.0 is out (you have 0.1.0): geumul update\n"
    )
    assert refreshed == []
    for argv, tty in ((["doctor", "--json"], True), (["doctor"], False), (["update"], True)):
        update_cmd.notice_after(argv, 0, tty=tty, now=now, refresh=lambda: refreshed.append(1))
    assert capsys.readouterr().err == ""
    update_cmd.notice_after(
        ["doctor"],
        0,
        tty=True,
        now=now + 2 * update_cmd.DAY_MS,
        refresh=lambda: refreshed.append(1),
    )
    assert refreshed == [1]
    assert (
        json.loads((installed / "update-check.json").read_text())["checkedAt"]
        == now + 2 * update_cmd.DAY_MS
    )
