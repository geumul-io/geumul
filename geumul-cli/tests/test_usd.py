# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""Scenes as USD (0.1.4): every scene reads back as it
was written, `set` writes the base layer so variants still win, undo gives the
file back, and a shot's keys are USD time samples."""

from __future__ import annotations

import json
import shutil
from pathlib import Path

import pytest

pytest.importorskip("pxr")

from pxr import Sdf, Usd  # noqa: E402

from geumul.scene import jsonc, usd  # noqa: E402
from geumul.scene.files import find_scenes, load_scene, read_log  # noqa: E402

REPO = Path(__file__).resolve().parents[2]
SCENES = [
    *sorted((REPO / "parity/project/scenes").glob("*.scene.json")),
    *sorted((REPO / "parity/schema-cases").glob("valid-*.scene.json")),
    # geumul refuses these, but they're files people write; they read back too
    *sorted(
        p
        for p in (REPO / "parity/schema-cases").glob("beyond-*.scene.json")
        if p.name
        != "beyond-variant-unknown-object.scene.json"  # a variant over an object that isn't there
    ),
    REPO / "scenes/example.scene.json",
    REPO / "scenes/logo.scene.json",
]


def parse(file: Path) -> dict:
    return jsonc.parse(file.read_text(encoding="utf-8"), allow_trailing_comma=True)


@pytest.fixture
def lineup(project: Path, monkeypatch: pytest.MonkeyPatch, geumul) -> Path:
    shutil.copytree(REPO / "parity/project/models", project / "models")
    (project / "scenes").mkdir()
    shutil.copy(REPO / "parity/project/scenes/lineup.scene.json", project / "scenes")
    code, _, err = geumul("convert", "lineup")
    assert code == 0, err
    return project / "scenes/lineup.scene.usda"


@pytest.mark.parametrize("file", SCENES, ids=lambda p: p.name)
def test_a_scene_reads_back_as_written(file: Path, tmp_path: Path) -> None:
    raw = parse(file)
    target = tmp_path / ("s" + usd.SUFFIX)
    usd.convert(raw, target)
    assert json.dumps(usd.read(target)) == json.dumps(raw)  # values and key order


def test_convert_leaves_the_json_and_the_usd_scene_replaces_it(lineup: Path, project: Path) -> None:
    assert (project / "scenes/lineup.scene.json").exists()
    assert (project / "scenes/lineup/base.usda").exists()
    assert [s.rel for s in find_scenes(project)] == ["scenes/lineup.scene.usda"]


def _key(stage: Usd.Stage, variant: str) -> float:
    stage.GetPrimAtPath("/World").GetVariantSet("variant").SetVariantSelection(variant)
    return stage.GetPrimAtPath("/World/Lights/key").GetAttribute("inputs:intensity").Get()


def test_set_writes_the_base_so_a_variant_still_wins(lineup: Path, geumul) -> None:
    code, _, err = geumul("set", "lineup", "lights.key.intensity=5")
    assert code == 0, err
    stage = Usd.Stage.Open(str(lineup))
    assert _key(stage, "") == 5
    assert _key(stage, "red") == 5
    assert _key(stage, "night") == pytest.approx(0.8)  # night's own value, not the set
    assert usd.read(lineup)["variants"]["night"] == {"environment": {"intensity": 0.15}, "lights": {"key": {"intensity": 0.8}}}  # fmt: skip


def test_set_changes_only_what_it_names_and_undo_gives_the_file_back(
    lineup: Path, project: Path, geumul
) -> None:
    base = project / "scenes/lineup/base.usda"
    before = base.read_text()
    assert geumul("set", "lineup", "objects.ball.at=[1,2,3]")[0] == 0
    changed = [line for line in base.read_text().splitlines() if line not in before.splitlines()]
    assert len(changed) == 2  # the translate, and the object as written
    assert any("xformOp:translate = (1, 2, 3)" in line for line in changed)
    log = read_log(project, find_scenes(project)[0])
    assert log[-1]["path"] == "objects.ball.at" and log[-1]["from"] == [0, 0, 0]
    assert geumul("set", "lineup", "objects.ball.at=[0,0,0]")[0] == 0
    assert base.read_text() == before


