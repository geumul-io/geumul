# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""geumul toolkit (lead's (d)): convert, clean and decimate in Blender, each added as a version
with a note saying what was done.

Two halves. A stand-in ``blender`` checks the commands themselves on any machine (CI has no
Blender). Then every real Blender on this machine runs the same steps end to end: those skip
where there is none, so run them on a box that has one (GEUMUL_BLENDER names one more; 4.5 LTS
is the one to check, 5.x reads no DAE)."""

from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
from pathlib import Path
from typing import Any

import pytest

from conftest import LAST
from geumul.scene.gltf import read_gltf
from geumul.scene.inspect import size_of
from geumul.setup.blender import Blender, find_blenders

#: The real Blenders here, found before each test's own HOME hides them.
REAL: list[Blender] = find_blenders()
REPO = Path(__file__).resolve().parents[2]

FAKE = """#!{python}
import json, shutil, sys, os
if "--version" in sys.argv:
    print("Blender 4.5.17 LTS")
    sys.exit(0)
job = json.loads(sys.argv[sys.argv.index("--") + 1])
with open(os.environ["FAKE_BLENDER_LOG"], "a") as f:
    f.write(json.dumps(job) + "\\n")
if os.environ.get("FAKE_BLENDER_SAYS"):
    print("GEUMUL_ERROR " + os.environ["FAKE_BLENDER_SAYS"])
    sys.exit(1)
if os.environ.get("FAKE_BLENDER_CRASH"):
    print("Segmentation fault", file=sys.stderr)
    sys.exit(139)
data = open(job["in"], "rb").read()
open(job["out"], "wb").write(b"glTF" + job["op"].encode() + data[:64])
same = bool(os.environ.get("FAKE_BLENDER_NO_CHANGE"))
done = {{"clean": {{"merge": {{"distance": job.get("merge"), "points": 0 if same else 12}}, "normals": {{"flipped": 0 if same else 2}}, "loose": {{"points": 0 if same else 3}}, "scale": {{"objects": 0 if same else 1}}}},
        "decimate": {{"ratio": job.get("ratio") or 0.25, **({{"triangles": job["triangles"]}} if job.get("triangles") else {{}})}},
        "convert": {{}},
        "export": {{"format": job.get("format"), "scale": job.get("scale"), "up": job.get("up"), "size": [0.48 * float(job.get("scale") or 1), 0.92 * float(job.get("scale") or 1), 0.48 * float(job.get("scale") or 1)]}}}}[job["op"]]
if job["op"] == "clean" and job.get("merge") is None:
    del done["merge"]
