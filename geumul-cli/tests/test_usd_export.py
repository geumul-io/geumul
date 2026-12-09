# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""`geumul export <scene> --usdz`, the 0.1.4 USD step 6: one package other tools open
whole. Shapes become meshes, a GLB model is a payload of its own .usdz, the camera
stands where the studio's would, the environment's image goes in as EXR, and a shot is
baked to one time sample a frame. Blender makes a model's .usdz; these tests make one
with usd-core instead, so they run without it."""

from __future__ import annotations

import json
import math
import shutil
import struct
import zlib
from pathlib import Path

import pytest

pytest.importorskip("pxr")

from pxr import Gf, Sdf, Usd, UsdGeom, UsdLux, UsdUtils  # noqa: E402

from geumul.scene import jsonc, usd_export  # noqa: E402
from geumul.toolkit.export import without_clips  # noqa: E402

REPO = Path(__file__).resolve().parents[2]
STUDIO = REPO / "web/public/hdri/studio.exr"


def parse(file: Path) -> dict:
    return jsonc.parse(file.read_text(encoding="utf-8"), allow_trailing_comma=True)


def opened(file: Path) -> Usd.Stage:
    stage = Usd.Stage.Open(str(file))
    assert stage, file
    return stage


# ── shapes ────────────────────────────────────────────────────────────────────


def test_every_face_of_a_shape_mesh_faces_out(tmp_path: Path) -> None:
    """Winding counterclockwise seen from outside, as USD's default (rightHanded) has it:
    the sphere's poles too, where a quad has two of its points in one place."""
    stage = Usd.Stage.CreateInMemory()
    for kind, build in [
        ("box", {"primitive": "box", "size": 2}),
        ("sphere", {"primitive": "sphere", "radius": 1}),
        ("cylinder", {"primitive": "cylinder", "radius": 1, "height": 2}),
        ("cone", {"primitive": "cone", "radius": 1, "height": 2}),
        ("torus", {"primitive": "torus", "radius": 1, "tube": 0.25}),
    ]:
        prim = stage.DefinePrim(f"/{kind}", {"box": "Cube"}.get(kind, "Xform"))
        if kind == "box":
            prim.CreateAttribute("size", Sdf.ValueTypeNames.Double).Set(2.0)
        elif kind != "torus":
            prim.CreateAttribute("radius", Sdf.ValueTypeNames.Double).Set(1.0)
            if kind != "sphere":
                prim.CreateAttribute("height", Sdf.ValueTypeNames.Double).Set(2.0)
        assert usd_export.as_mesh(prim, build, {"units": "m"}), kind
        mesh = UsdGeom.Mesh(prim)
        assert prim.GetTypeName() == "Mesh"
        pts = mesh.GetPointsAttr().Get()
        counts, idx = mesh.GetFaceVertexCountsAttr().Get(), mesh.GetFaceVertexIndicesAttr().Get()
        center = Gf.Vec3d(0, 0, 0) if kind != "torus" else None
        at = 0
        for n in counts:
            q = [Gf.Vec3d(pts[i]) for i in idx[at : at + n]]
            at += n
            normal = max(
                (
                    Gf.Cross(q[b] - q[a], q[c] - q[a])
                    for a, b, c in [(0, 1, 2), (0, 2, 3), (1, 2, 3)][: n - 2]
                ),
                key=lambda v: v.GetLength(),
            )
            mid = sum(q, Gf.Vec3d(0, 0, 0)) / n
            if center is None:  # a torus: out is away from the ring through the tube's middle
                ring = Gf.Vec3d(mid[0], mid[1], 0)
                core = ring.GetNormalized() * 1.0 if ring.GetLength() > 0 else ring
            else:
                core = center
            assert Gf.Dot(normal, mid - core) > 0, (kind, mid)


def test_a_shape_with_no_mesh_is_left_as_it_is() -> None:
    stage = Usd.Stage.CreateInMemory()
    prim = stage.DefinePrim("/x", "Xform")
    assert not usd_export.as_mesh(prim, {"primitive": "teapot"}, {"units": "m"})
    assert prim.GetTypeName() == "Xform"


