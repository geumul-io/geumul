# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""The pieces install, update and doctor share: versions, checksums, the skill
link and finding Blender."""

from __future__ import annotations

import os
from pathlib import Path

import pytest

from geumul.setup import blender
from geumul.setup.layout import compare_versions
from geumul.setup.release import parse_checksums, tag_of
from geumul.setup.skill import link_skill, skill_links, unlink_skill


@pytest.mark.parametrize(
    ("a", "b", "want"),
    [("0.2.0", "0.1.9", 1), ("0.10.0", "0.9.0", 1), ("1.0.0", "1.0.0", 0), ("1.0.0-rc.1", "1.0.0", -1),
     ("1.0.0-rc.2", "1.0.0-rc.10", -1), ("v1.2", "1.2.0", 0)],
)  # fmt: skip
def test_versions_compare_as_numbers(a: str, b: str, want: int) -> None:
    assert compare_versions(a, b) == want
    assert compare_versions(b, a) == -want


def test_checksums_read_sha256sums_format() -> None:
    h = "a" * 64
    assert parse_checksums(
        f"{h}  geumul-linux-x64.tar.gz\n{'B' * 64} *dist/geumul-darwin-arm64.tar.gz\njunk\n"
    ) == {
        "geumul-linux-x64.tar.gz": h,
        "geumul-darwin-arm64.tar.gz": "b" * 64,
    }
    assert tag_of("0.2.0") == tag_of("v0.2.0") == "v0.2.0"


def _skill(tmp_path: Path) -> Path:
    s = tmp_path / "release/skills/geumul"
    s.mkdir(parents=True)
    (s / "SKILL.md").write_text("# geumul\n")
    return s


def test_the_skill_is_linked_only_for_agents_that_are_here(tmp_path: Path, home: Path) -> None:
    source = _skill(tmp_path)
    assert link_skill(source, home) == []  # no ~/.claude
    (home / ".claude").mkdir()
    [r] = link_skill(source, home)
    assert r.status == "done"
    assert os.readlink(home / ".claude/skills/geumul") == str(source)
    assert link_skill(source, home)[0].status == "ok"  # again: nothing to do
    assert skill_links(source, home)[0].linked
    assert unlink_skill(source, home) == [home / ".claude/skills/geumul"]
    assert not (home / ".claude/skills/geumul").is_symlink()


def test_a_real_skill_folder_is_never_replaced(tmp_path: Path, home: Path) -> None:
    own = home / ".claude/skills/geumul"
    own.mkdir(parents=True)
    (own / "SKILL.md").write_text("mine\n")
    [r] = link_skill(_skill(tmp_path), home)
    assert r.status == "skipped"
    assert (own / "SKILL.md").read_text() == "mine\n"


def test_the_link_never_leads_out_of_home(tmp_path: Path, home: Path) -> None:
    outside = tmp_path / "elsewhere"
    outside.mkdir()
    (home / ".claude").mkdir()
    (home / ".claude/skills").symlink_to(outside)
    [r] = link_skill(_skill(tmp_path), home)
    assert r.status == "skipped"
    assert list(outside.iterdir()) == []


def _fake_blender(path: Path, version: str) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(f"#!/bin/sh\necho 'Blender {version}'\n")
    path.chmod(0o755)
    return path


def test_the_newest_blender_wins_unless_the_settings_name_one(
    tmp_path: Path, home: Path, monkeypatch
) -> None:
    monkeypatch.setenv("PATH", str(tmp_path / "bin"))
    _fake_blender(tmp_path / "bin/blender", "4.2.3")
    newest = _fake_blender(home / "opt/blender-5.0.1/blender", "5.0.1")
    _fake_blender(home / ".geumul/tools/blender-4.5.17/blender", "4.5.17")
    chosen, setting, works = blender.choose_blender()
    assert chosen is not None and (chosen.path, chosen.version, chosen.source) == (
        str(newest),
        "5.0.1",
        "~/opt",
    )
    assert {b.source for b in blender.find_blenders()} == {"PATH", "~/opt", "geumul install"}

    (home / ".geumul/config.toml").write_text(f'[tools]\nblender = "{tmp_path}/bin/blender"\n')
    chosen, setting, works = blender.choose_blender()
    assert chosen is not None and (chosen.version, chosen.source, works) == (
        "4.2.3",
        "settings",
        True,
    )

    (home / ".geumul/config.toml").write_text('[tools]\nblender = "/nowhere/blender"\n')
    chosen, setting, works = blender.choose_blender()
    assert chosen is not None and (chosen.version, setting, works) == (
        "5.0.1",
        "/nowhere/blender",
        False,
    )