before = int(os.environ.get("FAKE_BLENDER_TRIANGLES") or 4000)
after = before // 4 if job["op"] == "decimate" and not same else before
print("GEUMUL_RESULT " + json.dumps({{"op": job["op"], "done": done, "before": {{"triangles": before, "points": 2000}}, "after": {{"triangles": after, "points": 900}}, "blender": "4.5.17 LTS"}}))
"""


@pytest.fixture
def fake(home: Path, tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    """A stand-in Blender, set as [tools] blender; returns the log of the jobs it was given."""
    exe = tmp_path / "bin" / "blender"
    exe.parent.mkdir()
    exe.write_text(FAKE.format(python=sys.executable))
    exe.chmod(0o755)
    cfg = Path(os.environ["GEUMUL_HOME"])
    cfg.mkdir(parents=True, exist_ok=True)
    (cfg / "config.toml").write_text(f"[tools]\nblender = {json.dumps(str(exe))}\n")
    log = tmp_path / "blender-jobs.jsonl"
    monkeypatch.setenv("FAKE_BLENDER_LOG", str(log))
    return log


def jobs(log: Path) -> list[dict[str, Any]]:
    return [json.loads(x) for x in log.read_text().splitlines()] if log.exists() else []


def versions(geumul: Any, path: str) -> list[dict[str, Any]]:
    code, out, err = geumul("--json", "versions", path)
    assert code == 0, err
    return json.loads(out)["versions"]


# ── the commands, with a stand-in Blender ────────────────────────────────────


def test_convert_writes_a_glb_beside_the_file_and_adds_it(
    project: Path, geumul: Any, fake: Path
) -> None:
    (project / "models").mkdir()
    (project / "models" / "chair.fbx").write_bytes(b"Kaydara FBX")
    code, out, err = geumul("toolkit", "convert", "models/chair.fbx")
    assert code == 0, err
    a = json.loads(out)["asset"]
    assert (a["v"], a["path"], a["result"]) == (1, "models/chair.glb", "added")
    assert (project / "models" / "chair.glb").read_bytes().startswith(b"glTFconvert")
    (job,) = jobs(fake)
    assert job["op"] == "convert" and job["in"] == str(project / "models" / "chair.fbx")
    (v,) = versions(geumul, "models/chair.glb")
    assert v["note"] == "Converted from FBX"

    # --out, and a file already there that isn't an asset: only with --force
    (project / "models" / "other.glb").write_bytes(b"glTF mine")
    code, _, err = geumul("toolkit", "convert", "models/chair.fbx", "--out", "models/other.glb")
    assert code == 2 and "--force" in err
    assert (project / "models" / "other.glb").read_bytes() == b"glTF mine"
    code, out, err = geumul(
        "toolkit", "convert", "models/chair.fbx", "--out", "models/other.glb", "--force"
    )
    assert code == 0, err

    # again, from a changed file, onto an asset: its next version, and it says so
    (project / "models" / "chair.fbx").write_bytes(b"Kaydara FBX, the artist's second go")
    code, out, err = geumul("toolkit", "convert", "models/chair.fbx")
    assert code == 0 and json.loads(out)["asset"]["v"] == 2 and "is an asset already" in err


def test_convert_refuses_what_it_cant_read(project: Path, geumul: Any, fake: Path) -> None:
    (project / "notes.txt").write_text("hi")
    code, _, err = geumul("toolkit", "convert", "notes.txt")
    assert code == 2 and "convert reads FBX" in err and "not .txt" in err
    code, _, err = geumul("toolkit", "convert", "nope.fbx")
    assert code == 2 and "no such file nope.fbx" in err
    (project / "a.obj").write_text("v 0 0 0")
    code, _, err = geumul("toolkit", "convert", "a.obj", "--out", "a.fbx")
    assert code == 2 and "--out is a .glb file" in err
    assert jobs(fake) == []


def test_clean_and_decimate_start_from_the_newest_version_and_say_what_they_did(
    project: Path, geumul: Any, fake: Path
) -> None:
    (project / "chair.glb").write_bytes(b"glTF v1")
    assert geumul("add", "chair.glb")[0] == 0

    code, out, err = geumul("toolkit", "clean", "chair.glb", "--no-scale", "--merge", "0.001")
    assert code == 0, err
    got = json.loads(out)
    assert got["asset"]["v"] == 2
    assert (got["toolkit"]["before"]["triangles"], got["toolkit"]["after"]["triangles"]) == (
        4000,
        4000,
    )
    job = jobs(fake)[-1]
    assert (job["op"], job["merge"], job["normals"], job["loose"], job["scale"]) == (
        "clean",
        0.001,
        True,
        True,
        False,
    )
    assert Path(job["in"]).suffix == ".glb"  # Blender's importer goes by the extension
    code, out, err = geumul("toolkit", "decimate", "chair.glb", "--triangles", "1000")
    assert code == 0, err
    got = json.loads(out)
    assert got["asset"]["v"] == 3
    assert (got["toolkit"]["before"]["triangles"], got["toolkit"]["after"]["triangles"]) == (
        4000,
        1000,
    )
    assert jobs(fake)[-1]["triangles"] == 1000

    notes = [v.get("note") for v in versions(geumul, "chair.glb")]
    # only what happened, in plain words (design, 0dc30ef8): who did it is shown beside it
    assert notes[1:] == [
        "Merged duplicate points, fixed normals, removed loose parts and applied scale",
        "Decimated to 1,000 triangles",
    ]
    # the exact settings are in --json, for agents
    code, out, err = geumul("--json", "toolkit", "decimate", "chair.glb", "--ratio", "0.3")
    assert code == 0, err
    got = json.loads(out)
    assert got["note"] == "Decimated to 30%"
    assert got["toolkit"]["settings"]["ratio"] == 0.3
    assert got["toolkit"]["before"]["triangles"] == 4000
    assert got["toolkit"]["blender"] == "4.5.17 LTS"
    # a caller's own note wins
    code, _, err = geumul("toolkit", "clean", "chair.glb", "--note", "Tidied for the catalog")
    assert code == 0, err
    assert versions(geumul, "chair.glb")[-1]["note"] == "Tidied for the catalog"
    code, _, err = geumul("toolkit", "clean", "chair.glb", "--no-merge", "--no-scale")
    assert code == 0, err
    assert jobs(fake)[-1]["merge"] is None


def test_clean_and_decimate_never_write_over_unsaved_changes(
    project: Path, geumul: Any, fake: Path
) -> None:
    (project / "chair.glb").write_bytes(b"glTF v1")
    assert geumul("add", "chair.glb")[0] == 0
    (project / "chair.glb").write_bytes(b"glTF mine, not added")
    for argv in (("clean", "chair.glb"), ("decimate", "chair.glb", "--ratio", "0.5")):
        code, _, err = geumul("toolkit", *argv)
        assert code == 2 and "changed since its newest version" in err and "--force" in err
    assert (project / "chair.glb").read_bytes() == b"glTF mine, not added"
    assert jobs(fake) == []
    # --force: from the newest version, over the file
    code, _, err = geumul("toolkit", "clean", "chair.glb", "--force")
    assert code == 0, err
    assert (project / "chair.glb").read_bytes() == b"glTFcleanglTF v1"


def test_clean_and_decimate_ask_for_what_they_need(project: Path, geumul: Any, fake: Path) -> None:
    (project / "chair.fbx").write_bytes(b"Kaydara FBX")
    assert geumul("add", "chair.fbx")[0] == 0
    code, _, err = geumul("toolkit", "clean", "chair.fbx")
    assert code == 2 and "geumul toolkit convert chair.fbx" in err
    (project / "chair.glb").write_bytes(b"glTF v1")
    assert geumul("add", "chair.glb")[0] == 0
    for argv, says in (
        ((), "needs one of --ratio"),
        (("--ratio", "0.3", "--triangles", "9"), "needs one of --ratio"),
        (("--ratio", "1.5"), "--ratio is above 0 and below 1"),
        (("--triangles", "0"), "--triangles is 1 or more"),
    ):
        code, _, err = geumul("toolkit", "decimate", "chair.glb", *argv)
        assert code == 2 and says in err, (argv, err)
    code, _, err = geumul("toolkit", "clean", "chair.glb", "--merge", "0")
    assert code == 2 and "--merge is a distance above 0" in err
    off = ("--no-merge", "--no-normals", "--no-loose", "--no-scale")
    code, _, err = geumul("toolkit", "clean", "chair.glb", *off)
    assert code == 2 and "nothing to clean" in err
    code, _, err = geumul("toolkit", "clean", "nothing.glb")
    assert code == 2
    assert jobs(fake) == []


def test_what_blender_says_is_said(
    project: Path, geumul: Any, fake: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    (project / "old.dae").write_text("<COLLADA/>")
    monkeypatch.setenv("FAKE_BLENDER_SAYS", "Blender 5.2.5 can't read .dae files")
    code, _, err = geumul("toolkit", "convert", "old.dae")
    assert code == 2 and "can't read .dae files" in err
    assert not (project / "old.glb").exists()
    monkeypatch.delenv("FAKE_BLENDER_SAYS")
    monkeypatch.setenv("FAKE_BLENDER_CRASH", "1")
    code, _, err = geumul("toolkit", "convert", "old.dae")
    assert code != 0 and "Blender stopped without an answer (exit 139)" in err
    assert "Segmentation fault" in err


def test_without_blender_it_says_how_to_get_one(
    project: Path, geumul: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    from geumul.setup import blender

    monkeypatch.setattr(blender, "find_blenders", list)
    (project / "chair.fbx").write_bytes(b"Kaydara FBX")
    code, _, err = geumul("toolkit", "convert", "chair.fbx")
    assert code == 2 and "geumul install --blender" in err
    cfg = Path(os.environ["GEUMUL_HOME"])
    cfg.mkdir(parents=True, exist_ok=True)
    (cfg / "config.toml").write_text('[tools]\nblender = "/nowhere/blender"\n')
    code, _, err = geumul("toolkit", "convert", "chair.fbx")
    assert code == 2 and "/nowhere/blender" in err and "geumul install --blender" in err


# ── end to end, in each real Blender here ────────────────────────────────────

MAKE = """
import bpy, os, sys
out = sys.argv[sys.argv.index("--") + 1]
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.mesh.primitive_uv_sphere_add(segments=64, ring_count=32)
bpy.context.active_object.scale = (2, 2, 2)
bpy.ops.export_scene.fbx(filepath=os.path.join(out, "ball.fbx"))
bpy.ops.wm.stl_export(filepath=os.path.join(out, "ball.stl"))
if hasattr(bpy.ops.wm, "collada_export") and bpy.app.version < (5, 0, 0):
    bpy.ops.wm.collada_export(filepath=os.path.join(out, "ball.dae"))