# ── models ────────────────────────────────────────────────────────────────────


def test_a_still_export_takes_the_clips_out_and_leaves_the_rest() -> None:
    """Blender's glTF importer leaves a clip on, so a .usdz of the ball would hold it at
    the top of its bounce."""
    glb = (REPO / "parity/project/models/ball.glb").read_bytes()
    out = without_clips(glb)
    n = struct.unpack("<I", out[12:16])[0]
    doc = json.loads(out[20 : 20 + n])
    assert "animations" not in doc
    assert struct.unpack("<I", out[8:12])[0] == len(out)
    assert n % 4 == 0
    old_n = struct.unpack("<I", glb[12:16])[0]
    assert out[20 + n :] == glb[20 + old_n :]  # the binary chunk, byte for byte
    assert json.loads(glb[20 : 20 + old_n])["meshes"] == doc["meshes"]
    assert without_clips(out) == out
    assert without_clips(b"not a glb") == b"not a glb"


def test_glb_sources_names_only_glb_models() -> None:
    raw = {
        "objects": {
            "arm": {"source": "models/robot-arm.glb"},
            "bot": {"source": "robots/r.urdf"},
            "box": {"build": {"primitive": "box"}},
        }
    }
    assert usd_export.glb_sources(raw) == {"arm": "models/robot-arm.glb"}


def test_chosen_applies_a_variant_and_drops_variants_and_shots() -> None:
    raw = parse(REPO / "parity/project/scenes/lineup.scene.json")
    got = usd_export.chosen(raw, "red")
    assert "variants" not in got and "shots" not in got
    assert got["materials"]["paint"]["baseColor"] == "#d0402f"
    with pytest.raises(ValueError, match='no variant "blue"'):
        usd_export.chosen(raw, "blue")


# ── the environment's image ───────────────────────────────────────────────────


def _hdr(file: Path, w: int, h: int, pixel) -> None:
    """A flat (unencoded) Radiance file."""
    rows = bytearray()
    for y in range(h):
        for x in range(w):
            r, g, b = pixel(x, y)
            top = max(r, g, b)
            if top < 1e-32:
                rows += bytes(4)
                continue
            m, e = math.frexp(top)
            f = m * 256 / top
            rows += bytes([int(r * f), int(g * f), int(b * f), e + 128])
    file.write_bytes(
        b"#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n\n" + f"-Y {h} +X {w}\n".encode() + bytes(rows)
    )


def _exr_pixels(file: Path) -> tuple[int, int, list[float]]:
    """Reads back write_exr's own kind of file: ZIP scanline blocks of half B, G, R."""
    data = file.read_bytes()
    assert data[:4] == bytes([0x76, 0x2F, 0x31, 0x01])
    at, attrs = 8, {}
    while data[at] != 0:
        name_end = data.index(0, at)
        type_end = data.index(0, name_end + 1)
        size = struct.unpack("<i", data[type_end + 1 : type_end + 5])[0]
        attrs[data[at:name_end].decode()] = data[type_end + 5 : type_end + 5 + size]
        at = type_end + 5 + size
    at += 1
    assert attrs["compression"] == b"\x03"  # ZIP, 16 lines a block
    x0, y0, x1, y1 = struct.unpack("<4i", attrs["dataWindow"])
    w, h = x1 - x0 + 1, y1 - y0 + 1
    blocks = (h + 15) // 16
    offsets = struct.unpack(f"<{blocks}Q", data[at : at + 8 * blocks])
    rgb: list[float] = []
    for off in offsets:
        y, n = struct.unpack("<ii", data[off : off + 8])
        lines = min(16, h - y)
        raw = data[off + 8 : off + 8 + n]
        if n < lines * w * 6:
            t = bytearray(zlib.decompress(raw))
            for k in range(1, len(t)):
                t[k] = (t[k - 1] + t[k] - 128) & 0xFF
            half = (len(t) + 1) // 2
            raw = bytes(b for pair in zip(t[:half], t[half:], strict=False) for b in pair)
        for line in range(lines):
            vals = struct.unpack(f"<{3 * w}e", raw[line * w * 6 : (line + 1) * w * 6])
            b, g, r = vals[:w], vals[w : 2 * w], vals[2 * w :]
            for x in range(w):
                rgb += [r[x], g[x], b[x]]
    return w, h, rgb


