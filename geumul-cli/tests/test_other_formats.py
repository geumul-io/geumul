# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""#108: STL, OBJ, FBX and USD models in the viewer, thumbnails, `geumul render` and `geumul
inspect`. STL and OBJ are read as they are (scene/meshes.py here, three.js in the page); FBX
and USD through a GLB the toolkit's Blender makes once per version (assets/display.py).

A stand-in Blender writes a real one-triangle GLB, so this runs where there's no Blender (CI)."""

from __future__ import annotations

import asyncio
import json
import os
import struct
import subprocess
import sys
from collections.abc import Awaitable, Callable
from pathlib import Path
from typing import Any

import aiohttp
import pytest

from geumul.assets import display
from geumul.assets.derived import model_stats
from geumul.assets.objects import hash_file
from geumul.home import register_project
from geumul.render.jobs import model_scene
from geumul.scene.meshes import read_mesh
from geumul.server.app import AppServer, start_app_server
from geumul.setup.blender import Blender, find_blenders
from geumul.toolkit import NoBlender


def glb(points: list[tuple[float, float, float]]) -> bytes:
    """A GLB of one mesh: ``points`` as triangles, with min and max as glTF asks."""
    data = b"".join(struct.pack("<3f", *p) for p in points)
    lo = [min(p[i] for p in points) for i in range(3)]
    hi = [max(p[i] for p in points) for i in range(3)]
    doc = {
        "asset": {"version": "2.0"},
        "scenes": [{"nodes": [0]}],
        "nodes": [{"name": "part", "mesh": 0}],
        "meshes": [{"name": "part", "primitives": [{"attributes": {"POSITION": 0}}]}],
        "accessors": [
            {
                "bufferView": 0,
                "componentType": 5126,
                "count": len(points),
                "type": "VEC3",
                "min": lo,
                "max": hi,
            }
        ],
        "bufferViews": [{"buffer": 0, "byteLength": len(data)}],
        "buffers": [{"byteLength": len(data)}],
    }
    text = json.dumps(doc).encode()
    text += b" " * (-len(text) % 4)
    data += b"\0" * (-len(data) % 4)
    body = (
        struct.pack("<II", len(text), 0x4E4F534A)
        + text
        + struct.pack("<II", len(data), 0x004E4942)
        + data
    )
    return b"glTF" + struct.pack("<II", 2, 12 + len(body)) + body


#: What the stand-in Blender writes: one triangle, 2 m wide and 1 m tall.
SHOWN = glb([(0, 0, 0), (2, 0, 0), (0, 1, 0)])

FAKE = """#!{python}
import json, os, sys
if "--version" in sys.argv:
    print("Blender 4.5.17 LTS")
    sys.exit(0)
job = json.loads(sys.argv[sys.argv.index("--") + 1])
with open(os.environ["FAKE_BLENDER_LOG"], "a") as f:
    f.write(json.dumps(job) + "\\n")
if open(job["in"], "rb").read().startswith(b"broken"):
    print("GEUMUL_ERROR Blender couldn't read in.fbx")
    sys.exit(1)
open(job["out"], "wb").write(open(os.environ["FAKE_BLENDER_GLB"], "rb").read())
print("GEUMUL_RESULT " + json.dumps({{"op": "convert", "done": {{}}, "before": {{"triangles": 1, "points": 3}}, "after": {{"triangles": 1, "points": 3}}, "blender": "4.5.17 LTS"}}))
"""


@pytest.fixture(autouse=True)
def no_blender_cache(monkeypatch: pytest.MonkeyPatch) -> None:
    """Whether Blender is here is looked up once a minute: each test looks again."""
    monkeypatch.setattr(display, "_blender", {})


@pytest.fixture
def blender(home: Path, tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    """A stand-in Blender as [tools] blender; returns the log of the jobs it ran."""
    exe = tmp_path / "bin" / "blender"
    exe.parent.mkdir()
    exe.write_text(FAKE.format(python=sys.executable))
    exe.chmod(0o755)
    shown = tmp_path / "shown.glb"
    shown.write_bytes(SHOWN)
    cfg = Path(os.environ["GEUMUL_HOME"])
    cfg.mkdir(parents=True, exist_ok=True)
    (cfg / "config.toml").write_text(f"[tools]\nblender = {json.dumps(str(exe))}\n")
    log = tmp_path / "blender-jobs.jsonl"
    monkeypatch.setenv("FAKE_BLENDER_LOG", str(log))
    monkeypatch.setenv("FAKE_BLENDER_GLB", str(shown))
    return log


def runs(log: Path) -> int:
    return len(log.read_text().splitlines()) if log.exists() else 0


def box_triangles(w: float, d: float, h: float) -> list[tuple[tuple[float, float, float], ...]]:
    """A box w (x) by d (y) by h (z), Z-up as an STL is: 12 triangles."""
    c = [(x, y, z) for x in (0, w) for y in (0, d) for z in (0, h)]
    quads = [(0, 1, 3, 2), (4, 6, 7, 5), (0, 4, 5, 1), (2, 3, 7, 6), (0, 2, 6, 4), (1, 5, 7, 3)]
    return [t for q in quads for t in ((c[q[0]], c[q[1]], c[q[2]]), (c[q[0]], c[q[2]], c[q[3]]))]


def binary_stl(tris: list[tuple[tuple[float, float, float], ...]]) -> bytes:
    out = b"solid but binary".ljust(80, b" ") + struct.pack("<I", len(tris))
    for t in tris:
        out += struct.pack("<3f", 0, 0, 0) + b"".join(struct.pack("<3f", *p) for p in t) + b"\0\0"
    return out


def text_stl(tris: list[tuple[tuple[float, float, float], ...]]) -> str:
    lines = ["solid box"]
    for t in tris:
        lines += [
            "facet normal 0 0 0",
            " outer loop",
            *(f"  vertex {x} {y} {z}" for x, y, z in t),
            " endloop",
            "endfacet",
        ]
    return "\n".join([*lines, "endsolid box", ""])


OBJ = """# two objects: a quad and a triangle, one with each material
v 0 0 0
v 1 0 0
v 1 2 0
v 0 2 0
v 0 0 3
o panel
usemtl wood
f 1/1/1 2/2/1 3/3/1 4/4/1
g peg
usemtl steel
f -1 -2 -4
"""


# ── STL and OBJ, read without Blender ────────────────────────────────────────


def test_an_stl_binary_or_text_is_read_z_up_and_stood_y_up(tmp_path: Path) -> None:
    tris = box_triangles(1, 2, 3)
    (tmp_path / "box.stl").write_bytes(binary_stl(tris))
    (tmp_path / "text.stl").write_text(text_stl(tris))
    for name in ("box.stl", "text.stl"):
        g = read_mesh(tmp_path / name)
        assert (g["triangles"], g["vertices"]) == (12, 36), name
        # 1 wide, 3 tall once stood up, 2 deep: (x, y, z) → (x, z, -y)
        assert [g["max"][i] - g["min"][i] for i in range(3)] == [1, 3, 2], name
        assert g["min"][2] == -2


def test_an_obj_is_its_objects_split_into_triangles_with_their_materials(tmp_path: Path) -> None:
    (tmp_path / "parts.obj").write_text(OBJ)
    g = read_mesh(tmp_path / "parts.obj")
    assert [(n["name"], n["triangles"], n["materials"]) for n in g["nodes"]] == [
        ("panel", 2, ["wood"]),
        ("peg", 1, ["steel"]),
    ]
    assert [m["name"] for m in g["materials"]] == ["wood", "steel"]
    assert (g["triangles"], g["vertices"]) == (3, 9)
    assert [g["max"][i] - g["min"][i] for i in range(3)] == [1, 2, 3]


def test_a_file_that_isnt_one_says_so(tmp_path: Path, project: Path, geumul: Any) -> None:
    (project / "bad.stl").write_text("hello")
    (project / "bad.obj").write_text("v 1 2\nf 1 2 3\n")
    code, _out, err = geumul("inspect", "bad.stl")
    assert (code, err.strip().splitlines()[-1]) == (2, "[geumul] error: bad.stl isn't an STL file")
    code, _out, err = geumul("inspect", "bad.obj")
    assert code == 2 and "has a point that isn't three numbers" in err


def test_inspect_reads_an_stl_and_an_obj(project: Path, geumul: Any) -> None:
    (project / "box.stl").write_bytes(binary_stl(box_triangles(1, 2, 3)))
    (project / "parts.obj").write_text(OBJ)
    code, out, err = geumul("inspect", "box.stl")
    assert code == 0, err
    data = json.loads(out)
    assert (data["file"], data["format"], data["bytes"]) == (str(project / "box.stl"), "stl", 684)
    assert data["size"] == [1, 3, 2]  # z-up, stood y-up
    assert data["read"] == {"by": "geumul", "up": "z", "units": "m"}
    objects = sum(1 for n in data["nodes"] if n["triangles"] is not None)
    assert (data["triangles"], data["vertices"], objects) == (12, 36, 1)
    code, out, err = geumul("--json", "inspect", "parts.obj")
    assert code == 0, err
    data = json.loads(out)
    assert (data["format"], data["triangles"], data["size"]) == ("obj", 3, [1, 2, 3])


def test_a_versions_stats_read_an_stl(project: Path, geumul: Any) -> None:
    (project / "box.stl").write_bytes(binary_stl(box_triangles(1, 2, 3)))
    code, _out, err = geumul("add", "box.stl")
    assert code == 0, err
    h, _ = hash_file(project / "box.stl")
    stats = model_stats(project, h, "box.stl")
    assert stats and (stats["triangles"], stats["size"]) == (12, [1, 3, 2])


def test_a_model_render_names_its_stl(project: Path) -> None:
    raw, scene = model_scene("models/box.stl")
    assert scene["objects"]["model"]["source"] == "models/box.stl"
    assert raw["objects"]["model"]["source"] == "models/box.stl"


# ── FBX and USD, through Blender ─────────────────────────────────────────────


def test_an_fbx_is_shown_by_a_glb_made_once(project: Path, blender: Path, geumul: Any) -> None:
    (project / "rig.fbx").write_bytes(b"Kaydara FBX")
    shown = display.display_file(project, project / "rig.fbx")
    assert shown.read_bytes() == SHOWN
    assert shown.parent == project / ".geumul" / "display"
    # the folder is out of git even where .geumul/.gitignore predates it
    assert (shown.parent / ".gitignore").read_text().splitlines()[-1] == "*"
    # the working file is read where it is, so a USD's references beside it resolve
    assert json.loads(blender.read_text())["in"] == str(project / "rig.fbx")
    assert display.display_file(project, project / "rig.fbx") == shown
    assert runs(blender) == 1
    code, out, err = geumul("inspect", "rig.fbx")
    assert code == 0, err
    data = json.loads(out)
    assert (data["file"], data["format"], data["bytes"]) == (str(project / "rig.fbx"), "fbx", 11)
    assert runs(blender) == 1


def test_what_blender_cant_read_is_said_again_without_running_it(
    project: Path, blender: Path, geumul: Any
) -> None:
    (project / "bad.usdz").write_bytes(b"broken")
    for _ in range(2):
        code, _out, err = geumul("inspect", "bad.usdz")
        assert (code, err.strip()) == (2, "[geumul] error: Blender couldn't read in.fbx")
    assert runs(blender) == 1


def test_without_blender_an_fbx_says_how_to_get_it(project: Path, geumul: Any) -> None:
    (project / "rig.fbx").write_bytes(b"Kaydara FBX")
    code, _out, err = geumul("inspect", "rig.fbx")
    assert code == 2
    assert err.strip() == (
        "[geumul] error: reading FBX files needs Blender. "
        "Run `geumul install --blender` to download Blender 4.5 LTS"
    )
    with pytest.raises(NoBlender):
        display.display_file(project, project / "rig.fbx")
    assert not (project / ".geumul" / "display").exists()


# ── the server: thumbnails, the viewer's GLB, project files ──────────────────


@pytest.fixture
def served(
    project: Path, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, geumul: Any
) -> dict[str, Any]:
    web = tmp_path / "web"
    web.mkdir()
    (web / "index.html").write_text("<!doctype html><title>geumul</title>")
    monkeypatch.setenv("GEUMUL_WEB_DIR", str(web))
    (project / "models").mkdir()
    (project / "models" / "box.stl").write_bytes(binary_stl(box_triangles(1, 2, 3)))
    (project / "models" / "rig.fbx").write_bytes(b"Kaydara FBX")
    (project / "models" / "rig.blend").write_bytes(b"BLENDER")
    code, out, err = geumul("--json", "add", "models/")
    assert code == 0, err
    ids = {a["path"]: a["id"] for a in json.loads(out)["assets"]}
    p = register_project(project)
    assert p
    return {"slug": p["slug"], "root": project, "ids": ids}


def run(test: Callable[[AppServer, aiohttp.ClientSession], Awaitable[None]]) -> None:
    async def go() -> None:
        server = await start_app_server(port=0)
        try:
            async with aiohttp.ClientSession() as s:
                await test(server, s)
        finally:
            await server.close()

    asyncio.run(go())


async def listing(server: AppServer, s: aiohttp.ClientSession, slug: str) -> dict[str, Any]:
    r = await s.get(f"{server.url}api/projects/{slug}/assets")
    assert r.status == 200
    return {a["path"]: a for a in (await r.json())["assets"]}


def test_without_blender_an_fbx_has_no_thumbnail_and_the_viewer_hears_why(
    served: dict[str, Any],
) -> None:
    base = f"api/projects/{served['slug']}"

    async def t(server: AppServer, s: aiohttp.ClientSession) -> None:
        rows = await listing(server, s, served["slug"])
        assert rows["models/box.stl"]["thumb"]  # read in the page, no Blender needed
        assert rows["models/box.stl"]["stats"]["triangles"] == 12
        assert rows["models/rig.fbx"]["thumb"] is None
        assert rows["models/rig.blend"]["thumb"] is None
        fbx = served["ids"]["models/rig.fbx"]
        r = await s.get(f"{server.url}{base}/assets/{fbx}/v/1?as=glb")
        assert r.status == 503
        assert (await r.json())["error"].startswith("reading FBX files needs Blender.")
        r = await s.get(f"{server.url}{base}/files/models/rig.fbx?as=glb")
        assert r.status == 503
        # an STL is served as it is, for three.js to read
        r = await s.get(f"{server.url}{base}/files/models/box.stl")
        assert (r.status, len(await r.read())) == (200, 684)
        r = await s.get(f"{server.url}{base}/assets/{served['ids']['models/box.stl']}/v/1?as=glb")
        assert (r.status, (await r.json())["error"]) == (400, "as=glb is for an FBX or USD version")

    run(t)


def test_with_blender_an_fbx_is_viewed_and_pictured_by_its_glb(
    served: dict[str, Any], blender: Path
) -> None:
    base = f"api/projects/{served['slug']}"

    async def t(server: AppServer, s: aiohttp.ClientSession) -> None:
        rows = await listing(server, s, served["slug"])
        assert rows["models/rig.fbx"]["thumb"]
        assert rows["models/rig.fbx"]["stats"] is None  # not until its GLB is made
        fbx = served["ids"]["models/rig.fbx"]
        r = await s.get(f"{server.url}{base}/assets/{fbx}/v/1?as=glb")
        assert (r.status, r.headers["Content-Type"]) == (200, "model/gltf-binary")
        assert await r.read() == SHOWN
        r = await s.get(f"{server.url}{base}/files/models/rig.fbx?as=glb")
        assert (r.status, await r.read()) == (200, SHOWN)
        # the version and the working file are the same bytes: one GLB, one Blender run
        assert runs(blender) == 1
        rows = await listing(server, s, served["slug"])
        assert rows["models/rig.fbx"]["stats"]["size"] == [2, 1, 0]

    run(t)


# ── end to end, in every real Blender here (skipped where there's none) ──────

REAL: list[Blender] = find_blenders()

MAKE = """
import bpy, sys
out = sys.argv[sys.argv.index("--") + 1]
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.mesh.primitive_cube_add(size=2, location=(0, 0, 1))
if out.endswith(".fbx"):
    bpy.ops.export_scene.fbx(filepath=out)
else:
    bpy.ops.wm.usd_export(filepath=out)
"""


@pytest.mark.parametrize("ext", [".usdz", ".fbx"])
@pytest.mark.parametrize("real", REAL or [None], ids=lambda b: b.version if b else "none")
def test_a_real_blender_shows_a_usdz_and_an_fbx(
    real: Blender | None, ext: str, project: Path, tmp_path: Path, geumul: Any
) -> None:
    if real is None:
        pytest.skip("no Blender on this machine")
    script = tmp_path / "make.py"
    script.write_text(MAKE)
    model = project / f"cube{ext}"
    subprocess.run(
        [real.path, "-b", "--factory-startup", "-noaudio", "-P", str(script), "--", str(model)],
        check=True,
        capture_output=True,
    )
    cfg = Path(os.environ["GEUMUL_HOME"])
    cfg.mkdir(parents=True, exist_ok=True)
    (cfg / "config.toml").write_text(f"[tools]\nblender = {json.dumps(real.path)}\n")
    code, out, err = geumul("--json", "inspect", model.name)
    assert code == 0, err
    data = json.loads(out)
    assert data["triangles"] == 12
    assert [round(n, 3) for n in data["size"]] == [2, 2, 2]


# ── an OBJ's MTL files (lead's follow-up to #108) ───────────────────────────

SIGN = """mtllib ../outside.mtl
mtllib /etc/abs.mtl
mtllib mats\\sign.mtl
v 0 0 0
v 1 0 0
v 1 1 0
v 0 1 0
o board
usemtl board
f 1 2 3 4
o pane
usemtl glass
f 1 2 3
o plain
usemtl bad
f 2 3 4
"""

MTL = """# as an exporter writes it, with a Windows path and map options
newmtl board
Kd 1 1 1
Ns 10
map_Kd -s 1 1 1 -bm 0.5 textures\\wood grain.png

newmtl glass
Kd 0.9 0.1 0.1
Tr 0.25
"""


def test_an_objs_mtl_inside_the_project_gives_its_materials_their_looks(
    project: Path, geumul: Any
) -> None:
    (project / "models" / "mats").mkdir(parents=True)
    (project / "models" / "sign.obj").write_text(SIGN)
    (project / "models" / "mats" / "sign.mtl").write_text(MTL)
    # outside the project: never read, so "bad" stays plain
    (project.parent / "outside.mtl").write_text("newmtl bad\nKd 0 1 0\n")
    (project / "outside.mtl").write_text(
        "newmtl bad\nKd 0 1 0\n"
    )  # ../ from models/ is the top: inside
    g = read_mesh(project / "models" / "sign.obj", root=project)
    mats = {m["name"]: m for m in g["materials"]}
    assert mats["board"]["texture"] == "textures/wood grain.png"
    assert (mats["board"]["baseColor"], mats["board"]["roughness"]) == ("#ffffff", 0.408)
    assert (mats["glass"]["baseColor"], mats["glass"]["alpha"]) == ("#e61a1a", 0.75)
    assert mats["glass"]["alphaMode"] == "BLEND"
    assert mats["bad"]["baseColor"] == "#00ff00"
    # one folder further down, ../outside.mtl leaves the project and isn't read
    (project / "models" / "deep").mkdir()
    (project / "models" / "deep" / "sign.obj").write_text(SIGN.replace("../", "../../../"))
    g = read_mesh(project / "models" / "deep" / "sign.obj", root=project)
    assert {m["name"]: m["baseColor"] for m in g["materials"]}["bad"] == "#ffffff"
    # without a project (a version's bytes), only the names
    g = read_mesh(project / "models" / "sign.obj")
    assert [m.get("texture") for m in g["materials"]] == [None, None, None]
    code, out, err = geumul("inspect", "models/sign.obj")
    assert code == 0, err
    textures = [m.get("texture") for m in json.loads(out)["materials"]]
    assert "textures/wood grain.png" in textures


def test_the_page_reads_an_objs_mtl_and_textures_from_the_project(served: dict[str, Any]) -> None:
    base = f"api/projects/{served['slug']}/files"
    (served["root"] / "models" / "sign.mtl").write_text(MTL)
    (served["root"] / "models" / "wood.bmp").write_bytes(b"BM")

    async def t(server: AppServer, s: aiohttp.ClientSession) -> None:
        r = await s.get(f"{server.url}{base}/models/sign.mtl")
        assert (r.status, await r.text()) == (200, MTL)
        r = await s.get(f"{server.url}{base}/models/wood.bmp")
        assert r.status == 200
        r = await s.get(
            aiohttp.client.URL(f"{server.url}{base}/models/%2e%2e/%2e%2e/x.mtl", encoded=True)
        )
        assert r.status in (403, 404)

    run(t)
