# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""A model's own lighting (assets/lighting.py): the default, `geumul lighting`,
the pictures named by it, the server's route and rows, and a scene made from it."""

from __future__ import annotations

import asyncio
import json
import shutil
from pathlib import Path
from typing import Any

import aiohttp
import pytest

from conftest import Run
from geumul.assets.derived import THUMB_REV, strip_path, thumb_path, thumb_url
from geumul.assets.lighting import (
    DEFAULT,
    LightingError,
    check_lighting,
    fingerprint,
    lighting_path,
    lit_by,
    read_lighting,
    set_values,
    write_lighting,
)
from geumul.assets.store import AssetStore
from geumul.home import register_project
from geumul.server.app import start_app_server

REPO = Path(__file__).resolve().parents[2]
CHAIR = REPO / "parity" / "project" / "models" / "chair.glb"


@pytest.fixture
def web(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    """A stand-in for the built web app, as test_server.py's: the server starts without `npm run build`."""
    d = tmp_path / "web"
    d.mkdir()
    (d / "index.html").write_text("<!doctype html><title>geumul</title>")
    monkeypatch.setenv("GEUMUL_WEB_DIR", str(d))
    return d


def _model(project: Path, rel: str = "models/chair.glb") -> str:
    """Adds a copy of parity's chair at ``rel``; its asset id."""
    f = project / rel
    f.parent.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(CHAIR, f)
    store = AssetStore(project)
    from geumul.assets.ops import perform

    result, _ = perform(store, "add", {"files": [str(f)]}, "julia")
    return result["assets"][0]["id"]


def test_the_default_is_the_web_apps_default() -> None:
    web = json.loads((REPO / "web" / "src" / "scene" / "lighting-default.json").read_text())
    assert web == DEFAULT
    assert check_lighting(DEFAULT) == []


def test_set_values_reads_names_values_and_null() -> None:
    got = set_values(
        DEFAULT,
        ["key.intensity=4", "environment.rotate=90", "look.exposure=0.5", "rim=null", "fill.type=point",
         "fill.at=[1, 2, 3]", "environment.hdri=studio"],
    )  # fmt: skip
    assert got["lights"]["key"]["intensity"] == 4
    assert "rim" not in got["lights"]
    assert got["lights"]["fill"] == {"type": "point", "at": [1, 2, 3]}
    assert got["environment"] == {"hdri": "studio", "intensity": 0.35, "rotate": 90}
    assert got["look"]["exposure"] == 0.5
    assert DEFAULT["lights"]["rim"]["intensity"] == 1, "the default isn't changed"
    for bad in ("key.intensity", "=2", "environment=1"):
        with pytest.raises(LightingError):
            set_values(DEFAULT, [bad])


def test_check_lighting_uses_the_scenes_checks() -> None:
    assert check_lighting({"lights": {"key": {"type": "directional", "intensity": -1}}}) == [
        "lights.key.intensity: must be at least 0"
    ]
    assert check_lighting({"objects": {}}) == [
        "objects: lighting has lights, environment and look only"
    ]
    assert check_lighting([]) != []


def test_fingerprint_follows_the_setup_not_its_key_order() -> None:
    a = {"look": {"exposure": 0, "toneMapping": "pbr-neutral"}, "lights": {}}
    b = {"lights": {}, "look": {"toneMapping": "pbr-neutral", "exposure": 0}}
    assert fingerprint(a) == fingerprint(b)
    assert len(fingerprint(a)) == 12
    assert fingerprint(a) != fingerprint({**a, "lights": {"key": {"type": "directional"}}})


def test_the_cli_shows_sets_and_resets(project: Path, geumul: Run) -> None:
    aid = _model(project)
    code, out, _ = geumul("lighting", "models/chair.glb")
    assert code == 0
    shown = json.loads(out)
    assert (shown["path"], shown["asset"], shown["own"], shown["file"]) == ("models/chair.glb", aid, False, None)  # fmt: skip
    assert "rim" in shown["lighting"]["lights"]

    code, out, _ = geumul(
        "lighting", "models/chair.glb", "--set", "key.intensity=4", "--set", "rim=null"
    )
    assert code == 0
    shown = json.loads(out)
    assert (shown["path"], shown["asset"], shown["own"]) == ("models/chair.glb", aid, True)
    assert project / shown["file"] == lighting_path(project, aid)
    saved = json.loads(lighting_path(project, aid).read_text())
    assert saved["lights"] == {"key": {**DEFAULT["lights"]["key"], "intensity": 4}}

    code, out, _ = geumul("--json", "lighting", aid)
    shown = json.loads(out)
    assert (shown["own"], shown["fingerprint"]) == (True, fingerprint(saved))

    code, _, err = geumul("lighting", "models/chair.glb", "--set", "key.intensity=-3")
    assert code == 2
    assert "lights.key.intensity: must be at least 0" in err
    assert json.loads(lighting_path(project, aid).read_text()) == saved, "a bad change isn't saved"

    code, out, _ = geumul("lighting", "models/chair.glb", "--reset")
    assert code == 0
    shown = json.loads(out)
    assert (shown["path"], shown["own"]) == ("models/chair.glb", False)
    assert not lighting_path(project, aid).exists()


def test_the_cli_refuses_what_isnt_a_model(project: Path, geumul: Run) -> None:
    (project / "notes.txt").write_text("hi")
    geumul("add", "notes.txt")
    code, _, err = geumul("lighting", "notes.txt")
    assert code == 2
    assert "isn't a model" in err
    code, _, err = geumul("lighting", "models/chair.glb", "--reset", "--set", "key.intensity=1")
    assert code == 2


def test_a_bad_file_lights_by_the_default_and_says_why(project: Path, geumul: Run) -> None:
    aid = _model(project)
    f = lighting_path(project, aid)
    f.parent.mkdir(parents=True)
    f.write_text("{not json")
    own, bad = read_lighting(project, aid)
    assert own is None and bad and bad.startswith(f".geumul/lighting/{aid}.json isn't JSON")
    assert lit_by(project, aid) == (DEFAULT, None)
    code, out, err = geumul("lighting", "models/chair.glb")
    assert code == 0
    assert "lit by the default until that's fixed" in err


def test_new_lighting_deletes_only_that_models_old_pictures(project: Path) -> None:
    a = _model(project, "models/chair.glb")
    b = _model(project, "models/chair-copy.glb")  # the same bytes
    store = AssetStore(project)
    h = store.log.get(a).head["hash"]  # type: ignore[union-attr]
    lit = set_values(DEFAULT, ["key.intensity=3"])
    fp = write_lighting(store, a, lit)
    assert fp == fingerprint(lit)

    def pictures(fp: str | None) -> list[Path]:
        out = [thumb_path(project, h, fp), strip_path(project, h, fp)]
        for f in out:
            f.parent.mkdir(parents=True, exist_ok=True)
            f.write_bytes(b"webp")
        return out

    default = pictures(None)
    mine = pictures(fp)
    write_lighting(store, a, set_values(lit, ["key.intensity=5"]))
    assert not any(f.exists() for f in mine), "the pictures of the lighting it had go"
    assert all(f.exists() for f in default), "the default's pictures are other models' too"

    # b lit the same way as a was: those pictures are b's too, so they stay
    write_lighting(store, b, lit)
    write_lighting(store, a, lit)
    shared = pictures(fp)
    write_lighting(store, a, None)
    assert all(f.exists() for f in shared)
    write_lighting(store, b, None)
    assert not any(f.exists() for f in shared)


def test_a_scene_from_a_model_takes_its_lighting(project: Path, geumul: Run) -> None:
    _model(project)
    code, _, _ = geumul("new", "plain", "--from", "models/chair.glb")
    assert code == 0
    from geumul.scene import usd

    plain = usd.read(project / "scenes" / "plain.scene.usda")
    # without lighting of its own, a scene starts as any new scene does
    assert set(plain["lights"]) == {"key"}

    geumul(
        "lighting", "models/chair.glb", "--set", "key.intensity=4", "--set", "environment.rotate=45"
    )
    code, _, _ = geumul("new", "lit", "--from", "models/chair.glb")
    assert code == 0
    lit = usd.read(project / "scenes" / "lit.scene.usda")
    assert lit["lights"]["key"]["intensity"] == 4
    assert lit["environment"]["rotate"] == 45


def test_render_takes_lighting_default_only(project: Path, geumul: Run) -> None:
    from geumul.commands.render import render_options

    assert render_options({"lighting": "default"}, [])["lighting"] == "default"
    _model(project)
    code, _, err = geumul("render", "models/chair.glb", "--lighting", "own")
    assert code == 2
    assert '--lighting takes "default"' in err


@pytest.mark.usefixtures("web")
def test_the_server_saves_lighting_and_names_pictures_by_it(project: Path) -> None:
    aid = _model(project)
    p = register_project(project)
    assert p
    slug = p["slug"]
    js = {"Content-Type": "application/json"}

    async def go() -> None:
        server = await start_app_server(port=0)
        try:
            async with aiohttp.ClientSession() as s:
                rows_url = f"{server.url}api/projects/{slug}/assets"

                async def row() -> dict[str, Any]:
                    r = await s.get(rows_url)
                    return next(a for a in (await r.json())["assets"] if a["id"] == aid)

                plain = await row()
                assert "lighting" not in plain
                h = plain["head"]["hash"]
                base = f"/api/projects/{slug}"
                assert plain["thumb"] == thumb_url(base, h, None)

                lit = set_values(DEFAULT, ["key.intensity=3"])
                r = await s.post(
                    f"{rows_url}/lighting",
                    data=json.dumps({"asset": aid, "lighting": lit}),
                    headers=js,
                )
                assert r.status == 200
                got = await r.json()
                assert got == {"asset": aid, "lighting": lit, "fingerprint": fingerprint(lit)}
                now = await row()
                assert now["lighting"] == lit
                assert now["thumb"] == thumb_url(base, h, fingerprint(lit))

                bad = {"lights": {"key": {"type": "directional", "intensity": -1}}}
                r = await s.post(
                    f"{rows_url}/lighting",
                    data=json.dumps({"asset": aid, "lighting": bad}),
                    headers=js,
                )
                assert r.status == 422
                assert "must be at least 0" in (await r.json())["error"]

                lighting_path(project, aid).write_text("[]")
                broken = await row()
                assert "lighting" not in broken
                assert broken["lightingError"].startswith(f".geumul/lighting/{aid}.json: ")
                assert broken["thumb"] == thumb_url(base, h, None)

                r = await s.post(
                    f"{rows_url}/lighting",
                    data=json.dumps({"asset": aid, "lighting": None}),
                    headers=js,
                )
                assert (r.status, (await r.json())["fingerprint"]) == (200, None)
                assert not lighting_path(project, aid).exists()
        finally:
            await server.close()

    asyncio.run(go())


@pytest.mark.usefixtures("web")
def test_a_robots_thumbnail_is_lit_by_its_own_lighting(
    project: Path, geumul: Run, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A robot's card picture (#127) is named by its picture key and the fingerprint of its
    lighting, drawn with that lighting, and its old picture goes when its lighting changes."""
    import geumul.server.app as app

    drawn: list[dict[str, Any] | None] = []

    async def fake_robot_thumb(_engine: Any, **kw: Any) -> bytes:
        drawn.append(kw.get("lighting"))
        return b"RIFF-robot"

    monkeypatch.setattr(app, "render_robot_thumb", fake_robot_thumb)
    shutil.copytree(
        REPO / "geumul-cli" / "tests" / "fixtures" / "robot" / "arm_description",
        project / "arm_description",
    )
    urdf = "arm_description/urdf/arm.urdf"
    assert geumul("add", urdf)[0] == 0
    store = AssetStore(project)
    aid = next(a.id for a in store.log.in_use() if a.path == urdf)
    p = register_project(project)
    assert p
    slug = p["slug"]
    lit = set_values(DEFAULT, ["key.intensity=6", "rim=null"])

    async def go() -> None:
        server = await start_app_server(port=0)
        try:
            async with aiohttp.ClientSession() as s:
                rows_url = f"{server.url}api/projects/{slug}/assets"

                async def thumb() -> str:
                    r = await s.get(rows_url)
                    row = next(a for a in (await r.json())["assets"] if a["id"] == aid)
                    return row["thumb"]

                plain = await thumb()
                assert ".l" not in plain
                r = await s.get(f"{server.url}{plain.lstrip('/')}")
                assert r.status == 200
                assert drawn == [None], "by the default"

                r = await s.post(
                    f"{rows_url}/lighting",
                    data=json.dumps({"asset": aid, "lighting": lit}),
                    headers={"Content-Type": "application/json"},
                )
                assert r.status == 200
                own = await thumb()
                look = own.split("/thumbs/")[1].split(".")[0]
                assert own.endswith(f"/thumbs/{look}.l{fingerprint(lit)}.webp?r={THUMB_REV}")
                r = await s.get(f"{server.url}{own.lstrip('/')}")
                assert (r.status, await r.read()) == (200, b"RIFF-robot")
                assert drawn[-1] == lit, "by its own lighting"
                mine = thumb_path(project, look, fingerprint(lit))
                assert mine.exists()

                # a fingerprint it isn't lit by draws nothing
                r = await s.get(f"{server.url}api/projects/{slug}/thumbs/{look}.l{'0' * 12}.webp")
                assert r.status == 404
                assert len(drawn) == 2

                # new lighting: the old picture goes, the default's stays
                write_lighting(store, aid, set_values(lit, ["key.intensity=7"]))
                assert not mine.exists()
                assert thumb_path(project, look, None).exists()
        finally:
            await server.close()

    asyncio.run(go())


def test_the_built_in_environments_and_exr_files_check_out() -> None:
    from geumul.scene.files import scene_files

    for hdri in (
        "studio",
        "overcast",
        "sunset",
        "warehouse",
        "none",
        "hdri/shed.exr",
        "hdri/shed.HDR",
    ):
        assert check_lighting({"environment": {"hdri": hdri}}) == [], hdri
    assert check_lighting({"environment": {"hdri": "sky.png"}}) == [
        "environment.hdri: must be a .hdr or .exr file"
    ]
    assert check_lighting({"environment": {"hdri": "dusk"}}) != []
    # a built-in one is the app's, not a file of the project's
    assert scene_files({"environment": {"hdri": "sunset"}}) == []
    assert scene_files({"environment": {"hdri": "hdri/shed.exr"}}) == ["hdri/shed.exr"]


def test_the_shipped_hdris_are_there() -> None:
    for name in ("overcast", "sunset", "warehouse"):
        f = REPO / "web" / "public" / "hdri" / f"{name}.hdr"
        assert f.read_bytes()[:10] == b"#?RADIANCE", name
        assert f.stat().st_size < 2_000_000, "1k, as NOTICE says"