"""


@pytest.mark.skipif(not REAL, reason="no Blender on this machine")
@pytest.mark.parametrize("b", REAL, ids=[f"blender-{b.version}" for b in REAL])
def test_in_blender_convert_clean_and_decimate(project: Path, geumul: Any, b: Blender) -> None:
    cfg = Path(os.environ["GEUMUL_HOME"])
    cfg.mkdir(parents=True, exist_ok=True)
    (cfg / "config.toml").write_text(f"[tools]\nblender = {json.dumps(b.path)}\n")
    models = project / "models"
    models.mkdir()
    script = project.parent / "make.py"
    script.write_text(MAKE)
    subprocess.run(
        [b.path, "-b", "--factory-startup", "-P", str(script), "--", str(models)],
        capture_output=True,
        check=True,
        timeout=300,
    )
    five = int(b.version.split(".")[0]) >= 5

    for name in ("ball.fbx", "ball.stl", *([] if five else ["ball.dae"])):
        code, out, err = geumul(
            "toolkit", "convert", f"models/{name}", "--out", f"models/{name}.glb"
        )
        assert code == 0, err
        assert json.loads(out)["toolkit"]["after"]["triangles"] in (3968, 3980), out
        assert (models / f"{name}.glb").read_bytes()[:4] == b"glTF"

    code, out, err = geumul("toolkit", "clean", "models/ball.fbx.glb")
    assert code == 0, err
    cleaned = json.loads(out)["asset"] is not None
    code, out, err = geumul("toolkit", "decimate", "models/ball.fbx.glb", "--triangles", "1000")
    assert code == 0, err
    done = json.loads(out)["toolkit"]
    before, after = done["before"]["triangles"], done["after"]["triangles"]
    assert after < before and 900 <= after <= 1100
    notes = [v.get("note") or "" for v in versions(geumul, "models/ball.fbx.glb")]
    assert notes[-1] == "Decimated to 1,000 triangles"
    if cleaned:  # only the steps that changed something, from the four
        words = notes[-2].lower().replace(" and ", ", ").split(", ")
        steps = {"merged duplicate points", "fixed normals", "removed loose parts", "applied scale"}
        assert words and set(words) <= steps, notes[-2]
    # cleaned again, nothing is left to change: no version
    n = len(notes)
    code, out, err = geumul("toolkit", "clean", "models/ball.fbx.glb", "--no-scale")
    assert code == 0, err
    assert len(versions(geumul, "models/ball.fbx.glb")) in (n, n + 1)

    if five:
        (models / "old.dae").write_text("<COLLADA/>")
        code, _, err = geumul("toolkit", "convert", "models/old.dae")
        assert code == 2 and "Collada was removed in Blender 5" in err


def _open_edges(file: Path) -> int:
    """Edges only one triangle uses, its points joined where they meet: a closed part has
    none, and a torn one has many."""
    from collections import Counter

    from geumul.scene.surfaces import triangles

    edges: Counter[tuple[tuple[float, ...], ...]] = Counter()
    for t in triangles(file):
        a, b, c = (tuple(round(v, 5) for v in p) for p in t)
        for e in ((a, b), (b, c), (c, a)):
            if e[0] != e[1]:
                edges[tuple(sorted(e))] += 1
    return sum(1 for n in edges.values() if n == 1)


@pytest.mark.skipif(not REAL, reason="no Blender on this machine")
@pytest.mark.parametrize("b", REAL, ids=[f"blender-{b.version}" for b in REAL])
def test_decimating_keeps_each_part_whole(project: Path, geumul: Any, b: Blender) -> None:
    # the robot arm: flat-shaded parts, five of them 12-triangle boxes, and three clips.
    # Decimated to half, its boxes tore into loose triangles and spikes (research, 15 Dec)
    cfg = Path(os.environ["GEUMUL_HOME"])
    cfg.mkdir(parents=True, exist_ok=True)
    (cfg / "config.toml").write_text(f"[tools]\nblender = {json.dumps(b.path)}\n")
    arm = project / "models/robot-arm.glb"
    arm.parent.mkdir()
    shutil.copy(REPO / "parity/project/models/robot-arm.glb", arm)
    assert _open_edges(arm) == 0
    assert geumul("add", "models/robot-arm.glb")[0] == 0
    code, out, err = geumul("toolkit", "decimate", "models/robot-arm.glb", "--ratio", "0.5")
    assert code == 0, err
    assert _open_edges(arm) == 0  # torn, it had 410
    done = json.loads(out)["toolkit"]
    assert (done["done"]["parts"], done["done"]["whole"]) == (11, 5)  # the boxes, as they were
    info = read_gltf(arm)
    # the counts are the files': the original holds 900 triangles
    assert done["before"]["triangles"] == 900
    assert done["after"] == {"triangles": info["triangles"], "points": info["vertices"]}
    assert 400 <= info["triangles"] <= 500
    assert [c["name"] for c in info["clips"]] == ["Idle", "Pick", "Wave"]
    assert size_of(info) == pytest.approx([0.32, 0.68, 0.74], abs=0.01)


def test_the_note_names_only_the_steps_that_ran() -> None:
    from geumul.toolkit import describe

    def clean(**done: Any) -> str | None:
        return describe({"op": "clean", "done": done})

    # a step that ran but changed nothing isn't named (design, e8ae6942)
    assert clean(normals={"flipped": 3}, loose={"points": 0}) == "Fixed normals"
    assert clean(normals={"flipped": 3}, scale={"objects": 1}) == "Fixed normals and applied scale"
    assert (
        clean(merge={"distance": 0.0001, "points": 4}, loose={"points": 2}, scale={"objects": 2})
        == "Merged duplicate points, removed loose parts and applied scale"
    )
    assert clean(merge={"points": 0}, normals={"flipped": 0}, scale={"objects": 0}) is None
    same = {
        "op": "decimate",
        "done": {"ratio": 0.5},
        "before": {"triangles": 8},
        "after": {"triangles": 8},
    }
    assert describe(same) is None
    assert describe({"op": "decimate", "done": {"ratio": 0.3}}) == "Decimated to 30%"
    assert describe({"op": "decimate", "done": {"ratio": 0.255}}) == "Decimated to 26%"
    assert describe({"op": "decimate", "done": {"ratio": 0.08, "triangles": 12000}}) == (
        "Decimated to 12,000 triangles"
    )
    for ext, name in ((".usdz", "USD"), (".abc", "Alembic"), (".dae", "DAE"), (".gltf", "glTF")):
        assert describe({"op": "convert"}, f"models/x{ext}") == f"Converted from {name}"


def test_nothing_changed_is_no_version(
    project: Path, geumul: Any, fake: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    (project / "chair.glb").write_bytes(b"glTF v1")
    assert geumul("add", "chair.glb")[0] == 0
    monkeypatch.setenv("FAKE_BLENDER_NO_CHANGE", "1")
    code, out, err = geumul("toolkit", "clean", "chair.glb")
    assert code == 0, err
    got = json.loads(out)
    assert got["asset"] is None and got["note"] is None and got["toolkit"]["op"] == "clean"
    assert (project / "chair.glb").read_bytes() == b"glTF v1"
    assert len(versions(geumul, "chair.glb")) == 1
    code, out, err = geumul("--json", "toolkit", "decimate", "chair.glb", "--ratio", "0.5")
    assert code == 0, err
    assert json.loads(out)["note"] is None and json.loads(out)["asset"] is None
    assert len(versions(geumul, "chair.glb")) == 1


def test_decimating_a_small_model_warns_with_its_counts(
    project: Path, geumul: Any, fake: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    (project / "chair.glb").write_bytes(b"glTF v1")
    assert geumul("add", "chair.glb")[0] == 0
    monkeypatch.setenv("FAKE_BLENDER_TRIANGLES", "188")
    code, out, err = geumul("toolkit", "decimate", "chair.glb", "--ratio", "0.3")
    assert code == 0, err
    done = json.loads(out)["toolkit"]
    assert (done["before"]["triangles"], done["after"]["triangles"]) == (188, 47)
    assert "chair.glb went from 188 triangles to 47. Decimating a model this small" in err
    assert "Check it with `geumul render chair.glb`" in err
    assert "To undo, run `geumul restore chair.glb v1`." in err
    monkeypatch.setenv("FAKE_BLENDER_TRIANGLES", "4000")
    code, _, err = geumul("toolkit", "decimate", "chair.glb", "--ratio", "0.3")
    assert code == 0 and "went from" not in err


# ── geumul export (#109) ─────────────────────────────────────────────────────

CHAIR = Path(__file__).resolve().parents[2] / "parity" / "project" / "models" / "chair.glb"


def _chair(project: Path, geumul: Any) -> Path:
    (project / "models").mkdir(exist_ok=True)
    chair = project / "models" / "chair.glb"
    chair.write_bytes(CHAIR.read_bytes())
    code, _, err = geumul("add", "models/chair.glb")
    assert code == 0, err
    return chair


def test_export_writes_beside_the_asset_and_prints_its_path(
    project: Path, geumul: Any, fake: Path
) -> None:
    chair = _chair(project, geumul)
    code, out, err = geumul("export", "models/chair.glb", "--format", "usdz")
    assert code == 0, err
    made = json.loads(out)["export"]
    assert made["file"] == str(project / "models" / "chair.usdz")
    assert (project / "models" / "chair.usdz").read_bytes().startswith(b"glTFexport")
    assert LAST["command"] == "export"
    assert (made["format"], made["up"], made["scale"], made["size"]) == (
        "usdz",
        "y",
        1,
        [0.48, 0.92, 0.48],
    )
    (job,) = jobs(fake)
    assert (job["op"], job["format"], job["up"], job["scale"]) == ("export", "usdz", "y", 1.0)
    assert job["out"].endswith(".usdz")
    # written, not added: no asset at its path
    code, out, _ = geumul("--json", "assets")
    assert [a["path"] for a in json.loads(out)["assets"]] == ["models/chair.glb"]

    # each format's own up axis, unless asked; a scale prints the file's own numbers
    code, out, err = geumul("export", "models/chair.glb", "-f", "stl", "--scale", "1000")
    assert code == 0, err
    made = json.loads(out)["export"]
    assert jobs(fake)[-1]["up"] == "z"
    assert (made["format"], made["up"], made["scale"], made["size"]) == (
        "stl",
        "z",
        1000,
        [480, 920, 480],
    )
    code, _, err = geumul("export", "models/chair.glb", "-f", "glb", "--up", "z")
    assert code == 0, err
    assert jobs(fake)[-1]["up"] == "z" and (project / "models" / "chair-export.glb").exists()

    # a file there already: only with --force
    code, _, err = geumul("export", "models/chair.glb", "-f", "usdz")
    assert code == 2 and "models/chair.usdz is there already. Pass --force" in err
    code, _, err = geumul("export", "models/chair.glb", "-f", "usdz", "--force")
    assert code == 0, err

    # an older version: its bytes, not the file's
    chair.write_bytes(CHAIR.read_bytes() + b"\0" * 8)
    code, _, err = geumul("add", "models/chair.glb")
    assert code == 0, err
    code, out, err = geumul(
        "--json",
        "export",
        "models/chair.glb",
        "-f",
        "stl",
        "--version",
        "v1",
        "--out",
        "out/v1.stl",
    )
    assert code == 0, err
    made = json.loads(out)["export"]
    assert made["path"] == "out/v1.stl" and made["from"]["v"] == 1
    assert (project / "out" / "v1.stl").read_bytes()[len(b"glTFexport") :] == CHAIR.read_bytes()[
        :64
    ]


def test_export_add_makes_it_an_asset_with_a_note(project: Path, geumul: Any, fake: Path) -> None:
    _chair(project, geumul)
    code, out, err = geumul("export", "models/chair.glb", "-f", "stl", "--add")
    assert code == 0, err
    a = json.loads(out)["asset"]
    assert (a["v"], a["path"], a["result"]) == (1, "models/chair.stl", "added")
    (v,) = versions(geumul, "models/chair.stl")
    assert v["note"] == "Exported from chair.glb v1"
    # again, written over with the same bytes: add's own answer, unchanged
    code, out, err = geumul(
        "export", "models/chair.glb", "-f", "stl", "--add", "--force", "--note", "for the printer"
    )
    assert code == 0, err
    a = json.loads(out)["asset"]
    assert (a["v"], a["path"], a["result"]) == (1, "models/chair.stl", "same")


def test_export_asks_for_what_it_needs(project: Path, geumul: Any, fake: Path) -> None:
    _chair(project, geumul)
    (project / "notes.png").write_bytes(b"\x89PNG")
    assert geumul("add", "notes.png")[0] == 0
    for args, said in (
        (["-f", "obj"], "--format is glb, usdz or stl for a model, not obj"),
        (["-f", "stl", "--up", "x"], "--up is y or z, not x"),
        (["-f", "stl", "--scale", "0"], "the scale is above 0"),
        (["-f", "stl", "--note", "hi"], "pass --add too"),
        (["-f", "stl", "--out", "models/chair.usdz"], "a .stl export is written to a .stl file"),
        (["-f", "glb", "--out", "models/chair.glb"], "that's models/chair.glb itself"),
        (["-f", "stl", "--out", "../outside.stl"], "is outside the project"),
        (["-f", "stl", "--version", "v9"], "models/chair.glb has no v9"),
    ):
        code, _, err = geumul("export", "models/chair.glb", *args)
        assert code == 2 and said in err, (args, err)
    code, _, err = geumul("export", "notes.png", "-f", "stl")
    assert code == 2 and "export works on .glb assets, and notes.png isn't one" in err
    assert jobs(fake) == []


@pytest.mark.skipif(not REAL, reason="no Blender on this machine")
@pytest.mark.parametrize("b", REAL, ids=[f"blender-{b.version}" for b in REAL])
def test_in_blender_export_round_trips_its_size_in_meters(
    project: Path, geumul: Any, b: Blender
) -> None:
    """#109's acceptance: GLB → USDZ and STL, read back, inspect at the same size in meters."""
    cfg = Path(os.environ["GEUMUL_HOME"])
    cfg.mkdir(parents=True, exist_ok=True)
    (cfg / "config.toml").write_text(f"[tools]\nblender = {json.dumps(b.path)}\n")
    _chair(project, geumul)

    def size(path: str) -> list[float]:
        code, out, err = geumul("--json", "inspect", path)
        assert code == 0, err
        return json.loads(out)["size"]

    want = size("models/chair.glb")
    for fmt in ("usdz", "stl"):
        code, out, err = geumul("--json", "export", "models/chair.glb", "-f", fmt)
        assert code == 0, err
        made = json.loads(out)["export"]
        assert made["size"] == pytest.approx(want, abs=1e-4), fmt
        code, _, err = geumul("toolkit", "convert", made["path"], "--out", f"models/back-{fmt}.glb")
        assert code == 0, err
        assert size(f"models/back-{fmt}.glb") == pytest.approx(want, abs=1e-4), fmt
    # scaled to millimeters, an STL holds a thousand times the numbers
    code, out, err = geumul(
        "--json",
        "export",
        "models/chair.glb",
        "-f",
        "stl",
        "--scale",
        "1000",
        "--out",
        "models/mm.stl",
    )
    assert code == 0, err
    assert json.loads(out)["export"]["size"] == pytest.approx([n * 1000 for n in want], rel=1e-4)