def test_an_hdr_becomes_an_exr_with_the_same_light(tmp_path: Path) -> None:
    """A package refuses .hdr; geumul's own overcast, sunset and warehouse are .hdr."""

    def pixel(x: int, y: int) -> tuple[float, float, float]:
        return (0.5 + x, 2.0 * y + 0.25, 40.0 if (x, y) == (3, 1) else 0.0)

    _hdr(tmp_path / "sky.hdr", 5, 3, pixel)
    w, h, rgb = usd_export.read_hdr(tmp_path / "sky.hdr")
    assert (w, h) == (5, 3)
    exr = usd_export.hdri_as_exr(tmp_path / "sky.hdr", tmp_path / "out")
    assert exr.name == "sky.exr"
    ew, eh, back = _exr_pixels(exr)
    assert (ew, eh) == (5, 3)
    for y in range(3):
        for x in range(5):
            want = pixel(x, y)
            got = back[(y * 5 + x) * 3 : (y * 5 + x) * 3 + 3]
            for a, b in zip(got, want, strict=True):
                assert a == pytest.approx(b, rel=0.01, abs=0.01)


def test_an_exr_goes_in_as_it_is(tmp_path: Path) -> None:
    assert usd_export.hdri_as_exr(STUDIO, tmp_path) == STUDIO


def test_the_studio_environment_is_a_real_image() -> None:
    w, h, rgb = _exr_pixels(STUDIO)
    assert (w, h) == (512, 256)
    assert max(rgb) > 10  # its lights
    assert min(rgb) >= 0


# ── the package ───────────────────────────────────────────────────────────────


def test_the_example_scene_packages_whole(tmp_path: Path) -> None:
    raw = parse(REPO / "parity/project/scenes/example.scene.json")
    raw.pop("shots", None)  # still: a shot's own test is below
    out = tmp_path / "example.usdz"
    built = usd_export.build(raw, out, models={}, hdri=STUDIO)
    assert built.objects == 4 and built.left_out == [] and built.hdri == "studio.exr"

    assert out.is_file()
    stage = opened(out)
    assert stage.GetDefaultPrim().GetPath() == Sdf.Path("/World")
    assert UsdGeom.GetStageUpAxis(stage) == UsdGeom.Tokens.y
    for child in stage.GetPrimAtPath("/World/Objects").GetChildren():
        shape = next(p for p in Usd.PrimRange(child) if p.IsA(UsdGeom.Gprim))
        assert shape.GetTypeName() == "Mesh", child.GetPath()

    dome = UsdLux.DomeLight(stage.GetPrimAtPath("/World/Environment"))
    tex = dome.GetTextureFileAttr().Get()
    assert tex.path == "./hdri/studio.exr"
    assert dome.GetTextureFormatAttr().Get() == "latlong"

    cam = UsdGeom.Camera(stage.GetPrimAtPath("/World/Camera"))
    near, far = cam.GetClippingRangeAttr().Get()
    mpu = UsdGeom.GetStageMetersPerUnit(stage)
    assert near * mpu == pytest.approx(0.01) and far * mpu == pytest.approx(1000)
    assert (
        cam.GetHorizontalApertureAttr().Get() / cam.GetVerticalApertureAttr().Get()
        == pytest.approx(4 / 3)
    )
    # placed by view and fit: the scene fills the frame, centered
    gc = cam.GetCamera(Usd.TimeCode.Default())
    m = gc.frustum.ComputeViewMatrix() * gc.frustum.ComputeProjectionMatrix()
    xs, ys = [], []
    xc = UsdGeom.XformCache()
    for p in Usd.PrimRange(stage.GetPrimAtPath("/World/Objects")):
        if p.IsA(UsdGeom.Mesh):
            w = xc.GetLocalToWorldTransform(p)
            for q in UsdGeom.Mesh(p).GetPointsAttr().Get():
                v = m.Transform(w.Transform(Gf.Vec3d(q)))
                xs.append(v[0])
                ys.append(v[1])
    assert max(max(xs), -min(xs), max(ys), -min(ys)) == pytest.approx(0.8, abs=0.08)
    assert (max(xs) + min(xs)) / 2 == pytest.approx(0, abs=0.1)

    assert usd_export.check(out) == []