def test_the_first_layouts_and_checks_a_scene_gets_are_written(lineup: Path, geumul) -> None:
    # a scene with none yet: the change is the whole section, written entry by entry
    grid = {"kind": "grid", "of": "ball", "at": [0, 0, 0], "rows": 2, "columns": 2, "rowPitch": 1, "columnPitch": 1}  # fmt: skip
    code, out, err = geumul(
        "set",
        "lineup",
        f"layouts.a={json.dumps(grid)}",
        f"layouts.b={json.dumps({**grid, 'at': [0, 0, 5]})}",
        'checks.balls={"count": "ball*", "min": 1}',
    )
    assert code == 0, err
    assert [c["path"] for c in json.loads(out)["changes"]] == ["layouts", "checks"]
    got = usd.read(lineup)
    assert got["layouts"] == {"a": grid, "b": {**grid, "at": [0, 0, 5]}}
    assert got["checks"] == {"balls": {"count": "ball*", "min": 1}}


def test_set_null_takes_an_object_out(lineup: Path, geumul) -> None:
    assert "ball" in usd.read(lineup)["objects"]
    code, out, err = geumul("set", "lineup", "objects.ball=null", "objects.nothing=null")
    assert code == 0, err
    assert [(c["path"], "from" in c, "to" in c) for c in json.loads(out)["changes"]] == [("objects.ball", True, False)]  # fmt: skip
    assert "ball" not in usd.read(lineup)["objects"]


def test_a_new_scene_switched_to_cm_keeps_its_cube_20_cm(project: Path, geumul) -> None:
    assert geumul("new", "office")[0] == 0
    file = project / "scenes/office.scene.usda"
    assert geumul("set", "office", "units=cm")[0] == 0
    got = usd.read(file)
    assert (got["units"], got["objects"]["cube"]["build"]["size"], got["objects"]["cube"]["at"]) == ("cm", "20cm", [0, "10cm", 0])  # fmt: skip
    stage = Usd.Stage.Open(str(file))
    assert (
        stage.GetPrimAtPath("/World/Objects/cube").GetAttribute("xformOp:translate").Get()[1] == 10
    )


def test_a_shot_key_is_a_time_sample(lineup: Path, geumul) -> None:
    assert geumul("shot", "lineup", "add", "orbit", "--duration", "4")[0] == 0
    assert geumul("shot", "lineup", "orbit", "key", "lights.key.intensity", "2", "1")[0] == 0
    stage = Usd.Stage.Open(str(lineup))
    stage.GetPrimAtPath("/World").GetVariantSet("shot").SetVariantSelection("orbit")
    attr = stage.GetPrimAtPath("/World/Lights/key").GetAttribute("inputs:intensity")
    assert attr.GetTimeSamples() == [2 * usd.TCPS]
    assert usd.read(lineup)["shots"]["orbit"]["tracks"]["lights.key.intensity"] == [
        {"t": 2.0, "value": 1}
    ]


def test_a_part_changed_in_another_tool_is_read_from_usd(lineup: Path, project: Path) -> None:
    stage = Usd.Stage.Open(str(project / "scenes/lineup/base.usda"))
    stage.GetPrimAtPath("/World/Lights/key").GetAttribute("inputs:intensity").Set(7.0)
    stage.GetPrimAtPath("/World/Objects/block").GetAttribute("xformOp:translate").Set(
        (1.0, 2.0, 3.0)
    )
    stage.GetRootLayer().Save()
    raw = usd.read(lineup)
    assert raw["lights"]["key"]["intensity"] == 7
    assert raw["lights"]["key"]["direction"] == [-0.5, -1, -0.4]  # as written, though read from USD
    assert raw["objects"]["block"]["at"] == [1, 2, 3]
    assert raw["objects"]["block"]["build"] == {"primitive": "box", "size": [14, 14, 14]}


def test_a_usd_scene_loads_for_the_studio(lineup: Path, project: Path) -> None:
    loaded = load_scene(project, find_scenes(project)[0])
    assert loaded.scene is not None, loaded.problems
    assert loaded.raw == parse(project / "scenes/lineup.scene.json")


# ── light units: glTF's (lux, candela) and UsdLux's, as usdLux/schema.usda defines them ──


