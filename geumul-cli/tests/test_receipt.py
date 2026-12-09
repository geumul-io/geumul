# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""A render's receipt (#215): carried in the PNG, read back by `geumul inspect <png>`,
naming the commit and whether the scene's own files had uncommitted changes."""

from __future__ import annotations

import json
import struct
import subprocess
import zlib
from pathlib import Path

import pytest

from conftest import Run
from geumul.render.receipt import command_text, embed, git_state, read, receipt_text


def _png() -> bytes:
    """A 1×1 PNG, as the render page's canvas gives one."""

    def chunk(kind: bytes, data: bytes) -> bytes:
        return (
            struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))
        )

    ihdr = struct.pack(">IIBBBBB", 1, 1, 8, 6, 0, 0, 0)
    idat = zlib.compress(b"\0\0\0\0\0")
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr) + chunk(b"IDAT", idat) + chunk(b"IEND", b"")


RECEIPT = {
    "geumul": "0.1.6",
    "project": "conference",
    "kind": "scene",
    "file": "scenes/hall.scene.usda",
    "git": {"commit": "a1b2c3d", "branch": "seating", "dirty": True},
    "theme": "dark",
    "background": "theme",
    "quality": "preview",
    "command": "geumul render hall --view iso",
    "image": "hall.iso.png",
    "size": [1280, 720],
    "camera": {"position": [12.0, 4.5, -9.0], "target": [0.0, 1.0, 0.0], "fov": 30},
    "facts": {"size": [24.0, 3.1, 18.2], "units": "m", "triangles": 182340},
    "checks": {
        "passed": 2,
        "failed": 1,
        "skipped": 0,
        "total": 3,
        "says": ["chair_3 passes 4 cm into table_1"],
    },
    "link": "↳ geumul:conference/scene/hall · view from 12,4.5,-9 to 0,1,0 at 30°",
}


def _git(*args: str, cwd: Path) -> None:
    subprocess.run(["git", *args], cwd=cwd, check=True, capture_output=True)


def test_a_receipt_goes_in_and_comes_back_out() -> None:
    png = _png()
    stamped = embed(png, RECEIPT)
    assert stamped.startswith(png[:-12]) and stamped.endswith(png[-12:])  # IEND stays last
    assert read(stamped) == RECEIPT
    # one receipt: a second replaces the first
    again = embed(stamped, {**RECEIPT, "quality": "final"})
    assert read(again) == {**RECEIPT, "quality": "final"}
    assert again.count(b"iTXt") == 1
    assert read(png) is None
    assert embed(b"GIF89a", RECEIPT) == b"GIF89a" and read(b"GIF89a") is None


def test_any_png_reader_sees_it_as_text(tmp_path: Path) -> None:
    # a standard chunk: other tools list it (Pillow's text, exiftool, ImageMagick's identify)
    pil = pytest.importorskip("PIL.Image")
    f = tmp_path / "hall.png"
    f.write_bytes(embed(_png(), RECEIPT))
    with pil.open(f) as im:
        assert json.loads(im.text["geumul"]) == RECEIPT


def test_it_says_which_commit_and_whether_the_scenes_files_changed(tmp_path: Path) -> None:
    repo = tmp_path / "hall"
    (repo / "scenes").mkdir(parents=True)
    scene = repo / "scenes" / "hall.scene.usda"
    chair = repo / "models" / "chair.glb"
    chair.parent.mkdir()
    scene.write_text("#usda 1.0\n")
    chair.write_bytes(b"glTF")
    (repo / "notes.txt").write_text("x")
    assert git_state(repo, [scene]) is None  # not in git
    _git("init", "-q", "-b", "seating", cwd=repo)
    assert git_state(repo, [scene]) is None  # no commit yet
    _git("add", "-A", cwd=repo)
    _git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "hall", cwd=repo)
    got = git_state(repo, [scene, chair])
    assert got is not None and got["branch"] == "seating" and got["dirty"] is False
    assert len(got["commit"]) == 7
    # a change elsewhere in the repository isn't this picture's
    (repo / "notes.txt").write_text("y")
    assert git_state(repo, [scene, chair])["dirty"] is False  # type: ignore[index]
    # a file the scene loads is
    chair.write_bytes(b"glTF2")
    assert git_state(repo, [scene, chair])["dirty"] is True  # type: ignore[index]
    _git("checkout", "-q", "--", "models/chair.glb", cwd=repo)
    # and so is one it loads that git doesn't have yet
    table = repo / "models" / "table.glb"
    table.write_bytes(b"glTF")
    assert git_state(repo, [scene, chair, table])["dirty"] is True  # type: ignore[index]