def _model(file: Path, meters: float) -> None:
    """A model's .usdz as Blender makes one: Y up, a 1-unit box sitting on the ground."""
    usda = file.with_suffix(".usda")
    stage = Usd.Stage.CreateNew(str(usda))
    UsdGeom.SetStageUpAxis(stage, UsdGeom.Tokens.y)
    UsdGeom.SetStageMetersPerUnit(stage, meters)
    root = UsdGeom.Xform.Define(stage, "/root")
    stage.SetDefaultPrim(root.GetPrim())
    box = UsdGeom.Mesh.Define(stage, "/root/box")
    pts = [(x, y, z) for y in (0, 1) for z in (-0.5, 0.5) for x in (-0.5, 0.5)]
    box.CreatePointsAttr([Gf.Vec3f(*p) for p in pts])
    box.CreateFaceVertexCountsAttr([4] * 6)
    box.CreateFaceVertexIndicesAttr(
        [0, 1, 3, 2, 4, 6, 7, 5, 0, 4, 5, 1, 2, 3, 7, 6, 0, 2, 6, 4, 1, 5, 7, 3]
    )
    box.CreateExtentAttr([Gf.Vec3f(-0.5, 0, -0.5), Gf.Vec3f(0.5, 1, 0.5)])
    stage.Save()
    assert UsdUtils.CreateNewUsdzPackage(Sdf.AssetPath(str(usda)), str(file))


def test_a_model_is_a_payload_in_the_scenes_units(tmp_path: Path) -> None:
    raw = parse(REPO / "parity/project/scenes/lineup.scene.json")  # in cm
    _model(tmp_path / "arm.usdz", 1.0)
    _model(tmp_path / "ball.usdz", 1.0)
    models = {
        "models/robot-arm.glb": usd_export.Model(tmp_path / "arm.usdz", 1.0),
        "models/ball.glb": usd_export.Model(tmp_path / "ball.usdz", 1.0),
    }
    out = tmp_path / "lineup.usdz"
    built = usd_export.build(raw, out, models=models, hdri=STUDIO, variant="red")
    assert sorted(built.models) == ["models/ball.glb", "models/robot-arm.glb"]
    assert built.variant == "red"

    stage = opened(out)
    holder = stage.GetPrimAtPath("/World/Objects/arm/model")
    assert holder.HasAuthoredPayloads()
    assert stage.GetPrimAtPath("/World/Objects/arm/model/box").IsA(UsdGeom.Mesh)
    # a meter's box, in a centimeters scene: 100 units tall, at the arm's place
    box = UsdGeom.BBoxCache(Usd.TimeCode.Default(), [UsdGeom.Tokens.default_]).ComputeWorldBound(
        holder
    )
    lo, hi = box.ComputeAlignedRange().GetMin(), box.ComputeAlignedRange().GetMax()
    assert hi[1] - lo[1] == pytest.approx(100)
    assert (lo[0] + hi[0]) / 2 == pytest.approx(-30)
    # the ball is scaled by its object, 0.6
    ball = UsdGeom.BBoxCache(Usd.TimeCode.Default(), [UsdGeom.Tokens.default_]).ComputeWorldBound(
        stage.GetPrimAtPath("/World/Objects/ball")
    )
    assert ball.ComputeAlignedRange().GetSize()[1] == pytest.approx(60)

    assert usd_export.check(out) == []