def test_a_point_light_is_four_times_its_candela_normalized(tmp_path: Path) -> None:
    raw = {
        "geumul": 1,
        "units": "m",
        "lights": {
            "sun": {"type": "directional", "intensity": 3, "direction": [0, -1, 0]},
            "bulb": {"type": "point", "intensity": 100, "at": [0, 2, 0]},
        },
    }
    target = tmp_path / ("s" + usd.SUFFIX)
    usd.convert(raw, target)
    stage = Usd.Stage.Open(str(target))
    sun, bulb = (stage.GetPrimAtPath(f"/World/Lights/{n}") for n in ("sun", "bulb"))
    assert sun.GetAttribute("inputs:intensity").Get() == 3  # lux, as it is
    assert bulb.GetAttribute("inputs:intensity").Get() == 400  # luminance / 4πr² → 100 cd
    assert (
        sun.GetAttribute("inputs:normalize").Get() and bulb.GetAttribute("inputs:normalize").Get()
    )
    assert usd.read(target)["lights"] == raw["lights"]


def _light(tmp_path: Path, kind: str, **values: object) -> float:
    from pxr import UsdGeom

    stage = Usd.Stage.CreateNew(str(tmp_path / f"{kind}.usda"))
    UsdGeom.SetStageMetersPerUnit(stage, values.pop("mpu", 1.0))  # type: ignore[arg-type]
    prim = stage.DefinePrim("/l", kind)
    for name, v in values.items():
        prim.CreateAttribute(f"inputs:{name}", _TYPES[name]).Set(v)
    return usd.gltf_intensity(prim, UsdGeom.GetStageMetersPerUnit(stage))


_TYPES = {
    "intensity": Sdf.ValueTypeNames.Float,
    "exposure": Sdf.ValueTypeNames.Float,
    "normalize": Sdf.ValueTypeNames.Bool,
    "angle": Sdf.ValueTypeNames.Float,
    "radius": Sdf.ValueTypeNames.Float,
}


def test_a_light_from_elsewhere_is_read_in_lux_and_candela(tmp_path: Path) -> None:
    import math

    # a distant light without normalize: luminance over the disc it fills
    assert _light(tmp_path, "DistantLight", intensity=2.0, angle=10.0) == pytest.approx(
        2 * math.pi * math.sin(math.radians(5)) ** 2
    )
    assert _light(tmp_path, "DistantLight", intensity=2.0, exposure=1.0, normalize=True) == 4
    # a sphere without normalize: luminance times the disc it shows, πr² in metres
    assert _light(tmp_path, "SphereLight", intensity=10.0, radius=10.0, mpu=0.01) == pytest.approx(
        10 * math.pi * 0.1**2
    )
    assert _light(tmp_path, "SphereLight", intensity=10.0, radius=3.0, normalize=True) == 2.5


def test_convert_says_how_many_comments_it_dropped(
    project: Path, monkeypatch: pytest.MonkeyPatch, geumul
) -> None:
    (project / "scenes").mkdir()
    shutil.copy(REPO / "scenes/example.scene.json", project / "scenes")
    code, _, err = geumul("convert", "example")
    assert code == 0
    assert "has 6 comments; USD doesn't carry them" in err


# ── other people's USD: geumul open ──


def _blender_file(project: Path) -> Path:
    """A stage as Blender 5.2 writes one: z-up, a quarter-strength sun, a point light, a cube."""
    from pxr import Gf, UsdGeom, UsdLux

    file = project / "models/kitchen.usda"
    file.parent.mkdir(parents=True, exist_ok=True)
    stage = Usd.Stage.CreateNew(str(file))
    stage.GetRootLayer().documentation = "Blender v5.2.5 LTS"
    UsdGeom.SetStageUpAxis(stage, UsdGeom.Tokens.z)
    UsdGeom.SetStageMetersPerUnit(stage, 1.0)
    root = UsdGeom.Xform.Define(stage, "/root")
    stage.SetDefaultPrim(root.GetPrim())
    UsdGeom.Cube.Define(stage, "/root/Cube/Cube")
    sun = UsdLux.DistantLight.Define(stage, "/root/Sun/Sun")
    sun.CreateIntensityAttr(0.75)
    sun.CreateNormalizeAttr(True)
    UsdGeom.Xform.Define(stage, "/root/Point")
    point = UsdLux.SphereLight.Define(stage, "/root/Point/Point")
    point.CreateIntensityAttr(400)
    point.CreateNormalizeAttr(True)
    UsdGeom.XformCommonAPI(stage.GetPrimAtPath("/root/Point")).SetTranslate(Gf.Vec3d(2, -2, 3))
    stage.GetRootLayer().Save()
    return file


