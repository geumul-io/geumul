# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""`geumul make`: a model from a sculta script, the script and the model added as
versions, and `geumul install --sculta`'s download.

A stand-in ``sculta`` (GEUMUL_SCULTA) checks the command on any machine: CI has no
sculta. It writes the hall's chair as the model, and fails with sculta's own JSON
when the script says ``fail``."""

from __future__ import annotations

import hashlib
import json
import shutil
import sys
from pathlib import Path
from typing import Any

import pytest

from geumul.setup import sculta as setup_sculta

CHAIR = Path(__file__).parent / "fixtures" / "hall" / "models" / "chair.glb"

FAKE = """#!{python}
import json, shutil, sys
if "--version" in sys.argv:
    print("sculta 0.4.7")
    sys.exit(0)
out = sys.argv[sys.argv.index("--out") + 1]
script = open(sys.argv[-1]).read()
if "fail" in script:
    print(json.dumps({{"ok": False, "error": "line 2: nope(): unknown function 'nope' (did you mean 'cone'?)"}}))
    sys.exit(1)
shutil.copyfile({chair!r}, out)
if "bigger" in script:
    open(out, "ab").write(b"\\0" * 4)
print(json.dumps({{"ok": True, "elapsed_ms": 12.4, "parts": {{"seat": {{}}, "legs": {{}}}}, "warnings": ["legs: thin wall"], "text": "OK [12.40ms] parts=2 insts=40"}}))
"""


@pytest.fixture
def sculta(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    exe = tmp_path / "bin" / "sculta"
    exe.parent.mkdir()
    exe.write_text(FAKE.format(python=sys.executable, chair=str(CHAIR)))
    exe.chmod(0o755)
    monkeypatch.setenv("GEUMUL_SCULTA", str(exe))
    return exe


@pytest.fixture
def chair_script(project: Path) -> Path:
    (project / "models").mkdir()
    s = project / "models" / "chair.sculta"
    s.write_text("seat = box(0.45, 0.45, 0.05)\n")
    return s


def _meta(geumul: Any, path: str) -> dict[str, Any]:
    code, out, _ = geumul("meta", path)
    assert code == 0
    return json.loads(out)["meta"]


def test_make_adds_the_script_and_the_model_it_made(
    sculta: Path, chair_script: Path, project: Path, geumul: Any
) -> None:
    code, out, err = geumul("make", "models/chair.sculta", "--note", "first")
    assert code == 0, err
    r = json.loads(out)
    assert (r["script"]["path"], r["script"]["v"], r["script"]["result"]) == ("models/chair.sculta", 1, "added")  # fmt: skip
    assert (r["model"]["path"], r["model"]["v"], r["model"]["result"]) == ("models/chair.glb", 1, "added")  # fmt: skip
    assert r["sculta"] == {
        "version": "0.4.7",
        "ms": 12,
        "parts": 2,
        "instances": 40,
        "warnings": ["legs: thin wall"],
    }
    assert r["triangles"] > 0 and len(r["size"]) == 3
    assert "[geumul] note: sculta: legs: thin wall" in err
    assert _meta(geumul, "models/chair.glb") == {
        "tool": "sculta",
        "inputs": "models/chair.sculta@v1",
    }


def test_an_edited_script_makes_a_new_version_of_both(
    sculta: Path, chair_script: Path, geumul: Any
) -> None:
    assert geumul("make", "models/chair.sculta")[0] == 0
    code, out, _ = geumul("make", "models/chair.sculta")
    r = json.loads(out)
    assert (r["script"]["result"], r["model"]["result"]) == ("same", "same")

    chair_script.write_text("seat = box(0.5, 0.5, 0.05)  # bigger\n")
    code, out, _ = geumul("make", "models/chair.sculta")
    assert code == 0
    r = json.loads(out)
    assert (r["script"]["v"], r["model"]["v"]) == (2, 2)
    assert _meta(geumul, "models/chair.glb")["inputs"] == "models/chair.sculta@v2"


def test_a_script_that_fails_adds_nothing_and_keeps_the_last_model(
    sculta: Path, chair_script: Path, project: Path, geumul: Any
) -> None:
    assert geumul("make", "models/chair.sculta")[0] == 0
    before = (project / "models" / "chair.glb").read_bytes()
    chair_script.write_text("seat = box(1, 1, 1)\nfail = nope(2)\n")
    code, _, err = geumul("make", "models/chair.sculta")
    assert code == 2
    assert "chair.sculta: line 2: nope(): unknown function 'nope'" in err
    assert "fix the script and make again" in err
    assert (project / "models" / "chair.glb").read_bytes() == before
    assert sorted(p.name for p in (project / "models").iterdir()) == ["chair.glb", "chair.sculta"]
    _, out, _ = geumul("versions", "models/chair.sculta")
    assert [v["v"] for v in json.loads(out)["versions"]] == [1]


def test_into_puts_the_model_in_a_scene_once(sculta: Path, chair_script: Path, geumul: Any) -> None:
    assert geumul("new", "hall")[0] == 0
    code, out, err = geumul(
        "make", "models/chair.sculta", "--into", "hall", "--as", "seat-1", "--at", '[1,0,"50cm"]'
    )
    assert code == 0, err
    scene = json.loads(out)["scene"]
    assert scene["object"] == "seat-1"
    assert scene["changes"] == [
        {"path": "objects.seat-1", "to": {"source": "models/chair.glb", "at": [1, 0, "50cm"]}}
    ]
    # again: the scene shows the model's file, so it already has the newest
    code, out, _ = geumul("make", "models/chair.sculta", "--into", "hall", "--as", "seat-1")
    assert json.loads(out)["scene"]["changes"] == []
    # a name the scene gives something else is refused before sculta runs: nothing is made
    chair_script.write_text("seat = box(0.5, 0.5, 0.05)  # bigger\n")
    code, _, err = geumul("make", "models/chair.sculta", "--into", "hall", "--as", "cube")
    assert code == 2
    assert "already has a cube, from a shape; --as names another object" in err
    _, out, _ = geumul("versions", "models/chair.sculta")
    assert [v["v"] for v in json.loads(out)["versions"]] == [1]


@pytest.mark.parametrize(
    ("args", "says"),
    [
        (["models/chair.sculta", "--out", "models/chair.obj"], "isn't a .glb"),
        (["models/chair.sculta", "--as", "x"], "--as and --at go with --into"),
        (["models/chair.sculta", "--front", "-x"], "--front goes with --normalize"),
        (["models/nothing.sculta"], "models/nothing.sculta isn't a file"),
        (["models/chair.sculta", "--meta", "tool=me"], "--meta tool is make's own"),
    ],
)
def test_what_make_refuses(
    sculta: Path, chair_script: Path, geumul: Any, args: list[str], says: str
) -> None:
    code, _, err = geumul("make", *args)
    assert code == 2
    assert says in err


def test_without_sculta_make_says_how_to_get_it(
    chair_script: Path, geumul: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(setup_sculta.shutil, "which", lambda _name: None)
    code, _, err = geumul("make", "models/chair.sculta")
    assert code == 2
    assert "none is on this machine; `geumul install --sculta` downloads it" in err


def _archive(tmp_path: Path) -> tuple[Path, str]:
    """A sculta release archive with a stand-in binary in it, and its SHA-256."""
    import tarfile

    inner = tmp_path / "pack" / "sculta-linux-x86_64-musl"
    inner.mkdir(parents=True)
    (inner / "sculta").write_text(FAKE.format(python=sys.executable, chair=str(CHAIR)))
    archive = tmp_path / "sculta.tar.gz"
    with tarfile.open(archive, "w:gz") as tar:
        tar.add(inner, arcname=inner.name)
    return archive, hashlib.sha256(archive.read_bytes()).hexdigest()


def _fake_download(archive: Path, urls: list[str]) -> Any:
    def download(url: str, file: Path) -> str:
        urls.append(url)
        shutil.copyfile(archive, file)
        return hashlib.sha256(file.read_bytes()).hexdigest()

    return download


def test_install_sculta_downloads_its_own_release_checked_against_the_pinned_sha(
    tmp_path: Path, home: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    archive, sha = _archive(tmp_path)
    urls: list[str] = []
    monkeypatch.setattr(setup_sculta, "download", _fake_download(archive, urls))
    monkeypatch.setattr(setup_sculta, "release_file", lambda: ("sculta-linux-x86_64-musl.tar.gz", sha))  # fmt: skip
    binary = setup_sculta.download_sculta()
    assert urls == [
        "https://github.com/wrong-nebula/sculta/releases/download/v0.4.7/sculta-linux-x86_64-musl.tar.gz"
    ]
    assert binary == str(setup_sculta.installed_dir() / "sculta")
    monkeypatch.setattr(setup_sculta.shutil, "which", lambda _name: None)
    found = setup_sculta.find_sculta()
    assert found is not None and (found.version, found.source) == ("0.4.7", "geumul install")


def test_a_download_whose_sha_isnt_the_pinned_one_isnt_installed(
    tmp_path: Path, home: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    archive, _ = _archive(tmp_path)
    monkeypatch.setattr(setup_sculta, "download", _fake_download(archive, []))
    monkeypatch.setattr(setup_sculta, "release_file", lambda: ("sculta-linux-x86_64-musl.tar.gz", "0" * 64))  # fmt: skip
    with pytest.raises(setup_sculta.ReleaseError, match="not installed"):
        setup_sculta.download_sculta()
    assert not setup_sculta.installed_dir().exists()


def test_every_pinned_release_is_a_sha256() -> None:
    for name, sha in setup_sculta.SCULTA_FILES.values():
        assert name.startswith("sculta-") and len(sha) == 64 and int(sha, 16) >= 0


@pytest.mark.parametrize(
    ("plat", "machine", "archive"),
    [
        ("darwin", "arm64", "sculta-macos-aarch64.tar.gz"),
        ("darwin", "x86_64", "sculta-macos-x86_64.tar.gz"),
        ("linux", "x86_64", "sculta-linux-x86_64-musl.tar.gz"),
        ("linux", "aarch64", "sculta-linux-aarch64-musl.tar.gz"),
        ("win32", "AMD64", "sculta-windows-x86_64.zip"),
        ("win32", "amd64", "sculta-windows-x86_64.zip"),
    ],
)
def test_each_machine_finds_its_release(
    plat: str, machine: str, archive: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(setup_sculta.sys, "platform", plat)
    monkeypatch.setattr(setup_sculta.platform, "machine", lambda: machine)
    pinned = dict(setup_sculta.SCULTA_FILES.values())
    assert setup_sculta.release_file() == (archive, pinned[archive])