def test_a_model_left_out_says_why(tmp_path: Path) -> None:
    raw = {
        "geumul": 1,
        "objects": {
            "bot": {"source": "robots/arm.urdf"},
            "box": {"build": {"primitive": "box", "size": 1}},
        },
    }
    built = usd_export.build(raw, tmp_path / "x.usdz", models={}, hdri=None)
    assert built.left_out == ["bot (robots/arm.urdf): a robot, and only GLB models are exported"]
    assert built.hdri is None


def test_a_shot_is_baked_to_a_sample_a_frame(tmp_path: Path) -> None:
    raw = parse(REPO / "parity/project/scenes/example.scene.json")
    raw["shots"] = {
        "push-in": {
            "duration": 2,
            "fps": 12,
            "tracks": {
                "camera.at": [{"t": 0, "value": [1, 1, 1]}, {"t": 2, "value": [0.5, 0.5, 0.5]}],
                "camera.target": [{"t": 0, "value": [0, 0.1, 0]}],
                "objects.block.visible": [{"t": 0, "value": True}, {"t": 1, "value": False}],
            },
        },
        "other": {"duration": 1, "tracks": {}},
    }
    out = tmp_path / "shot.usdz"
    built = usd_export.build(raw, out, models={}, hdri=None, shot="push-in")
    assert (built.shot, built.frames) == ("push-in", 25)  # 0 s to 2 s, both ends
    assert any("other" in s for s in built.left_out)

    stage = opened(out)
    assert stage.GetFramesPerSecond() == 12
    tcps = stage.GetTimeCodesPerSecond()
    assert stage.GetStartTimeCode() == 0 and stage.GetEndTimeCode() == pytest.approx(2 * tcps)
    cam = stage.GetPrimAtPath("/World/Camera")
    first = UsdGeom.Xformable(cam).ComputeLocalToWorldTransform(0).ExtractTranslation()
    last = UsdGeom.Xformable(cam).ComputeLocalToWorldTransform(2 * tcps).ExtractTranslation()
    # in the scene's own units, as the keys are
    assert [round(v, 4) for v in first] == [1, 1, 1]
    assert [round(v, 4) for v in last] == [0.5, 0.5, 0.5]
    block = UsdGeom.Imageable(stage.GetPrimAtPath("/World/Objects/block"))
    assert block.ComputeVisibility(0) != UsdGeom.Tokens.invisible
    assert block.ComputeVisibility(1.5 * tcps) == UsdGeom.Tokens.invisible


# ── the command ───────────────────────────────────────────────────────────────


