# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""`geumul update` against a release server on 127.0.0.1 that answers the way
GitHub does (scripts/serve_release.py), with releases whose `geumul` is a
small script: the download, the checksum, trying it, the swap, rollback."""

from __future__ import annotations

import json
import os
from collections.abc import Iterator
from pathlib import Path

import pytest

from conftest import Run
from geumul import output
from geumul.commands import update as update_cmd
from release_fakes import program, publish, serve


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
    (v / "geumul").write_bytes(program("0.1.0"))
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
        # where it asked: the releases GEUMUL_DOWNLOAD_BASE points at
        "source": os.environ["GEUMUL_DOWNLOAD_BASE"].rstrip("/"),
    }


def test_update_then_rollback(geumul: Run, releases: Path, installed: Path) -> None:
    publish(releases, "0.1.1")
    code, out, err = geumul("update", "--json")
    assert code == 0, err
    assert json.loads(out) == {
        "version": "0.1.1",
        "previous": "0.1.0",
        "channel": "stable",
        "updated": True,
        "removed": [],
    }
    assert os.readlink(installed / "current") == "versions/0.1.1"
    assert f'exec "{installed}/current/geumul"' in (installed / "bin/geumul").read_text()
    assert json.loads((installed / "install.json").read_text())["previous"] == "0.1.0"

    got = json.loads(geumul("update")[1])
    assert (got["version"], got["updated"]) == ("0.1.1", False)  # current already
    code, out, _ = geumul("update", "--rollback")
    assert (code, json.loads(out)["version"]) == (0, "0.1.0")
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
    got = json.loads(out)
    assert (code, got["version"], got["updated"]) == (0, "0.0.9", True)
    assert geumul("update", "--version", "../x")[0] == 2


def test_a_release_whose_checksums_do_not_name_it_changes_nothing(
    geumul: Run, releases: Path, installed: Path
) -> None:
    publish(releases, "0.1.1", no_entry=True)
    code, _, err = geumul("update")
    assert code == 3
    assert "checksums.txt for v0.1.1 has no entry for geumul-" in err
    assert os.readlink(installed / "current") == "versions/0.1.0"


def test_rollback_goes_back_and_forward_again(geumul: Run, releases: Path, installed: Path) -> None:
    code, _, err = geumul("update", "--rollback")
    assert code == 2 and "no earlier version" in err
    publish(releases, "0.1.1")
    geumul("update")
    assert json.loads(geumul("update", "--rollback")[1])["version"] == "0.1.0"
    assert json.loads(geumul("update", "--rollback")[1])["version"] == "0.1.1"
    assert os.readlink(installed / "current") == "versions/0.1.1"
    assert geumul("update", "--rollback", "--check")[0] == 2


def test_the_daily_notice(
    installed: Path, capsys: pytest.CaptureFixture[str], monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.delenv("GEUMUL_NO_UPDATE_CHECK")
    refreshed: list[int] = []
    now = 1_800_000_000_000
    (installed / "update-check.json").write_text(
        json.dumps({"checkedAt": now - 1000, "latest": "0.2.0", "channel": "stable"})
    )
    output.begin("doctor")
    update_cmd.notice_after(["doctor"], 0, tty=True, now=now, refresh=lambda: refreshed.append(1))
    assert output.answer(output.OK)["notes"] == ["0.2.0 is out (you have 0.1.0): geumul update"]
    assert refreshed == []
    for argv, tty in ((["doctor", "--json"], True), (["doctor"], False), (["update"], True)):
        output.begin(argv[0])
        update_cmd.notice_after(argv, 0, tty=tty, now=now, refresh=lambda: refreshed.append(1))
        assert output.answer(output.OK)["notes"] == []
    assert capsys.readouterr().err == ""  # the notice is in the answer, not on stderr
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