def test_the_command_has_no_absolute_paths(tmp_path: Path) -> None:
    root = tmp_path / "hall"
    (root / "scenes").mkdir(parents=True)
    (root / "scenes" / "hall.scene.usda").write_text("")
    cwd = root / "scenes"
    assert (
        command_text(["render", "hall", "--view", "iso"], cwd, root)
        == "geumul render hall --view iso"
    )
    assert (
        command_text(["render", "./hall.scene.usda"], cwd, root)
        == "geumul render scenes/hall.scene.usda"
    )
    assert (
        command_text(["render", str(root / "scenes" / "hall.scene.usda")], cwd, root)
        == "geumul render scenes/hall.scene.usda"
    )
    home = Path.home() / "elsewhere" / "x.png"
    assert command_text(["inspect", str(home)], cwd, root) == "geumul inspect '~/elsewhere/x.png'"
    assert command_text(["render", "hall", "--note", "two words"], cwd, root) == (
        "geumul render hall --note 'two words'"
    )
    # a --flag=value's value, in one word with its flag
    assert command_text(["render", "hall", f"--out={home}"], cwd, root) == (
        "geumul render hall '--out=~/elsewhere/x.png'"
    )
    assert command_text(["render", "hall", f"--out={root}/renders/a.png"], cwd, root) == (
        "geumul render hall --out=renders/a.png"
    )
    # outside both the project and the home folder: only its name
    elsewhere = tmp_path / "Volumes" / "Work" / "other-user" / "x.png"
    assert not str(elsewhere).startswith(str(Path.home()))
    assert command_text(["render", "hall", "--out", str(elsewhere)], cwd, root) == (
        "geumul render hall --out '…/x.png'"
    )
    assert command_text(["render", "hall", f"--out={elsewhere}"], cwd, root) == (
        "geumul render hall '--out=…/x.png'"
    )
    assert command_text(["render", "/tmp/hall.scene.usda"], cwd, root) == (
        "geumul render '…/hall.scene.usda'"
    )


def test_a_person_reads_it_a_fact_a_line() -> None:
    assert receipt_text(RECEIPT).splitlines() == [
        "scene     scenes/hall.scene.usda in conference",
        "commit    a1b2c3d on seating, with uncommitted changes",
        "camera    from (12, 4.5, -9) to (0, 1, 0) m, 30° field of view",
        "picture   1280 × 720, preview, dark theme",
        "measured  24 × 3.1 × 18.2 m, 182,340 triangles",
        "checks    2 of 3 passed, 1 failed",
        "          chair_3 passes 4 cm into table_1",
        "command   geumul render hall --view iso",
        "link      ↳ geumul:conference/scene/hall · view from 12,4.5,-9 to 0,1,0 at 30°",
        "made by   geumul 0.1.6",
    ]
    bare = {
        k: v for k, v in RECEIPT.items() if k not in ("git", "camera", "facts", "link", "checks")
    }
    assert "commit   none: not in a git repository" in receipt_text(bare).splitlines()


def test_inspect_reads_a_pictures_receipt(project: Path, geumul: Run) -> None:
    shot = project / "hall.iso.png"
    shot.write_bytes(embed(_png(), RECEIPT))
    code, out, _ = geumul("inspect", "hall.iso.png")
    assert (
        code == 0
        and out.splitlines()[1] == "commit    a1b2c3d on seating, with uncommitted changes"
    )
    code, out, _ = geumul("--json", "inspect", "hall.iso.png")
    assert code == 0 and json.loads(out) == RECEIPT
    (project / "plain.png").write_bytes(_png())
    code, _, err = geumul("inspect", "plain.png")
    assert code == 2 and "plain.png carries no receipt" in err
    code, _, err = geumul("inspect", "nothing.png")
    assert code == 2 and "no such file nothing.png" in err


def test_the_strips_word_on_the_checks() -> None:
    from geumul.render.jobs import check_mark

    def found(passed: int, failed: int, skipped: int) -> dict[str, int]:
        return {
            "passed": passed,
            "failed": failed,
            "skipped": skipped,
            "total": passed + failed + skipped,
        }

    assert check_mark(found(3, 0, 0)) == "✓ 3/3"
    assert check_mark(found(2, 1, 0)) == "✗ 1 of 3 failed"
    assert check_mark(found(2, 1, 1)) == "✗ 1 of 4 failed"
    assert check_mark(found(2, 0, 1)) == "2 of 3 passed, 1 couldn't run"


def test_render_a_picture_again_needs_what_it_was_made_from(project: Path, geumul: Run) -> None:
    (project / "plain.png").write_bytes(_png())
    code, _, err = geumul("render", "plain.png")
    assert (
        code == 2
        and "plain.png carries no receipt, so there's nothing to render it again from" in err
    )
    sheet = {k: v for k, v in RECEIPT.items() if k not in ("camera", "link")}
    (project / "sheet.png").write_bytes(embed(_png(), sheet))
    code, _, err = geumul("render", "sheet.png")
    assert code == 2 and "has no one camera to render again from; run its command again" in err
    (project / "hall.iso.png").write_bytes(embed(_png(), RECEIPT))
    code, _, err = geumul("render", "hall.iso.png", "--view", "top")
    assert code == 2 and "the picture says where the camera was, and so does --view" in err
    code, _, err = geumul("render", "hall.iso.png")
    assert code == 2 and "was made from scenes/hall.scene.usda, which isn't in" in err