@pytest.fixture
def example(project: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    (project / "scenes").mkdir()
    shutil.copy(REPO / "parity/project/scenes/example.scene.json", project / "scenes")
    return project


def test_export_usdz_writes_the_package_beside_the_scene(example: Path, geumul) -> None:
    code, out, err = geumul("export", "example", "--usdz")
    assert code == 0, err
    file = example / "scenes/example.usdz"
    assert json.loads(out)["usdz"] == str(file)
    assert opened(file).GetPrimAtPath("/World/Objects/ball").IsValid()
    code, _, err = geumul("export", "example", "--usdz")
    assert code != 0 and "--force" in err
    code, _, err = geumul("export", "example", "--usdz", "--force")
    assert code == 0, err


def test_format_usdz_is_the_same_as_usdz(example: Path, geumul) -> None:
    code, _, err = geumul("export", "example", "--format", "usdz")
    assert code == 0, err
    assert opened(example / "scenes/example.usdz").GetPrimAtPath("/World/Objects/ball").IsValid()


def test_format_usd_is_one_layer_with_its_images_beside_it(example: Path, geumul) -> None:
    code, out, err = geumul("--json", "export", "example", "--format", "usd")
    assert code == 0, err
    got = json.loads(out)
    file = example / "scenes/example.usd"
    assert got["usd"] == got["file"] == str(file)
    # one plain layer: nothing it composes, and every file it names is beside it and there
    layer = Sdf.Layer.FindOrOpen(str(file))
    assert layer.GetFileFormat().formatId == "usd" and not layer.subLayerPaths
    layers, assets, unresolved = UsdUtils.ComputeAllDependencies(str(file))
    assert [x.realPath for x in layers] == [str(file)] and unresolved == []
    folder = example / "scenes/example_assets"
    assert sorted(Path(a) for a in assets) == sorted(folder / Path(b).name for b in got["beside"])
    assert all(Path(b).is_file() for b in got["beside"])
    # the same scene as the package: the objects at the same places, the ids kept
    stage = Usd.Stage.Open(str(file))
    geumul("export", "example", "--usdz")
    package = opened(example / "scenes/example.usdz")
    ball, packed = (
        stage.GetPrimAtPath("/World/Objects/ball"),
        package.GetPrimAtPath("/World/Objects/ball"),
    )
    assert ball.GetCustomDataByKey("geumul")["name"] == "ball"
    cache = lambda: UsdGeom.XformCache(0)  # noqa: E731
    assert cache().GetLocalToWorldTransform(ball) == cache().GetLocalToWorldTransform(packed)
    assert [p.GetPath() for p in stage.Traverse()] == [p.GetPath() for p in package.Traverse()]


def test_an_objects_meta_is_its_prims_own_custom_data(example: Path, geumul) -> None:
    code, _, err = geumul(
        "set", "example", "objects.ball.meta.sku=B-7", "objects.ball.meta.size.d=2"
    )
    assert code == 0, err
    for fmt in ("usdz", "usd"):
        code, _, err = geumul("export", "example", "--format", fmt)
        assert code == 0, err
        stage = Usd.Stage.Open(str(example / f"scenes/example.{fmt}"))
        data = stage.GetPrimAtPath("/World/Objects/ball").GetCustomData()
        assert data["sku"] == "B-7" and data["size"] == {"d": 2}
        assert data["geumul"]["name"] == "ball"


@pytest.mark.parametrize(
    ("argv", "says"),
    [
        (["example", "--usdz", "--format", "glb"], "--usdz is --format usdz; give one of them"),
        (["example", "--usdz", "--scale", "2"], "--scale is for a model's export, not a scene's"),
        (["example", "--format", "usd", "--add"], "--add is for a model's export, not a scene's"),
        (["example", "--shot", "push-in"], "give --format usdz or usd"),
        (["example", "--format", "glb", "--shot", "lift"], "a GLB is a still"),
        (
            ["example", "--format", "usd", "--out", "e.usdz"],
            "--format usd writes a .usd file, not e.usdz",
        ),
        (["models/chair.glb", "--format", "usd"], "--format usd is for a scene"),
        (["example", "--usdz", "--variant", "nope"], 'no variant "nope"'),
        (["example", "--usdz", "--shot", "nope"], "nope"),
    ],
)
def test_export_usdz_refuses(example: Path, geumul, argv: list[str], says: str) -> None:
    code, _, err = geumul("export", *argv)
    assert code != 0
    assert says in err


def _samples(stage: Usd.Stage) -> int:
    """How many times the ball's place is written: the lift shot moves it."""
    ball = UsdGeom.Xformable(stage.GetPrimAtPath("/World/Objects/ball"))
    return max(op.GetAttr().GetNumTimeSamples() for op in ball.GetOrderedXformOps())


def test_a_plain_export_is_a_still_and_shot_bakes_one(example: Path, geumul) -> None:
    """A scene gaining a shot doesn't change what a plain export means."""
    code, _, err = geumul("export", "example", "--usdz")
    assert code == 0, err
    assert "the shot lift (--shot lift bakes it in)" in err
    assert _samples(opened(example / "scenes/example.usdz")) == 0

    code, out, err = geumul("export", "example", "--usdz", "--shot", "lift", "--force")
    assert code == 0, err
    got = json.loads(out)
    assert (got["shot"], got["frames"]) == ("lift", 97) and "not in it" not in err
    assert _samples(opened(example / "scenes/example.usdz")) == 97  # 4 s at 24 fps, both ends


def test_a_scene_with_only_warnings_exports(example: Path, geumul) -> None:
    file = example / "scenes/example.scene.json"
    raw = parse(file)
    raw["notes"] = "a field geumul ignores"  # inspect warns; nothing refuses
    file.write_text(json.dumps(raw), encoding="utf-8")
    code, _, err = geumul("export", "example", "--usdz")
    assert code == 0, err


def test_a_scene_with_errors_says_each_one(example: Path, geumul) -> None:
    file = example / "scenes/example.scene.json"
    raw = parse(file)
    raw["camera"]["fov"] = "wide"
    raw["camera"]["fit"] = 7
    file.write_text(json.dumps(raw), encoding="utf-8")
    code, _, err = geumul("export", "example", "--usdz")
    assert code != 0
    assert "scenes/example.scene.json camera.fov:" in err
    assert "scenes/example.scene.json camera.fit:" in err
    assert "{" not in err  # no raw dicts


def test_a_broken_hdr_stops_rather_than_looping(tmp_path: Path) -> None:
    """A run of length 0 would never move along its scanline."""
    head = b"#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n\n-Y 1 +X 8\n"
    (tmp_path / "bad.hdr").write_bytes(head + bytes([2, 2, 0, 8, 0]) + bytes(64))
    with pytest.raises(ValueError, match="don't add up"):
        usd_export.read_hdr(tmp_path / "bad.hdr")


def test_lights_and_materials_sit_in_scopes_other_tools_follow(tmp_path: Path) -> None:
    """Under a typeless parent, Blender doesn't carry the stage's units and up axis down to
    the lights: a light 60 cm away landed 60 m away. Like Objects, both are Scopes."""
    from geumul.scene import usd

    raw = {
        "geumul": 1,
        "units": "cm",
        "materials": {"clay": {"baseColor": "#d9d9d9"}},
        "objects": {
            "cube": {"build": {"primitive": "box", "size": [10, 10, 10]}, "material": "clay"}
        },
        "lights": {"rim": {"type": "spot", "intensity": 60, "at": [-40, 50, -60]}},
    }
    scene = tmp_path / "scenes" / f"s{usd.SUFFIX}"
    scene.parent.mkdir()
    usd.convert(raw, scene)
    out = tmp_path / "s.usdz"
    usd_export.build(raw, out, models={}, hdri=None)
    for file in (usd.base_path(scene), out):
        stage = Usd.Stage.Open(str(file))
        for section in ("/World/Objects", "/World/Looks", "/World/Lights"):
            assert stage.GetPrimAtPath(section).GetTypeName() == "Scope", (file.name, section)
    assert usd.read(scene) == raw


def test_a_model_nobody_added_is_packed_as_it_is(
    project: Path, geumul, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A 0.1.3 project's scene can use a model nobody `geumul add`ed: the package holds it
    all the same, made in Blender from the file as it is, and the project gains no asset."""
    from geumul.commands import export as export_command

    def made_in_blender(glb: Path, into: Path) -> Path:
        # Blender's part, stood in for: a .usdz of one mesh
        layer = into / "m.usda"
        stage = Usd.Stage.CreateNew(str(layer))
        UsdGeom.SetStageMetersPerUnit(stage, 1.0)
        root = UsdGeom.Xform.Define(stage, "/Root")
        UsdGeom.Cube.Define(stage, "/Root/Cube").GetSizeAttr().Set(0.1)
        stage.SetDefaultPrim(root.GetPrim())
        stage.Save()
        out = into / f"{glb.stem}.usdz"
        UsdUtils.CreateNewUsdzPackage(str(layer), str(out))
        return out

    monkeypatch.setattr(export_command, "usdz_of", made_in_blender)
    (project / "models").mkdir()
    shutil.copyfile(REPO / "parity/project/models/ball.glb", project / "models/ball.glb")
    (project / "scenes").mkdir()
    (project / "scenes/s.scene.json").write_text(
        json.dumps({"geumul": 1, "objects": {"ball": {"source": "models/ball.glb"}}})
    )
    code, out, err = geumul("export", "s", "--usdz")
    assert code == 0, err
    assert "models/ball.glb: packed as it is, since it isn't an asset" in err
    assert "left out" not in err and "not in it" not in err
    stage = Usd.Stage.Open(json.loads(out)["usdz"])
    cube = stage.GetPrimAtPath("/World/Objects/ball/model/Cube")
    assert cube and cube.GetTypeName() == "Cube"
    # nothing added to the project
    assert not (project / "models/ball.usdz").exists()
    log = project / ".geumul/assets.jsonl"
    assert not log.exists() or "ball" not in log.read_text()


def test_the_camera_frames_what_the_package_leaves_out(tmp_path: Path) -> None:
    """A robot isn't in the package, but the studio shows it: the camera a view places is
    fit to it as well, as the studio's is, so the package frames the scene Geumul shows."""
    shutil.copytree(REPO / "geumul-cli/tests/fixtures/robot", tmp_path / "robots")
    (tmp_path / "scenes").mkdir()
    scene_file = tmp_path / "scenes/s.scene.json"
    raw = {
        "geumul": 1,
        "units": "cm",
        "camera": {"view": "iso"},
        "objects": {
            "bot": {"source": "../robots/arm_description/urdf/arm.urdf", "at": [200, 0, 0]},
            "box": {"build": {"primitive": "box", "size": 10}},
        },
    }
    scene_file.write_text(json.dumps(raw))

    boxes = usd_export.left_out_boxes(tmp_path, scene_file, raw)
    assert len(boxes) == 1
    lo, hi = boxes[0]
    # the robot stands at x = 2 m, its base on the floor, Y up
    assert lo[0] > 1.5 and hi[0] < 2.5
    assert lo[1] == pytest.approx(0, abs=0.06) and hi[1] > 0.4

    out = tmp_path / "s.usdz"
    usd_export.build(raw, out, models={}, hdri=None, also_frame=boxes)
    stage = Usd.Stage.Open(str(out))
    at = (
        UsdGeom.Xformable(stage.GetPrimAtPath("/World/Camera"))
        .ComputeLocalToWorldTransform(Usd.TimeCode.Default())
        .ExtractTranslation()
    )
    with_robot = usd_export.frame_view(stage, raw["camera"], boxes)
    box_only = usd_export.frame_view(stage, raw["camera"])
    assert with_robot and box_only
    assert list(at) == pytest.approx(with_robot["at"])
    # in the package's units (cm): the target moves toward the robot, and the camera back
    assert with_robot["target"][0] > box_only["target"][0] + 50


def test_a_camera_with_no_fov_gets_the_studios_lens(tmp_path: Path) -> None:
    """A scene that names no fov is drawn at the studio's 35°: the package says so, or other
    tools use USD's own lens, about 17°, and the frame comes out twice as close."""
    raw = {
        "geumul": 1,
        "camera": {"view": "iso", "size": [1600, 900]},
        "objects": {"box": {"build": {"primitive": "box", "size": 1}}},
    }
    out = tmp_path / "s.usdz"
    usd_export.build(raw, out, models={}, hdri=None)
    stage = Usd.Stage.Open(str(out))
    cam = UsdGeom.Camera(stage.GetPrimAtPath("/World/Camera"))
    va, ha, f = (
        cam.GetVerticalApertureAttr().Get(),
        cam.GetHorizontalApertureAttr().Get(),
        cam.GetFocalLengthAttr().Get(),
    )
    assert math.degrees(2 * math.atan(va / 2 / f)) == pytest.approx(35, abs=1e-3)
    assert ha / va == pytest.approx(16 / 9)