def test_open_makes_a_scene_of_their_file_and_leaves_it_alone(
    project: Path, monkeypatch: pytest.MonkeyPatch, geumul
) -> None:
    file = _blender_file(project)
    before = file.read_bytes()
    code, out, err = geumul("open", "models/kitchen.usda")
    assert code == 0, err
    scene = project / "scenes/kitchen.scene.usda"
    raw = usd.read(scene)
    assert raw["objects"] == {"kitchen": {"source": "models/kitchen.usda"}}
    assert raw["lights"]["Sun"] == {
        "type": "directional",
        "intensity": 3,
        "direction": [0, -1, 0],
    }  # Blender's ×4
    assert raw["lights"]["Point"] == {
        "type": "point",
        "intensity": 100,
        "at": [2, 3, 2],
    }  # z-up → y-up
    assert geumul("set", "kitchen", "lights.Sun.intensity=5")[0] == 0
    assert file.read_bytes() == before
    stage = Usd.Stage.Open(str(scene))
    lit = [
        str(p.GetPath())
        for p in stage.Traverse()
        if p.GetTypeName() in ("DistantLight", "SphereLight")
    ]
    assert lit == [
        "/World/Lights/Sun",
        "/World/Lights/Point",
    ]  # theirs are switched off under Model
    assert stage.GetPrimAtPath("/World/Objects/kitchen/Model/Cube/Cube").IsValid()
    assert usd.read(scene)["lights"]["Sun"]["intensity"] == 5


def test_a_shot_key_changed_in_another_tool_is_read_from_usd(lineup: Path, geumul) -> None:
    assert geumul("shot", "lineup", "add", "orbit", "--duration", "4")[0] == 0
    assert geumul("shot", "lineup", "orbit", "key", "lights.rim.intensity", "0", "60")[0] == 0
    assert geumul("shot", "lineup", "orbit", "key", "lights.rim.intensity", "2", "10")[0] == 0
    stage = Usd.Stage.Open(str(lineup))
    world = stage.GetPrimAtPath("/World")
    vs = world.GetVariantSet("shot")
    vs.SetVariantSelection("orbit")
    with vs.GetVariantEditContext():
        rim = stage.GetPrimAtPath("/World/Lights/rim").GetAttribute("inputs:intensity")
        rim.Set(200.0, Usd.TimeCode(2 * usd.TCPS))  # another tool: 50 cd at 2 s
        rim.Set(80.0, Usd.TimeCode(3 * usd.TCPS))  # and a new key at 3 s
    vs.ClearVariantSelection()
    stage.GetRootLayer().Save()
    shot = usd.read(lineup)["shots"]["orbit"]
    assert shot["tracks"]["lights.rim.intensity"] == [
        {"t": 0, "value": 60},
        {"t": 2, "value": 50},
        {"t": 3, "value": 20},
    ]
    assert shot["duration"] == 4


def test_only_the_tracks_changed_elsewhere_are_read_from_usd(lineup: Path, geumul) -> None:
    assert geumul("shot", "lineup", "add", "orbit", "--duration", "4")[0] == 0
    for t, v in (("0", "60"), ("2", "10")):
        assert geumul("shot", "lineup", "orbit", "key", "lights.rim.intensity", t, v)[0] == 0
    for field, t, v in (
        ("camera.at", "0", "[300, 150, 300]"),
        ("camera.at", "4", "[-300, 150, 300]"),
        ("camera.target", "0", "[0, 50, 0]"),
        ("objects.block.material", "0", "paint"),
        ("objects.block.material", "2", "floor"),
        ("objects.ball.scale", "0", "0.6"),
        ("objects.ball.scale", "4", "0.9"),
    ):
        assert geumul("shot", "lineup", "orbit", "key", field, t, v)[0] == 0
    written = usd.read(lineup)["shots"]["orbit"]["tracks"]
    stage = Usd.Stage.Open(str(lineup))
    world = stage.GetPrimAtPath("/World")
    vs = world.GetVariantSet("shot")
    vs.SetVariantSelection("orbit")
    with vs.GetVariantEditContext():
        rim = stage.GetPrimAtPath("/World/Lights/rim").GetAttribute("inputs:intensity")
        rim.Set(200.0, Usd.TimeCode(2 * usd.TCPS))  # another tool nudges the light only
    vs.ClearVariantSelection()
    stage.GetRootLayer().Save()
    tracks = usd.read(lineup)["shots"]["orbit"]["tracks"]
    # every other track is as it was written, the ones USD can't key too (a material swap)
    assert {k: v for k, v in tracks.items() if k != "lights.rim.intensity"} == {
        k: v for k, v in written.items() if k != "lights.rim.intensity"
    }
    assert tracks["lights.rim.intensity"] == [{"t": 0, "value": 60}, {"t": 2, "value": 50}]


