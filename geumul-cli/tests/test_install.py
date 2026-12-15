# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""`geumul install` and `geumul uninstall`: #27's cases, ported. The browser
step is left out (--no-browser); doctor covers starting one."""

from __future__ import annotations

import json
import os
from pathlib import Path

import pytest

from conftest import Run
from release_fakes import program


def _fake_blender(path: Path, version: str) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(f"#!/bin/sh\necho 'Blender {version}'\n")
    path.chmod(0o755)
    return path


@pytest.fixture
def blender_on_path(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    b = _fake_blender(tmp_path / "bin/blender", "4.5.3")
    monkeypatch.setenv("PATH", f"{tmp_path / 'bin'}:/usr/bin:/bin")
    return b


def test_yes_sets_everything_up(
    geumul: Run, home: Path, project: Path, blender_on_path: Path
) -> None:
    (home / ".claude").mkdir()
    code, out, err = geumul("install", "--yes", "--no-browser", "--no-doctor", "--json")
    assert code == 0, err
    steps = {s["step"]: s for s in json.loads(out)["steps"]}
    assert steps["settings"]["status"] == "done"
    assert steps["Blender"]["status"] == "done" and steps["Blender"]["path"] == str(blender_on_path)
    assert steps["project"]["status"] == "ok"
    assert steps["skill"]["status"] == "done"
    config = (home / ".geumul/config.toml").read_text()
    assert f'blender = "{blender_on_path}"' in config
    assert [
        p["path"] for p in json.loads((home / ".geumul/projects.json").read_text())["projects"]
    ] == [str(project)]
    assert (home / ".claude/skills/geumul/SKILL.md").is_file()

    # Again: nothing left to do.
    code, out, _ = geumul("install", "--yes", "--no-browser", "--no-doctor", "--json")
    assert {s["step"]: s["status"] for s in json.loads(out)["steps"]} == {
        "settings": "ok", "browser": "skipped", "Blender": "ok", "sculta": "skipped", "project": "ok", "skill": "ok",
    }  # fmt: skip


def test_without_yes_and_no_terminal_to_ask_on_it_skips(
    geumul: Run, home: Path, project: Path
) -> None:
    (home / ".claude").mkdir()
    code, out, _ = geumul("install", "--no-browser", "--no-doctor", "--blender", "--json")
    steps = {s["step"]: s for s in json.loads(out)["steps"]}
    assert steps["skill"]["status"] == "skipped" and "--yes" in steps["skill"]["fix"]
    assert not (home / ".claude/skills/geumul").exists()


def test_blender_is_downloaded_only_with_blender(
    geumul: Run, home: Path, project: Path, monkeypatch
) -> None:
    monkeypatch.setenv("PATH", "/usr/bin:/bin")
    from geumul.setup import blender

    monkeypatch.setattr(blender, "find_blenders", lambda: [])
    code, out, _ = geumul("install", "--yes", "--no-browser", "--no-doctor", "--no-skill", "--json")
    step = next(s for s in json.loads(out)["steps"] if s["step"] == "Blender")
    assert step["status"] == "skipped"
    assert not (home / ".geumul/tools").exists()


def test_sculta_is_downloaded_only_with_sculta(
    geumul: Run, home: Path, project: Path, monkeypatch
) -> None:
    monkeypatch.setenv("PATH", "/usr/bin:/bin")
    from geumul.commands import install
    from geumul.setup import sculta

    got: list[str] = []
    monkeypatch.setattr(sculta.shutil, "which", lambda _name: None)
    monkeypatch.setattr(
        install, "release_file", lambda: ("sculta-linux-x86_64-musl.tar.gz", "0" * 64)
    )
    monkeypatch.setattr(install, "download_sculta", lambda: got.append("sculta") or "/x/sculta")
    args = ("install", "--yes", "--no-browser", "--no-doctor", "--no-skill", "--json")
    code, out, _ = geumul(*args)
    step = next(s for s in json.loads(out)["steps"] if s["step"] == "sculta")
    assert step["status"] == "skipped" and "`geumul install --sculta`" in step["fix"]
    assert got == []
    code, out, _ = geumul(*args, "--sculta")
    step = next(s for s in json.loads(out)["steps"] if s["step"] == "sculta")
    assert (step["status"], step["path"]) == ("done", "/x/sculta")
    assert got == ["sculta"]


def test_uninstall_removes_the_install_and_keeps_what_is_yours(
    geumul: Run, home: Path, project: Path
) -> None:
    g = home / ".geumul"
    v = g / "versions/0.1.0"
    (v / "skills/geumul").mkdir(parents=True)
    (v / "skills/geumul/SKILL.md").write_text("# geumul\n")
    (v / "geumul").write_bytes(program("0.1.0"))
    (g / "current").symlink_to("versions/0.1.0")
    (g / "bin").mkdir()
    (g / "bin/geumul").write_text("#!/bin/sh\n")
    (g / "install.json").write_text(
        json.dumps({"method": "standalone", "version": "0.1.0", "channel": "stable"})
    )
    (g / "config.toml").write_text('[user]\nname = "julia"\n')
    (g / "projects.json").write_text('{"version": 1, "projects": []}\n')
    (g / "tools/blender-4.5.17").mkdir(parents=True)
    (home / ".claude/skills").mkdir(parents=True)
    (home / ".claude/skills/geumul").symlink_to(g / "current/skills/geumul")
    (home / ".bashrc").write_text(f'alias ll="ls -l"\nexport PATH="{g}/bin:$PATH" # geumul\n')
    (project / ".geumul").mkdir()
    (project / ".geumul/assets.jsonl").write_text("{}\n")

    code, out, err = geumul("uninstall", "--yes", "--json")
    assert code == 0, err
    for gone in ("current", "versions", "bin", "install.json", "tools"):
        assert not os.path.lexists(g / gone), gone
    assert not os.path.lexists(home / ".claude/skills/geumul")
    assert (home / ".bashrc").read_text() == 'alias ll="ls -l"\n'
    assert (g / "config.toml").read_text() == '[user]\nname = "julia"\n'
    assert (g / "projects.json").exists()
    assert (project / ".geumul/assets.jsonl").exists()


def test_uninstall_asks_first(geumul: Run, home: Path) -> None:
    code, _, err = geumul("uninstall")
    assert code == 2 and "--yes" in err
