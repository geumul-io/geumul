# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""Worktrees as checkouts of one project (#201, parts 2 and 5): a command run in a worktree
of a listed repository never puts it on the project list, and add, mv and meta say which
project and folder their records went to."""

from __future__ import annotations

import subprocess
from pathlib import Path

import pytest

from conftest import Run
from geumul.home import read_registry, register_project, registry_path, worktree_of

GLB = b"glTF" + b"\x02\x00\x00\x00" + b"\x0c\x00\x00\x00"


def _git(*args: str, cwd: Path) -> None:
    subprocess.run(["git", *args], cwd=cwd, check=True, capture_output=True)


def _repo(main: Path) -> None:
    _git("init", "-q", cwd=main)
    _git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "i", cwd=main)  # fmt: skip


@pytest.fixture
def studio(tmp_path: Path) -> dict[str, Path]:
    """A listed project in git, and a new worktree of it (an agent's), not on the list."""
    main = tmp_path / "studio"
    (main / "models").mkdir(parents=True)
    _repo(main)
    register_project(main)
    agent = tmp_path / "studio-chair-rail"
    _git("worktree", "add", "-q", "-b", "chair-rail", str(agent), cwd=main)
    (agent / "models").mkdir(exist_ok=True)
    (agent / "models" / "chair.glb").write_bytes(GLB)
    return {"main": main, "agent": agent}


def test_a_worktree_is_its_projects_checkout(studio: dict[str, Path]) -> None:
    listed = read_registry()
    assert worktree_of(studio["agent"]) == listed[0]
    assert worktree_of(studio["main"]) is None  # the main checkout is the project itself
    # an explicit step that would add it (`geumul app` there, install) gives the project instead
    assert register_project(studio["agent"]) == listed[0]
    assert read_registry() == listed


def test_mv_in_a_new_worktree_leaves_the_list_as_it_is(
    studio: dict[str, Path], geumul: Run, monkeypatch: pytest.MonkeyPatch
) -> None:
    # #201's acceptance: "Running geumul mv in a new worktree of a registered repository
    # leaves projects.json unchanged."
    before = registry_path().read_bytes()
    monkeypatch.chdir(studio["agent"])
    code, _, err = geumul("add", "models/chair.glb")
    assert code == 0
    # which project and which folder, said once the records are written
    assert f"records written to {studio['agent']}, a worktree of studio" in err
    (studio["agent"] / "props").mkdir()
    code, _, err = geumul("mv", "models/chair.glb", "props/")
    assert code == 0, err
    assert "records written" not in err  # said once a project, not on every write
    assert registry_path().read_bytes() == before
    # its records are the worktree's own: the main checkout's are untouched
    assert (studio["agent"] / ".geumul" / "assets.jsonl").is_file()
    assert not (studio["main"] / ".geumul" / "assets.jsonl").exists()


def test_opening_the_app_in_a_worktree_adds_nothing(
    studio: dict[str, Path], monkeypatch: pytest.MonkeyPatch
) -> None:
    from geumul.commands.serve import _add_here

    before = registry_path().read_bytes()
    monkeypatch.chdir(studio["agent"])
    _add_here()
    assert registry_path().read_bytes() == before


def test_a_subfolder_project_maps_to_the_same_subfolder(tmp_path: Path) -> None:
    # a project in a repository's subfolder (#155): its worktree's same subfolder is its checkout
    repo = tmp_path / "repo"
    (repo / "art" / ".geumul").mkdir(parents=True)
    (repo / "art" / ".geumul" / "config.toml").write_text("# its own project\n")
    _repo(repo)
    _git("add", "-A", cwd=repo)
    _git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "art", cwd=repo)
    register_project(repo / "art")
    agent = tmp_path / "repo-agent"
    _git("worktree", "add", "-q", "-b", "a", str(agent), cwd=repo)
    entry = worktree_of(agent / "art")
    assert entry is not None and entry["path"] == str(repo / "art")
    assert worktree_of(agent) is None  # the repository's top isn't on the list


def test_the_main_checkout_and_an_unlisted_project_say_so(
    studio: dict[str, Path], tmp_path: Path, geumul: Run, monkeypatch: pytest.MonkeyPatch
) -> None:
    (studio["main"] / "models" / "lamp.glb").write_bytes(GLB)
    monkeypatch.chdir(studio["main"])
    code, _, err = geumul("add", "models/lamp.glb")
    assert code == 0 and f"records written to {studio['main']}, the project studio" in err
    loose = tmp_path / "loose"
    (loose / ".geumul").mkdir(parents=True)
    (loose / "a.glb").write_bytes(GLB)
    monkeypatch.chdir(loose)
    code, _, err = geumul("add", "a.glb")
    assert code == 0 and "a project that isn't on the project list" in err
    (loose / "b.glb").write_bytes(GLB)
    code, _, err = geumul("add", "b.glb")
    assert code == 0 and "records written" not in err  # once is enough
    # and again when what it would say changes: the project on the list now
    register_project(loose)
    (loose / "c.glb").write_bytes(GLB)
    code, _, err = geumul("add", "c.glb")
    assert code == 0 and f"records written to {loose}, the project loose" in err
    # a read says nothing of where: only writes do
    code, _, err = geumul("meta", "a.glb")
    assert code == 0 and "records written" not in err