def test_a_usd_is_shown_flattened_without_blender(
    project: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    from pxr import UsdGeom

    from geumul.assets import display
    from geumul.scene.files import pushed_file

    file = _blender_file(project)
    part_file = project / "models/part.usda"
    part = Usd.Stage.CreateNew(str(part_file))
    part.SetDefaultPrim(UsdGeom.Sphere.Define(part, "/part").GetPrim())
    part.GetRootLayer().Save()
    top = Usd.Stage.Open(str(file))
    top.DefinePrim("/root/Part").GetReferences().AddReference("./part.usda")
    top.GetRootLayer().Save()
    monkeypatch.setattr(display, "blender_here", lambda: False)
    assert display.can_show(project, "0" * 64, "models/kitchen.usda")
    out = display.usd_display(project, file)
    shown = Usd.Stage.Open(str(out))
    assert (
        not shown.GetRootLayer().GetCompositionAssetDependencies()
    )  # one layer: the reference is in it
    # three.js draws meshes only, so the shapes come as meshes
    assert shown.GetPrimAtPath("/root/Part").GetTypeName() == "Mesh"
    assert shown.GetPrimAtPath("/root/Cube/Cube").GetTypeName() == "Mesh"
    assert display.usd_display(project, file) == out  # kept
    UsdGeom.Sphere(part.GetPrimAtPath("/part")).CreateRadiusAttr(4.0)
    part.GetRootLayer().Save()
    assert display.usd_display(project, file) != out  # the part changed, so it's made again
    entry = pushed_file("p", project, {"file": file, "mtime": 1})
    assert entry["url"].endswith("models/kitchen.usda?as=usdz")


def test_inspect_reads_a_usd_with_usd_core(project: Path, geumul) -> None:
    _blender_file(project)
    code, out, err = geumul("inspect", "models/kitchen.usda")
    assert code == 0, err
    data = json.loads(out)
    assert (data["format"], data["read"]["by"]) == ("usda", "usd-core")
    assert data["triangles"] == 12  # the Cube prim, as the mesh the browser gets
    assert data["size"] == [2, 2, 2]


def test_a_change_to_a_file_a_usd_references_reloads_it(project: Path) -> None:
    import os

    from pxr import UsdGeom

    from geumul.scene.files import file_entry, pushed_file

    file = _blender_file(project)
    part_file = project / "models/part.usda"
    part = Usd.Stage.CreateNew(str(part_file))
    part.SetDefaultPrim(UsdGeom.Sphere.Define(part, "/part").GetPrim())
    part.GetRootLayer().Save()
    top = Usd.Stage.Open(str(file))
    top.DefinePrim("/root/Part").GetReferences().AddReference("./part.usda")
    top.GetRootLayer().Save()
    first = file_entry(project, "models/kitchen.usda", file)
    assert first["uses"] == [part_file.resolve()]  # watched, as a robot's meshes are
    url = pushed_file("p", project, first)["url"]
    assert url.endswith(f"?as=usdz&k={first['stamp']}")
    mtime = os.stat(file).st_mtime_ns
    UsdGeom.Sphere(part.GetPrimAtPath("/part")).CreateRadiusAttr(4.0)
    part.GetRootLayer().Save()
    assert os.stat(file).st_mtime_ns == mtime  # their file is as it was
    second = file_entry(project, "models/kitchen.usda", file)
    assert second["mtime"] == first["mtime"]
    assert pushed_file("p", project, second)["url"] != url  # but the page's URL isn't


def test_files_a_scene_names_resolve_for_other_tools(
    project: Path, monkeypatch: pytest.MonkeyPatch, geumul
) -> None:
    import json
    import shutil

    swatch = Path(__file__).parent.parent.parent / "parity/project/textures/swatch.png"
    (project / "textures").mkdir()
    shutil.copy(swatch, project / "textures/swatch.png")
    (project / "scenes").mkdir()
    shutil.copy(swatch, project / "scenes/here.png")
    (project / "hdri").mkdir()
    (project / "hdri/sky.hdr").write_bytes(b"#?RADIANCE\n")
    raw = {
        "geumul": 1,
        "units": "m",
        "materials": {
            "m": {"baseColorTexture": "textures/swatch.png"},
            "n": {"baseColorTexture": "./here.png"},
        },
        "objects": {"a": {"build": {"primitive": "box", "size": [1, 1, 1]}, "material": "m"}},
        "environment": {"hdri": "hdri/sky.hdr"},
        "variants": {"other": {"materials": {"m": {"baseColorTexture": "./here.png"}}}},
    }
    (project / "scenes/tex.scene.json").write_text(json.dumps(raw))
    assert geumul("convert", "tex")[0] == 0
    scene = project / "scenes/tex.scene.usda"
    stage = Usd.Stage.Open(str(scene))

    def resolved(path: str, attr: str) -> str:
        return Path(stage.GetPrimAtPath(path).GetAttribute(attr).Get().resolvedPath).name

    # as USD finds them: from the layer each is written in
    assert resolved("/World/Looks/m/Texture", "inputs:file") == "swatch.png"
    assert resolved("/World/Looks/n/Texture", "inputs:file") == "here.png"
    assert resolved("/World/Environment", "inputs:texture:file") == "sky.hdr"
    stage.GetPrimAtPath("/World").GetVariantSet("variant").SetVariantSelection("other")
    assert resolved("/World/Looks/m/Texture", "inputs:file") == "here.png"
    # and geumul reads the scene's own form back
    assert usd.read(scene) == raw
    # another tool points the texture elsewhere, relative to the layer, as USD writes it
    base = Usd.Stage.Open(str(usd.base_path(scene)))
    base.GetPrimAtPath("/World/Looks/m/Texture").GetAttribute("inputs:file").Set(
        Sdf.AssetPath("./../here.png")
    )
    base.GetRootLayer().Save()
    assert usd.read(scene)["materials"]["m"]["baseColorTexture"] == "scenes/here.png"


def test_meta_is_the_object_prims_own_custom_data(lineup: Path, geumul) -> None:
    """An object's meta is its prim's customData, but geumul's: set writes a key there,
    a key another tool authors there is meta too, and a save from Geumul keeps it."""
    base = lineup.parent / "lineup/base.usda"
    code, _, err = geumul(
        "set", "lineup", 'objects.block.meta={"sku": "T-100", "sizes": [120, 140]}'
    )
    assert code == 0, err
    stage = Usd.Stage.Open(str(base))
    block = next(p for p in stage.Traverse() if p.GetName() == "block")
    at = block.GetPath()
    assert block.GetCustomDataByKey("sku") == "T-100"
    assert list(block.GetCustomDataByKey("sizes")) == [120, 140]
    # another tool adds its own key, and changes nothing else
    block.SetCustomDataByKey("erp", {"id": "A-7731"})
    stage.GetRootLayer().Save()
    assert usd.read(lineup)["objects"]["block"]["meta"] == {
        "sku": "T-100", "sizes": [120, 140], "erp": {"id": "A-7731"},
    }  # fmt: skip
    # a save from Geumul writes the part again; the other tool's key is still there
    assert geumul("set", "lineup", "objects.block.at=[1, 0, 0]")[0] == 0
    stage = Usd.Stage.Open(str(base))
    block = stage.GetPrimAtPath(at)
    assert block.GetCustomDataByKey("erp") == {"id": "A-7731"}
    assert block.GetAttribute("xformOp:translate").Get()[0] == 1  # the save did write the part
    assert 'string id = "A-7731"' in base.read_text()  # in the file, not only a layer in memory
    assert usd.read(lineup)["objects"]["block"]["meta"]["erp"] == {"id": "A-7731"}


def test_another_tools_custom_data_on_any_part_stays_through_a_save(lineup: Path, geumul) -> None:
    """A light's, a material's or the camera's customData from another tool isn't
    Geumul's to drop when it writes the part again."""
    base = lineup.parent / "lineup/base.usda"
    parts = ("/World/Lights/rim", "/World/Looks/paint", "/World/Camera")
    stage = Usd.Stage.Open(str(base))
    for p in parts:
        stage.GetPrimAtPath(p).SetCustomDataByKey("erp", {"id": p})
    stage.GetRootLayer().Save()
    code, _, err = geumul(
        "set", "lineup", "lights.rim.intensity=70", "materials.paint.roughness=0.3", "camera.fov=40"
    )
    assert code == 0, err
    stage = Usd.Stage.Open(str(base))
    for p in parts:
        prim = stage.GetPrimAtPath(p)
        assert prim.GetCustomDataByKey("erp") == {"id": p}, p
        assert prim.GetCustomDataByKey("geumul")  # and Geumul's own written fresh
    assert base.read_text().count("dictionary erp") == 3  # in the file, not only in memory
    got = usd.read(lineup)
    assert got["lights"]["rim"]["intensity"] == 70
    assert got["materials"]["paint"]["roughness"] == 0.3
    assert got["camera"]["fov"] == 40


def test_another_tools_attributes_stay_through_a_save(lineup: Path, geumul) -> None:
    """An attribute another tool adds to a part isn't Geumul's to drop when it writes
    the part again, and doesn't make the part read as changed elsewhere."""
    from pxr import Sdf

    base = lineup.parent / "lineup/base.usda"
    parts = ("/World/Lights/rim", "/World/Looks/paint", "/World/Camera", "/World/Objects/block")
    before = usd.read(lineup)
    stage = Usd.Stage.Open(str(base))
    for p in parts:
        prim = stage.GetPrimAtPath(p)
        prim.CreateAttribute("userProperties:erp", Sdf.ValueTypeNames.String).Set(p)
    stage.GetRootLayer().Save()
    assert usd.read(lineup) == before  # the scene reads as it was written
    code, _, err = geumul(
        "set",
        "lineup",
        "lights.rim.intensity=70",
        "materials.paint.roughness=0.3",
        "camera.fov=40",
        "objects.block.at=[1, 0, 0]",
    )
    assert code == 0, err
    stage = Usd.Stage.Open(str(base))
    for p in parts:
        assert stage.GetPrimAtPath(p).GetAttribute("userProperties:erp").Get() == p, p
    assert base.read_text().count("userProperties:erp") == 4  # in the file, not only in memory
    got = usd.read(lineup)
    assert got["lights"]["rim"]["intensity"] == 70
    assert got["materials"]["paint"]["roughness"] == 0.3
    assert got["camera"]["fov"] == 40
    assert got["objects"]["block"]["at"] == [1, 0, 0]


def test_another_tools_child_prims_stay_through_a_save(lineup: Path, geumul) -> None:
    """A child prim another tool adds under a part isn't Geumul's to drop when it writes
    the part again (a material's own shaders are), and doesn't make the part read as
    changed elsewhere."""
    base = lineup.parent / "lineup/base.usda"
    added = {
        "/World/Lights/rim": ("Marker", "Scope"),
        "/World/Looks/paint": ("Preview", "Shader"),  # a shader of its own, beside Geumul's
        "/World/Camera": ("Rig", "Xform"),
        "/World/Objects/block": ("Label", "Scope"),
    }
    before = usd.read(lineup)
    stage = Usd.Stage.Open(str(base))
    for part, (name, type_) in added.items():
        stage.DefinePrim(f"{part}/{name}", type_)
    stage.GetRootLayer().Save()
    assert usd.read(lineup) == before  # the scene reads as it was written
    code, _, err = geumul(
        "set",
        "lineup",
        "lights.rim.intensity=70",
        "materials.paint.roughness=0.3",
        "camera.fov=40",
        "objects.block.at=[1, 0, 0]",
    )
    assert code == 0, err
    stage = Usd.Stage.Open(str(base))
    for part, (name, type_) in added.items():
        assert stage.GetPrimAtPath(f"{part}/{name}").GetTypeName() == type_, part
    text = base.read_text()
    for part, (name, type_) in added.items():
        assert f'def {type_} "{name}"' in text, part  # in the file, not only in memory
    # Geumul's own shader is still written once, with the new value
    assert [c.GetName() for c in stage.GetPrimAtPath("/World/Looks/paint").GetChildren()].count(
        "Surface"
    ) == 1
    got = usd.read(lineup)
    assert got["materials"]["paint"]["roughness"] == 0.3
    assert got["lights"]["rim"]["intensity"] == 70
    assert got["camera"]["fov"] == 40
    assert got["objects"]["block"]["at"] == [1, 0, 0]
    assert set(got["objects"]) == set(before["objects"])  # a child isn't read as an object
