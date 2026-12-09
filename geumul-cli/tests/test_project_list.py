# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""The project list (#156): only an explicit step adds to it, `geumul project` lists, adds
and removes, and a gone scratch folder drops off."""

from __future__ import annotations

import json
import shutil
from pathlib import Path

import pytest

from conftest import Run
from geumul import home
from geumul.commands import serve

MODELS = Path(__file__).parents[2] / "parity" / "project" / "models"


def _listed() -> list[str]:
    return [p["path"] for p in home.read_registry()]


def test_commands_in_a_folder_leave_the_list_alone(project: Path, geumul: Run) -> None:
    (project / "models").mkdir()
    shutil.copy(MODELS / "chair.glb", project / "models/chair.glb")
    assert geumul("add", "models/chair.glb")[0] == 0
    assert geumul("new", "box")[0] == 0
    assert geumul("set", "box", "units=cm")[0] == 0
    assert geumul("inspect", "scenes/box.scene.usda")[0] == 0
    code, out, _ = geumul("ref", "models/chair.glb")
    # A link still names the project, by its folder's name
    assert code == 0 and json.loads(out)["token"].startswith("geumul:proj/")
    assert not home.registry_path().exists()


def test_geumul_app_adds_the_project_it_opens(project: Path) -> None:
    serve._add_here()
    assert _listed() == [str(project)]


def test_geumul_app_in_the_home_folder_adds_nothing(
    home: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    (home / ".git").mkdir()  # a home folder kept in git
    monkeypatch.chdir(home)
    serve._add_here()
    assert _listed() == []


def test_project_add_ls_and_rm(project: Path, tmp_path: Path, geumul: Run) -> None:
    code, out, _ = geumul("--json", "project", "add")
    assert code == 0
    assert json.loads(out) == {
        "slug": "proj",
        "name": "proj",
        "path": str(project),
        "gone": False,
        "added": True,
    }
    code, out, _ = geumul("--json", "project", "add", str(project / "sub" / ".."))
    assert json.loads(out)["added"] is False

    other = tmp_path / "other"
    other.mkdir()
    assert geumul("project", "add", str(other))[0] == 0
    assert (other / ".geumul").is_dir()  # as the app's Add a folder… marks it
    code, out, _ = geumul("project", "ls")
    assert [(p["slug"], p["path"]) for p in json.loads(out)["projects"]] == [
        ("proj", str(project)),
        ("other", str(other)),
    ]

    code, _, err = geumul("project", "rm", "nope")
    assert code == 2 and 'no project "nope"' in err
    code, out, _ = geumul("--json", "project", "rm", "other")
    assert (code, json.loads(out)) == (0, {"removed": ["other"]})
    assert other.is_dir()  # the folder isn't touched
    assert _listed() == [str(project)]


def test_project_add_refuses_the_home_folder(home: Path, geumul: Run) -> None:
    code, _, err = geumul("project", "add", str(home))
    assert code == 2 and "whole home folder" in err


def test_gone_folders(project: Path, tmp_path: Path, geumul: Run) -> None:
    """A gone folder in the temp folder drops off the next time the list is written; one
    elsewhere (an unplugged drive) stays, marked gone, until it's removed."""
    scratch = tmp_path / "scratch"
    (scratch / ".git").mkdir(parents=True)
    assert geumul("project", "add", str(scratch))[0] == 0
    drive = {
        "slug": "drive",
        "name": "drive",
        "path": "/geumul-test-unplugged/drive",
        "addedAt": home.iso_now(),
    }
    home._write_registry([*home.read_registry(), drive])
    shutil.rmtree(scratch)

    code, out, _ = geumul("--json", "project", "ls")
    gone = {p["slug"]: p["gone"] for p in json.loads(out)["projects"]}
    assert gone == {"scratch": True, "drive": True}

    assert geumul("project", "add")[0] == 0  # any write
    assert _listed() == [drive["path"], str(project)]

    code, out, _ = geumul("--json", "project", "rm", "--gone")
    assert json.loads(out) == {"removed": ["drive"]}
    assert _listed() == [str(project)]


def test_a_render_server_names_an_unlisted_project_without_listing_it(
    project: Path, tmp_path: Path
) -> None:
    home.register_project(project)
    other = tmp_path / "proj-copy" / "proj"
    (other / ".git").mkdir(parents=True)
    named = home.unlisted_project(other)
    assert named is not None and named["slug"] == "unlisted-proj"
    assert home.find_project("unlisted-proj") == named
    assert home.unlisted_project(other) == named  # the same name for the run
    assert home.unlisted_project(project)["slug"] == "proj"  # a listed one is itself
    assert _listed() == [str(project)]
