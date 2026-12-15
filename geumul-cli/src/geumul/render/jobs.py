# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""`geumul render`'s work once the server has it, as src/render/jobs.ts does
it: which pictures to make, in what order, and where they go. Each picture
comes from the render page (the studio's own scene code); this file decides
the cameras, the themes and the layout, and writes the files to
<project>/.geumul/renders/.

  one view     <scene>.<view>.png                  (and one per --view)
  --sheet      <scene>.sheet.png                   front, right, top, iso at one scale
  --variants   <scene>.variants.png, then <scene>.<variant>.png each
  --turntable  <scene>.turntable.gif with --gif, .mp4 with --video, else <scene>.turntable.<i>.png

--sheet light+dark (the default for --sheet) puts a row in each theme.
"""

from __future__ import annotations

import base64
import math
import os
import re
import struct
import time
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, replace
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from geumul.assets.lighting import DEFAULT as DEFAULT_LIGHTING
from geumul.assets.lighting import lighting_scene_blocks
from geumul.exceptions import UsageError
from geumul.js import to_fixed
from geumul.render.engine import PageCalls, RenderEngine
from geumul.render.receipt import embed, git_state, read_file
from geumul.scene.feeds import frames_at, list_runs, read_run
from geumul.scene.files import (
    SceneError,
    SceneRef,
    file_entry,
    load_scene,
    problem_line,
    pushed_file,
    resolve_ref,
)
from geumul.scene.shots import scene_at_time
from geumul.scene.validate import check_scene, variant_scene

NAMED: dict[str, list[float]] = {
    "front": [0, 0],
    "back": [180, 0],
    "left": [-90, 0],
    "right": [90, 0],
    "top": [0, 89.9],
    "iso": [45, 30],
}
_VIEW = re.compile(r"^(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)$")

#: A view: a name, or [azimuth, elevation] in degrees.
View = str | list[float]


class RenderInputError(Exception):
    """Something about what was asked that can't be rendered: said to the person (422)."""


def _num(text: str) -> float:
    n = float(text)
    return int(n) if n.is_integer() else n


def parse_view(text: str) -> View:
    """ "front", "3/4" (= iso), or "<azimuth>,<elevation>" in degrees. Raises ValueError with a message for a person."""
    t = text.strip().lower()
    if t == "3/4":
        return "iso"
    if t in NAMED:
        return t
    if m := _VIEW.match(t):
        el = _num(m.group(2))
        if el < -89.9 or el > 89.9:
            raise ValueError(f"elevation {el} is out of range; use -89.9 to 89.9 degrees")
        return [_num(m.group(1)), el]
    raise ValueError(
        f'"{text}" isn\'t a view; use front, back, left, right, top, iso (or 3/4), or <azimuth>,<elevation> in degrees'
    )


def angles(v: View) -> list[float]:
    return NAMED[v] if isinstance(v, str) else list(v)


def _js_num(n: float) -> str:
    from geumul.js import js_str

    return js_str(n)


def view_label(v: View) -> str:
    return v if isinstance(v, str) else f"{_js_num(v[0])},{_js_num(v[1])}"


def file_label(v: View) -> str:
    return v if isinstance(v, str) else f"az{_js_num(v[0])}el{_js_num(v[1])}"


@dataclass
class Target:
    kind: str  # "scene" or "model"
    root: Path
    slug: str
    ref: SceneRef | None = None
    file: Path | None = None
    #: The file the page loads for a model, when it isn't ``file``: an FBX or USD's GLB.
    shown: Path | None = None
    #: How a model is lit: its own lighting, or None for the default (assets/lighting.py).
    lighting: dict[str, Any] | None = None


@dataclass
class Loaded:
    name: str
    #: For the caption.
    file: str
    data: dict[str, Any]
    raw: Any
    files: dict[str, dict[str, Any]]
    key: str
    warnings: list[str]
    #: From the project's folder: the scene, or the model, as its receipt names it.
    rel: str = ""
    #: Every file it loads, on disk: what a receipt's "uncommitted" looks at.
    disk: tuple[Path, ...] = ()


def _disk(main: Path, files: list[dict[str, Any]]) -> tuple[Path, ...]:
    out = [main]
    for f in files:
        out.append(Path(f["file"]))
        out.extend(Path(u) for u in f.get("uses") or [])
        out.extend(Path(m) for m in (f.get("meshes") or {}).values())
    return tuple(dict.fromkeys(out))


def _mtime(file: Path) -> float:
    from geumul.assets.disk import mtime_ms

    try:
        return mtime_ms(file.stat())
    except OSError:
        return 0


def _file_map(root: Path, slug: str, files: list[dict[str, Any]]) -> dict[str, dict[str, Any]]:
    return {f["ref"]: pushed_file(slug, root, f) for f in files}


def model_scene(
    rel: str, lighting: dict[str, Any] | None = None
) -> tuple[dict[str, Any], dict[str, Any]]:
    """A model on its own: a scene of just it, lit by ``lighting`` (a model's
    own, assets/lighting.py), or by the default every model is lit by."""
    setup = lighting if lighting is not None else DEFAULT_LIGHTING
    raw = {
        "geumul": 1,
        "units": "m",
        "objects": {"model": {"source": rel}},
        **lighting_scene_blocks(setup),
        "camera": {"view": "iso", "fit": 0.85, "fov": 30, "size": [1024, 1024]},
    }
    # A scene's source is a glTF file, but the page reads an STL or OBJ model too (by its
    # extension), so the check sees a glTF name and the scene then names the real file.
    checked = {**raw, "objects": {"model": {"source": "model.glb"}}}
    scene = check_scene(checked, lambda _p: True).scene
    assert scene is not None
    scene["objects"]["model"]["source"] = rel
    return raw, scene


def _load(target: Target) -> Loaded:
    if target.kind == "scene":
        assert target.ref is not None
        loaded = load_scene(target.root, target.ref)
        if not loaded.scene:
            raise SceneError(target.ref, [p for p in loaded.problems if p["level"] == "error"])
        return Loaded(
            name=target.ref.name,
            file=target.ref.file.name,
            data=loaded.scene,
            raw=loaded.raw,
            files=_file_map(target.root, target.slug, loaded.files),
            key=f"{target.slug}/{target.ref.rel}",
            warnings=[problem_line(target.ref, p) for p in loaded.problems if p["level"] == "warn"],
            rel=target.ref.rel,
            disk=_disk(target.ref.file, loaded.files),
        )
    assert target.file is not None
    shown = target.shown or target.file
    rel = "/".join(Path(os.path.relpath(shown, target.root)).parts)
    raw, data = model_scene(rel, target.lighting)
    entry = file_entry(target.root, rel, shown)
    return Loaded(
        # chair.glb's pictures are chair.*.png; chair.stl's are chair.stl.*.png, so the two don't overwrite each other
        name=re.sub(r"\.(glb|gltf)$", "", target.file.name, flags=re.I),
        file=target.file.name,
        data=data,
        raw=raw,
        files=_file_map(target.root, target.slug, [entry]),
        key=f"{target.slug}/{rel}",
        warnings=[],
        rel="/".join(Path(os.path.relpath(target.file, target.root)).parts),
        disk=_disk(target.file, [entry]),
    )


def _with_variant(base: Loaded, target: Target, variant: str) -> Loaded:
    """The base scene, or one variant of it, ready for the page."""
    read = variant_scene(base.raw, variant)
    if read is None:
        names = list(base.data.get("variants") or {})
        has = f"; it has {', '.join(names)}" if names else ""
        raise RenderInputError(f'{base.file} has no variant "{variant}"{has}')
    if read.scene is None:
        first = next((p for p in read.problems if p["level"] == "error"), {})
        raise RenderInputError(f'variant "{variant}": {first.get("message")}')
    files = base.files
    if target.kind == "scene":
        assert target.ref is not None
        # A variant may point a source somewhere else.
        for o in read.scene["objects"].values():
            r = o.get("source")
            if r and r not in files:
                file = resolve_ref(target.root, target.ref.file, r)
                if file:
                    files = {
                        **files,
                        r: pushed_file(target.slug, target.root, file_entry(target.root, r, file)),
                    }
    return replace(base, data=read.scene, raw=read.raw, files=files)


def _thumb_job(
    key: str, data: dict[str, Any], ref: str, url: str, size: int, beside: str | None = None
) -> dict[str, Any]:
    entry: dict[str, Any] = {"url": url, "mtime": 0}
    if beside:
        entry["beside"] = beside
    return {
        "key": key,
        "data": data,
        "files": {ref: entry},
        "theme": "dark",
        "size": [size, size],
        "view": angles("iso"),
        "fit": 0.85,
        "fov": data["camera"]["fov"],
        "clean": True,
        "background": "transparent",
        "viewName": "iso",
        "units": data["units"],
        "format": "webp",
    }


async def render_thumb(
    engine: RenderEngine,
    *,
    hash: str,  # noqa: A002 - the TypeScript's name
    url: str,
    size: int,
    ext: str = "glb",
    beside: str | None = None,
    lighting: dict[str, Any] | None = None,
) -> bytes:
    """A model version's thumbnail, as WebP: the model on its own from the iso
    view, clean, on a transparent background. ``url`` is where the page fetches
    the bytes: the server's object route. ``ext`` says how the page reads them
    (glb, stl or obj), and ``beside`` is the folder an OBJ's MTL files are read from."""
    ref = f"{hash}.{ext}"
    _raw, data = model_scene(ref, lighting)
    value, _cold, _ms = await engine.run(
        lambda page: page.render(_thumb_job(f"thumb/{hash}", data, ref, url, size, beside))
    )
    return base64.b64decode(value["png"])


async def render_robot_thumb(
    engine: RenderEngine,
    *,
    root: Path,
    slug: str,
    rel: str,
    size: int,
    lighting: dict[str, Any] | None = None,
) -> bytes:
    """A robot's thumbnail, as WebP: drawn at rest as a model's is, from its file in the
    project (``rel``), so its meshes are found as a scene finds them."""
    _raw, data = model_scene(rel, lighting)
    entry = pushed_file(slug, root, file_entry(root, rel, root / rel))
    job = _thumb_job(f"thumb/{rel}", data, rel, entry["url"], size)
    job["files"] = {rel: entry}
    value, _cold, _ms = await engine.run(lambda page: page.render(job))
    return base64.b64decode(value["png"])


async def render_scene_thumb(
    engine: RenderEngine, target: Target, *, size: tuple[int, int]
) -> tuple[bytes, list[float] | None]:
    """A scene's picture for the Scenes page, as WebP, and its size in metres
    (None when there's nothing to measure): from the scene's own camera view and
    fit, clean, on a transparent background, as the page drew them itself."""
    base = _load(target)
    cam = base.data["camera"]
    value, _cold, _ms = await engine.run(
        lambda page: page.render({
            "key": f"scene-thumb/{base.key}",
            "data": base.data,
            "files": base.files,
            "theme": "dark",
            "size": list(size),
            "view": angles(cam["view"]),
            "fit": cam["fit"],
            "fov": cam["fov"],
            "clean": True,
            "background": "transparent",
            "viewName": "scene",
            "units": base.data["units"],
            "format": "webp",
        })
    )  # fmt: skip
    measured = value.get("size")
    has_size = isinstance(measured, list) and any(n for n in measured)
    return base64.b64decode(value["png"]), measured if has_size else None


async def export_scene_glb(
    engine: RenderEngine, target: Target, variant: str | None = None
) -> dict[str, Any]:
    """A scene as one GLB, made from the studio's own scene in the render page (issue #179):
    { glb: bytes, leftOut, objects, groups, lights, warnings, cold }. Its camera stands where
    a render of the scene's camera does."""
    base = _load(target)
    scene = _with_variant(base, target, variant) if variant else base
    cam = scene.data["camera"]
    view = _own_camera(cam) or angles(cam["view"])
    value, cold, _ms = await engine.run(
        lambda page: page.export_glb({
            "key": f"export/{scene.key}",
            "data": scene.data,
            "files": scene.files,
            "theme": "dark",
            "size": cam["size"],
            "view": view,
            "fit": cam["fit"],
            "fov": cam["fov"],
            "clean": True,
            "background": "transparent",
            "viewName": "scene",
            "units": scene.data["units"],
        })
    )  # fmt: skip
    return {
        **value,
        "glb": base64.b64decode(value["glb"]),
        "warnings": scene.warnings,
        "cold": cold,
    }


async def test_scene(
    engine: RenderEngine, target: Target, *, only: str | None = None, fresh: bool = False
) -> dict[str, Any]:
    """``geumul test``: the scene's checks, as one result (scene/checks.py). The ones that need
    shapes run in the render page, on the studio's own scene; a result is saved and read back
    while the scene and its files are unchanged, without opening the page."""
    cold = False

    async def on_page(job: dict[str, Any]) -> dict[str, Any]:
        nonlocal cold
        value, cold, _ms = await engine.run(lambda p: p.run_checks(job))
        return value

    result = await scene_checks(on_page, target, only=only, fresh=fresh)
    return {**result, "cold": cold}


async def scene_checks(
    run_page: Callable[[dict[str, Any]], Awaitable[dict[str, Any]]],
    target: Target,
    *,
    only: str | None = None,
    fresh: bool = False,
) -> dict[str, Any]:
    """The scene's checks: ``geumul test``'s, and a render's strip's. ``run_page(job)`` runs the
    page's part, only when there's no saved result: through the engine, or on a page already open."""
    from geumul.scene.checks import run_checks

    assert target.ref is not None
    loaded = load_scene(target.root, target.ref)
    if not loaded.scene:
        raise SceneError(target.ref, [p for p in loaded.problems if p["level"] == "error"])
    scene = loaded.scene
    cam = scene["camera"]

    async def page(hangs: list[str], declared: list[dict[str, Any]]) -> dict[str, Any]:
        return await run_page({
            "key": f"test/{target.slug}/{target.ref.rel if target.ref else ''}",
            "data": scene,
            "files": _file_map(target.root, target.slug, loaded.files),
            "theme": "dark",
            "size": cam["size"],
            "view": _own_camera(cam) or angles(cam["view"]),
            "fit": cam["fit"],
            "fov": cam["fov"],
            "clean": True,
            "background": "transparent",
            "viewName": "test",
            "units": scene["units"],
            "hangs": hangs,
            "declared": declared,
        })  # fmt: skip

    result = await run_checks(target.root, scene, loaded.files, page, only=only, fresh=fresh)
    warnings = [problem_line(target.ref, p) for p in loaded.problems if p["level"] == "warn"]
    return {**result, "warnings": warnings}


async def fit_layout(engine: RenderEngine, target: Target, name: str) -> dict[str, Any]:
    """``geumul layout``'s collisions: which of the layout ``name``'s copies fit, tried in the
    render page on the scene with every copy in it (web/src/checks/layout.ts)."""
    from geumul.scene.files import load_raw
    from geumul.scene.layout import LayoutError, plan, with_copies

    assert target.ref is not None
    loaded = load_scene(target.root, target.ref)
    if not loaded.scene:
        raise SceneError(target.ref, [p for p in loaded.problems if p["level"] == "error"])
    layouts = loaded.scene["layouts"]
    if name not in layouts:
        raise RenderInputError(f'{target.ref.name} has no layout "{name}"')
    try:
        p = plan(name, loaded.raw, loaded.scene)
    except LayoutError as e:
        raise RenderInputError(f"{name}: {e}") from None
    candidate = load_raw(target.root, target.ref, with_copies(loaded.raw, name, p))
    if not candidate.scene:
        raise SceneError(target.ref, [x for x in candidate.problems if x["level"] == "error"])
    scene = candidate.scene
    cam = scene["camera"]
    value, cold, _ms = await engine.run(
        lambda page: page.fit_layout({
            "key": f"layout/{target.slug}/{target.ref.rel if target.ref else ''}",
            "data": scene,
            "files": _file_map(target.root, target.slug, candidate.files),
            "theme": "dark",
            "size": cam["size"],
            "view": _own_camera(cam) or angles(cam["view"]),
            "fit": cam["fit"],
            "fov": cam["fov"],
            "clean": True,
            "background": "transparent",
            "viewName": "layout",
            "units": scene["units"],
            "copies": [s.name for s in p.spots],
            "gap": layouts[name].get("gap", 0),
        })
    )  # fmt: skip
    return {**value, "cold": cold}


async def measure_scene(
    engine: RenderEngine, target: Target, a: str, b: str | None
) -> dict[str, Any]:
    """``geumul measure``: how big the things ``a`` picks are, and with ``b`` how far from what
    it picks and which way (scene/spatial.py), on the studio's own shapes in the render page."""
    from geumul.scene.select import select
    from geumul.scene.spatial import fronts, measured

    assert target.ref is not None
    loaded = load_scene(target.root, target.ref)
    if not loaded.scene:
        raise SceneError(target.ref, [p for p in loaded.problems if p["level"] == "error"])
    scene = loaded.scene
    picked: list[list[str]] = []
    for word in [a] if b is None else [a, b]:
        ids, err = select(word, scene)
        if err is not None:
            raise RenderInputError(f"{err} in {target.ref.name}")
        picked.append(ids)
    ids_a, ids_b = picked[0], picked[1] if b is not None else []
    cam = scene["camera"]
    value, cold, _ms = await engine.run(
        lambda p: p.measure({
            "key": f"measure/{target.slug}/{target.ref.rel if target.ref else ''}",
            "data": scene,
            "files": _file_map(target.root, target.slug, loaded.files),
            "theme": "dark",
            "size": cam["size"],
            "view": _own_camera(cam) or angles(cam["view"]),
            "fit": cam["fit"],
            "fov": cam["fov"],
            "clean": True,
            "background": "transparent",
            "viewName": "measure",
            "units": scene["units"],
            "a": ids_a,
            "b": ids_b,
            "fronts": fronts(scene, [*ids_a, *ids_b]),
        })
    )  # fmt: skip
    result = measured(target.root, scene, loaded.files, ids_a, ids_b, value)
    warnings = [problem_line(target.ref, p) for p in loaded.problems if p["level"] == "warn"]
    return {**result, "shapeless": value.get("shapeless", []), "warnings": warnings, "cold": cold}


async def render_strip(
    engine: RenderEngine,
    *,
    hash: str,
    url: str,
    size: int,
    clip: str,
    frames: int,
    still: bool = False,  # noqa: A002
    ext: str = "glb",
    beside: str | None = None,
    lighting: dict[str, Any] | None = None,
) -> tuple[dict[str, Any], bytes]:
    """A model version's hover strip, as WebP: ``clip`` posed at ``frames``
    times across it, each drawn as the thumbnail is, from one camera that
    frames every pose, laid left to right."""
    ref = f"{hash}.{ext}"
    _raw, data = model_scene(ref, lighting)
    job = {
        "clip": clip,
        "frames": frames,
        "still": still,
        "view": _thumb_job(f"strip/{hash}", data, ref, url, size, beside),
    }
    value, _cold, _ms = await engine.run(lambda page: page.strip(job))
    return value, base64.b64decode(value["image"])


def _own_camera(cam: dict[str, Any]) -> dict[str, Any] | None:
    """The scene's camera where camera.at stands it, as the page takes a studio
    camera; without a target, the page looks at the middle of the scene."""
    if "at" not in cam:
        return None
    return _drop_none({"position": cam["at"], "target": cam.get("target"), "fov": cam["fov"]})


def _drop_none(d: dict[str, Any]) -> dict[str, Any]:
    """What JSON.stringify sends of an object with undefined values: without them."""
    return {k: v for k, v in d.items() if v is not None}


def _tenth_mm(v: list[Any]) -> list[Any]:
    """Metres to a tenth of a millimetre: as exact as a picture needs, and short."""
    return [round(x, 4) if isinstance(x, float) else x for x in v]


def checks_found(tested: dict[str, Any]) -> list[dict[str, Any]]:
    """``geumul test``'s failures, one per thing found, for --annotate checks to draw: the
    check's name, its sentence, the objects it's about and its spot (scene units; null for
    one with no spot, as a count). A failing check with nothing found is one entry of its own."""
    out: list[dict[str, Any]] = []
    for c in tested.get("checks") or []:
        if c.get("ok") is not False:
            continue
        found = [f for f in c.get("found") or [] if isinstance(f, dict)]
        for f in found or [c]:
            ids = [f[k] for k in ("id", "a", "b") if isinstance(f.get(k), str)]
            ids += [o for o in f.get("objects") or [] if isinstance(o, str) and o not in ids]
            at = f.get("at")
            out.append({
                "check": c["name"],
                "says": f.get("says") or c.get("says") or "",
                "of": ids,
                "at": at if isinstance(at, list) and len(at) == 3 else None,
            })  # fmt: skip
    return out


def _page_annotate(opts: dict[str, Any], failing: list[dict[str, Any]]) -> dict[str, Any] | None:
    """--annotate as the render page takes it: checks: True becomes the failures to draw."""
    ask = opts.get("annotate")
    if not ask or not ask.get("checks"):
        return ask
    return {**ask, "checks": failing}


def _check_annotate(ask: dict[str, Any] | None, base: Loaded) -> None:
    """--annotate dims=<thing>: each an object's id or a group's name (render/annotate.ts's membersOf)."""
    objects: dict[str, Any] = base.data.get("objects") or {}
    groups = {o.get("group") for o in objects.values() if isinstance(o, dict)} - {None}
    for name in (ask or {}).get("dims") or []:
        if name in objects or any(g == name or g.startswith(f"{name} / ") for g in groups):
            continue
        raise RenderInputError(
            f'--annotate dims: no object or group "{name}" in {base.file}; `geumul inspect` lists them'
        )


def check_mark(found: dict[str, Any]) -> str:
    """The strip's word on the scene's checks: ✓ 7/7, or how many failed or couldn't run."""
    total, failed, skipped = found["total"], found["failed"], found["skipped"]
    if failed:
        return f"✗ {failed} of {total} failed"
    if skipped:
        return f"{found['passed']} of {total} passed, {skipped} couldn't run"
    return f"✓ {total}/{total}"


def _checks_in_receipt(found: dict[str, Any]) -> dict[str, Any]:
    """A receipt's checks: the counts, and what each that didn't pass says."""
    return {
        **{k: found[k] for k in ("passed", "failed", "skipped", "total")},
        "says": [c["says"] for c in found["checks"] if c["ok"] is not True and c.get("says")],
    }


def receipt_base(
    target: Target,
    base: Loaded,
    opts: dict[str, Any],
    git: dict[str, Any] | None,
    checks: dict[str, Any],
) -> Callable[[dict[str, Any] | None, str, list[int]], dict[str, Any]]:
    """What every picture of this render shares in its receipt (#215), and a function
    that adds one picture's own: where it was taken from and what it measured."""
    from geumul import __version__
    from geumul.context_line import context_line, token
    from geumul.home import named_project

    # the name links use: its name on the list, else its folder's (not a render's own name for it)
    named = named_project(target.root)
    project = named["slug"] if named else target.slug

    common: dict[str, Any] = _drop_none(
        {
            "geumul": __version__,
            "project": project,
            "kind": target.kind,
            "file": base.rel or base.file,
            "variant": opts.get("variant"),
            "shot": opts.get("shot"),
            "at": opts.get("at"),
            "git": git,
            "theme": opts.get("theme", "dark"),
            "background": opts.get("background", "theme"),
            "lighting": opts.get("lighting"),
            "clean": True if opts.get("clean") else None,
            # what --annotate asked for, so `render <png>` draws the same again
            "annotate": opts.get("annotate"),
            "quality": "preview",
            "command": opts.get("command"),
        }
    )

    def one(shot_from: dict[str, Any] | None, file: str, size: list[int]) -> dict[str, Any]:
        r: dict[str, Any] = {**common, "image": Path(file).name, "size": size}
        if checks:  # filled in once the page has run them, before the first picture
            r["checks"] = checks
        cam = (shot_from or {}).get("camera")
        if cam:
            r["camera"] = {
                "position": _tenth_mm(cam["position"]),
                "target": _tenth_mm(cam["target"]),
                "fov": cam["fov"],
            }
            if target.kind == "scene" and target.ref is not None:
                # the line `geumul render "<line>"` reads: this scene from this camera
                r["link"] = context_line(
                    {"token": token(project, scene=target.ref.name), "camera": r["camera"]}
                )
        if shot_from and shot_from.get("annotations") is not None:
            r["annotations"] = shot_from["annotations"]
        if shot_from and "triangles" in shot_from:
            r["facts"] = {
                "size": _tenth_mm(shot_from.get("size") or []),
                "units": "m",  # the page measures in metres, whatever the scene's units
                "triangles": shot_from["triangles"],
            }
        return r

    return one


async def render(
    engine: RenderEngine,
    target: Target,
    opts: dict[str, Any],
    studio_camera: dict[str, Any] | None = None,
    progress: Callable[[int, int, float], None] | None = None,
) -> dict[str, Any]:
    """Makes the pictures ``opts`` asks for: { paths, cold, startMs, size, what, warnings },
    and for a shot's video or GIF, ``asset``: { file, note }, the version for the caller to add.
    ``progress`` hears of each frame of a shot's video: (frame, frames, ms it took)."""
    base = _load(target)
    shot: str | None = opts.get("shot")
    if shot is not None:
        if target.kind != "scene":
            raise RenderInputError("--shot is for a scene; a model has no shots")
        shots = base.data.get("shots") or {}
        if shot not in shots:
            have = ", ".join(shots) or "none yet; `geumul shot <scene> add <name>` makes one"
            raise RenderInputError(f'{base.file} has no shot "{shot}" (its shots: {have})')
    # With --shot, --at is the shot's time; a run plays under it only when --run names one.
    run_opts = {**opts, "at": None} if shot is not None and opts.get("run") is None else opts
    pose, at_words, at_warnings = _pose_at(target, run_opts)
    if isinstance(opts.get("seen"), int) and target.kind == "scene":
        base, then, said = _as_at_change(base, target, opts["seen"], opts.get("version"))
        at_words = at_words or then
        at_warnings = [*at_warnings, *said]
    _check_annotate(opts.get("annotate"), base)
    marks_checks = bool((opts.get("annotate") or {}).get("checks"))
    # --annotate checks: what failed, filled in once the checks have run on the page
    failing: list[dict[str, Any]] = []
    if marks_checks:
        if target.kind != "scene":
            raise RenderInputError("--annotate checks is for a scene; a model has no checks")
        if isinstance(opts.get("seen"), int) or opts.get("version"):
            raise RenderInputError(
                "--annotate checks draws the scene as it is now, not an older one"
            )
    out_dir = target.root / ".geumul" / "renders"
    out_dir.mkdir(parents=True, exist_ok=True)
    git = git_state(target.root, list(base.disk))
    # the strip's file says its commit, and * when its own files have uncommitted changes
    ref = f"@{git['commit']}{'*' if git['dirty'] else ''}" if git else ""
    stamp = ""
    if opts.get("unique"):
        stamp = "." + datetime.now(UTC).strftime("%Y%m%dT%H%M%S")

    def out(name: str) -> str:
        return str(out_dir / f"{name}{stamp}")

    checked: dict[str, Any] = {}
    stamped = receipt_base(target, base, opts, git, checked)

    def before(file: str) -> dict[str, Any] | None:
        """The picture this one replaces, by its receipt: the strip's "since the last render"."""
        old = read_file(Path(file)) if not stamp else None
        if not old or (old.get("facts") or {}).get("units") != "m":
            return None
        return {"facts": old["facts"]}

    receipts: dict[str, dict[str, Any]] = {}

    def write(file: str, b64: str, shot_from: dict[str, Any] | None = None) -> str:
        """``shot_from``: the page's answer for a picture of one view, for its receipt's
        camera and facts. Every PNG gets a receipt; a GIF or a video doesn't yet."""
        data = base64.b64decode(b64)
        if file.endswith(".png"):
            # the picture's own size, from its header: a sheet's isn't any one view's
            receipts[file] = stamped(shot_from, file, list(struct.unpack(">II", data[16:24])))
            data = embed(data, receipts[file])
        # Written whole and renamed into place, so a reader never sees half a PNG.
        tmp = f"{file}.{os.getpid()}.tmp"
        Path(tmp).write_bytes(data)
        os.replace(tmp, file)
        return file

    camera = opts.get("camera", "scene")
    look = opts.get("look")
    if look:
        # the view a message's line names (`render "<line>"`): drawn as a studio camera is
        studio_camera, camera = look, "studio"
        if target.kind == "model":
            _stand_as_the_viewer_does(base, target)
    if camera == "studio" and not studio_camera:
        raise RenderInputError(
            f"the studio doesn't have {base.name} open, so there's no camera to render from; "
            "open it, or leave out --camera studio"
        )
    views: list[View] = opts.get("views") or []
    sheet: list[str] | None = opts.get("sheet")
    variants_opt: list[str] | None = opts.get("variants")
    turn: dict[str, Any] | None = opts.get("turntable")
    variant: str | None = opts.get("variant")
    size = opts.get("size") or (
        [800, 600]
        if sheet or variants_opt is not None or (shot is not None and opts.get("at") is None)
        else base.data["camera"]["size"]
    )
    movie = "mp4" if opts.get("video") else "gif" if opts.get("gif") else None
    if shot is not None and movie:
        size = opts.get("size") or base.data["camera"]["size"]
        if opts.get("draft"):
            size = [max(16, size[0] // 2), max(16, size[1] // 2)]
        if movie == "mp4":
            # H.264 takes even sizes only
            size = [size[0] - size[0] % 2, size[1] - size[1] % 2]
    fit = opts.get("fit") if opts.get("fit") is not None else base.data["camera"]["fit"]

    def job(scene: Loaded, view: Any, theme: str, **extra: Any) -> dict[str, Any]:
        is_view = isinstance(view, str | list)
        j = {
            "key": scene.key,
            "data": scene.data,
            "files": scene.files,
            "theme": theme,
            "size": size,
            "view": angles(view) if is_view else view,
            "fit": fit,
            "fov": base.data["camera"]["fov"],
            "clean": bool(opts.get("clean")),
            "background": opts.get("background", "theme"),
            "caption": f"{scene.file}{ref}  ·  {at_words}" if at_words else f"{scene.file}{ref}",
            "viewName": view_label(view) if is_view else cam_words,
            "units": base.data["units"],
            "pose": pose,
            "clip": opts.get("clip"),
            "annotate": _page_annotate(opts, failing),
            # geumul's mark on what render exports; the server's thumbnails and stills go without
            "mark": opts.get("mark") is not False,
            **extra,
        }
        return _drop_none(j)

    notes: list[str] = []
    cam_words = (
        "the picture's view"
        if opts.get("beside")
        else "the message's view"
        if look
        else "studio camera"
    )

    def note(r: dict[str, Any]) -> None:
        for n in r.get("notes") or []:
            if n not in notes:
                notes.append(n)

    name = f"{base.name}.{variant}" if variant else base.name
    scene = _with_variant(base, target, variant) if variant else base

    def cam_view(v: View) -> Any:
        return studio_camera if camera == "studio" else v

    async def work(page: PageCalls) -> tuple[list[str], str]:
        nonlocal ref
        # the strip's ✓: the scene's checks, saved until its files change (scene/checks.py)
        stripped = not (opts.get("clean") or movie or turn or sheet or variants_opt is not None)
        # and --annotate checks draws what failed, from the same run
        if target.kind == "scene" and (stripped or marks_checks):
            try:
                found = await scene_checks(page.run_checks, target)
            except Exception as e:  # a check that can't run doesn't stop the picture
                notes.append(f"couldn't run the scene's checks: {e}")
            else:
                failing[:] = checks_found(found)
                if stripped:
                    checked.update(_checks_in_receipt(found))
                    ref = f"{ref}  ·  {check_mark(found)}"
        if shot is not None and movie:
            assert movie_file is not None
            movie_file.parent.mkdir(parents=True, exist_ok=True)
            return await _shot_movie(page, scene, shot, opts, job, str(movie_file), write, note, progress)  # fmt: skip
        if shot is not None:
            return await _shot(page, scene, shot, opts, job, out(f"{name}.{shot}"), write, note, studio_camera if look else None, ref, before)  # fmt: skip
        if turn:
            return await _turntable(page, scene, opts, job, out(f"{name}.turntable"), write, note)

        if variants_opt is not None:
            names = variants_opt or list(base.data.get("variants") or {})
            if not names:
                raise RenderInputError(f"{base.file} declares no variants")
            loaded = [_with_variant(base, target, v) for v in names]
            themes = sheet or [opts.get("theme", "dark")]

            # Each variant from its own camera (a variant may be a camera angle), unless --view says.
            def view_of(v: Loaded) -> View:
                return views[0] if views else v.data["camera"]["view"]

            # One scale for the whole lineup: the farthest any variant needs.
            distance = await _shared_distance(
                page, [job(v, cam_view(view_of(v)), themes[0]) for v in loaded]
            )
            tiles: list[str] = []
            singles: list[str] = []
            for theme in themes:
                for i, v in enumerate(loaded):
                    r = await page.render(
                        job(
                            v,
                            cam_view(view_of(v)),
                            theme,
                            distance=distance,
                            label=names[i],
                            caption=None,
                        )
                    )
                    note(r)
                    tiles.append(r["png"])
                    if theme == themes[0]:
                        one = await page.render(
                            job(
                                v,
                                cam_view(view_of(v)),
                                theme,
                                size=opts.get("size") or base.data["camera"]["size"],
                            )
                        )
                        note(one)
                        singles.append(
                            write(f"{out(f'{base.name}.{names[i]}')}.png", one["png"], one)
                        )
            composed = await page.compose(
                {"tiles": tiles, "cols": len(loaded), "gap": 2, "gapColor": "#808080"}
            )
            return [write(f"{out(f'{base.name}.variants')}.png", composed), *singles], (
                f"variants {','.join(names)} · {'+'.join(themes)}"
            )

        if sheet:
            # Front, right, top and iso at true relative scale, a row per theme.
            sheet_views: list[View] = views if len(views) > 1 else ["front", "right", "top", "iso"]
            distance = await _shared_distance(page, [job(scene, v, sheet[0]) for v in sheet_views])
            tiles = []
            for theme in sheet:
                for v in sheet_views:
                    r = await page.render(
                        job(
                            scene,
                            v,
                            theme,
                            distance=distance,
                            label=f"{view_label(v)} · {theme}",
                            caption=None,
                        )
                    )
                    note(r)
                    tiles.append(r["png"])
            composed = await page.compose(
                {"tiles": tiles, "cols": len(sheet_views), "gap": 2, "gapColor": "#808080"}
            )
            return [write(f"{out(f'{name}.sheet')}.png", composed)], f"sheet {'+'.join(sheet)}"

        # With no --view, the scene's own camera: where camera.at stands it, else its view.
        own = _own_camera(scene.data["camera"]) if camera == "scene" and not views else None
        shown: list[Any] = (
            ["studio"]
            if camera == "studio"
            else ["camera"]
            if own
            else views or [scene.data["camera"]["view"]]
        )
        said = {"studio": cam_words, "camera": "the scene's camera"}
        paths = []
        for v in shown:
            placed = studio_camera if v == "studio" else own if v == "camera" else v
            label = ("view" if look else "studio") if v == "studio" else v if v == "camera" else file_label(v)  # fmt: skip
            file = f"{out(f'{name}.{label}')}.png"
            # the strip names where it's seen from: the scene's camera isn't the studio's
            seen = {"viewName": said["camera"]} if v == "camera" else {}
            r = await page.render(
                job(scene, placed, opts.get("theme", "dark"), before=before(file), **seen)
            )
            note(r)
            paths.append(write(file, r["png"], r))
        return paths, ", ".join(
            said[v] if isinstance(v, str) and v in said else view_label(v) for v in shown
        )

    movie_file = None
    if shot is not None and movie:
        assert target.ref is not None
        named = f"{shot}.{variant}" if variant else shot
        movie_file = target.root / "renders" / base.name / f"{named}.{movie}"

    async def then_and_now(page: PageCalls) -> tuple[list[str], str]:
        """`render <png>`: the picture again, and beside it the old one it was made from (#215)."""
        paths, what = await work(page)
        then = Path(opts["beside"])
        if then.suffix.lower() != ".png" or then.read_bytes()[:8] != b"\x89PNG\r\n\x1a\n":
            raise RenderInputError(f"{then.name} isn't a PNG")
        now = Path(paths[0])
        composed = await page.compose({
            "tiles": [base64.b64encode(then.read_bytes()).decode(), base64.b64encode(now.read_bytes()).decode()],
            "cols": 2,
            "gap": 2,
            "gapColor": "#808080",
        })  # fmt: skip
        beside = write(str(now.with_name(f"{now.stem}.then-now.png")), composed)
        return [*paths, beside], f"{what}, beside {then.name}"

    (paths, what), cold, start_ms = await engine.run(then_and_now if opts.get("beside") else work)
    done: dict[str, Any] = {
        "paths": paths,
        "cold": cold,
        "startMs": start_ms,
        "size": size,
        "what": f"{what} · {at_words}" if at_words else what,
        "warnings": [*scene.warnings, *at_warnings, *(f"the render page {n}" for n in notes)],
        # each picture's receipt, as its PNG carries it (null for a GIF or a video)
        "receipts": [receipts.get(p) for p in paths],
        # --annotate: what each picture had drawn on it, or left out and why (null without)
        **(
            {"annotations": [(receipts.get(p) or {}).get("annotations") for p in paths]}
            if opts.get("annotate")
            else {}
        ),
    }
    if movie_file is not None:
        assert shot is not None and target.ref is not None
        done["asset"] = {
            "file": str(movie_file),
            "note": movie_note(target, base, shot, opts),
        }
    return done


def movie_note(target: Target, base: Loaded, shot: str, opts: dict[str, Any]) -> str:
    """A shot's video's version note: the scene change it was made at, and what of the
    shot it holds when that isn't all of it, at full size: "Rendered at change 14 ·
    1 to 3 s of 8 s · draft, half size"."""
    from geumul.scene.files import read_log

    assert target.ref is not None
    seen = opts.get("seen")
    change = seen if isinstance(seen, int) else len(read_log(target.root, target.ref))
    words = [f"Rendered at change {change}" if change else "Rendered"]
    lo, hi, length = shot_range(base.data["shots"][shot], opts)
    if (lo, hi) != (0, length):
        words.append(f"{lo:g} to {hi:g} s of {length:g} s")
    if opts.get("draft"):
        words.append("draft, half size")
    return " · ".join(words)


def shot_range(s: dict[str, Any], opts: dict[str, Any]) -> tuple[float, float, float]:
    """(from, to, length) in seconds: --from and --to, else the whole shot; refused when
    they don't fit in it."""
    length = float(s["duration"])
    lo = float(opts["from"]) if opts.get("from") is not None else 0.0
    hi = float(opts["to"]) if opts.get("to") is not None else length
    if hi > length:
        raise RenderInputError(
            f"--to {hi:g} is past the end of the shot, which is {length:g} s long"
        )
    if lo >= hi:
        raise RenderInputError(f"--from {lo:g} must come before --to {hi:g}")
    return lo, hi, length


def _as_at_change(
    base: Loaded, target: Target, seen: int, version: int | None = None
) -> tuple[Loaded, str, list[str]]:
    """The scene as it was at change ``seen`` (what a message's line saw), or after
    version ``version`` (its ``seen`` is that version's change count: scene/versions.py),
    rebuilt from its log; as it is now, and said so, when the file changed in ways the log
    doesn't have. The caption's words, and what to say."""
    from geumul.linked import scene_at
    from geumul.scene.files import read_log, scene_files
    from geumul.scene.robot import robots_in

    assert target.ref is not None
    scene_file = target.ref.file
    log = read_log(target.root, target.ref)
    if len(log) <= seen:
        return base, "", []
    now = len(log)
    raw = scene_at(base.raw, log, seen)
    read = (
        check_scene(
            raw,
            lambda f: (
                (file := resolve_ref(target.root, scene_file, f)) is not None and file.exists()
            ),
            robots_in(target.root, scene_file),
        )
        if raw is not None
        else None
    )
    if version is not None:
        from geumul.scene.files import read_lines
        from geumul.scene.versions import versions

        latest = versions(read_lines(target.root, target.ref))[-1]["v"]
        if read is None or read.scene is None:
            return (
                base,
                "",
                [
                    f"{base.name}'s file was changed outside Geumul since v{version}, "
                    "so this is the scene now"
                ],
            )
    if read is None or read.scene is None:
        later = now - seen
        return (
            base,
            "",
            [
                f"{base.name} has had {later} {'change' if later == 1 else 'changes'} since the message "
                f"(it saw change {seen}), and its file was changed outside them, so this is the scene now"
            ],
        )
    files = []
    for r in scene_files(raw):
        file = resolve_ref(target.root, scene_file, r)
        if file is not None:
            files.append(file_entry(target.root, r, file))
    then = replace(
        base,
        data=read.scene,
        raw=raw,
        files=_file_map(target.root, target.slug, files),
        key=f"{base.key}@{seen}",
    )
    if version is not None:
        return then, f"as at v{version}", [f"{base.name} as at v{version}; it's at v{latest} now"]
    return (
        then,
        f"as at change {seen}",
        [f"{base.name} as at change {seen}, as the message saw it; it's at {now} now"],
    )


def _stand_as_the_viewer_does(base: Loaded, target: Target) -> None:
    """Moves a model as the viewer moves it, centered on the grid with its lowest point on it
    (web/src/viewer/model-view.ts), so a camera from the viewer sees what it saw."""
    from geumul.assets.derived import MESH
    from geumul.scene.gltf import read_gltf
    from geumul.scene.meshes import read_mesh

    file = target.shown or target.file
    assert file is not None
    try:
        g = read_mesh(file, file.suffix) if MESH.search(file.name) else read_gltf(file)
    except Exception:  # noqa: BLE001 - drawn where it is, then
        return
    lo, hi = g["min"], g["max"]
    if not all(math.isfinite(x) for x in (*lo, *hi)):
        return
    base.data["objects"]["model"]["position"] = [
        -(lo[0] + hi[0]) / 2,
        -lo[1],
        -(lo[2] + hi[2]) / 2,
    ]


def _pose_at(
    target: Target, opts: dict[str, Any]
) -> tuple[dict[str, Any] | None, str | None, list[str]]:
    """For --at: the frames the render page needs to pose the scene at that time in a run (the
    newest, unless --run names one), the caption's words for it, and any warning."""
    at, run = opts.get("at"), opts.get("run")
    if at is None:
        if run is not None:
            raise RenderInputError("--run needs --at: the time in the run to render")
        return None, None, []
    if target.kind != "scene" or target.ref is None:
        raise RenderInputError("--at renders a moment of a scene's run; a model has no runs")
    name = target.ref.name
    if run is None:
        runs = list_runs(target.root, name)
        if not runs:
            raise RenderInputError(
                f"{name} has no runs yet; record one with `geumul feed {name} --stdin`"
            )
        run = runs[0]["run"]
    try:
        frames = read_run(target.root, name, run)
    except UsageError as e:
        raise RenderInputError(str(e)) from None
    if not frames:
        raise RenderInputError(f"run {run} of {name} has no frames")
    first, last = min(f["t"] for f in frames), max(f["t"] for f in frames)
    warnings = []
    if not first <= at <= last:
        warnings.append(
            f"--at {at:g} is outside run {run} ({first:g} to {last:g} s); "
            f"each object is shown at its {'first' if at < first else 'last'} place"
        )
    return {"frames": frames_at(frames, at), "t": at}, f"run {run} at {at:g} s", warnings


async def _shared_distance(page: PageCalls, jobs: list[dict[str, Any]]) -> float | None:
    """The farthest distance any of the jobs needs, so they all show at one scale."""
    d = 0.0
    for j in jobs:
        if not isinstance(j["view"], list):
            return None  # a studio camera keeps its own distance
        f = await page.frame(j)
        if f:
            d = max(d, f["distance"])
    return d or None


def key_times(shot: dict[str, Any]) -> list[float]:
    """Every time a shot has a key at, on any track, in order: the moments its sheet shows."""
    return sorted({k["t"] for keys in shot["tracks"].values() for k in keys})


async def _shot(
    page: PageCalls,
    scene: Loaded,
    shot: str,
    opts: dict[str, Any],
    job: Any,
    stem: str,
    write: Any,
    note: Any,
    look: dict[str, Any] | None,
    ref: str = "",
    before: Any = lambda _file: None,
) -> tuple[list[str], str]:
    """A shot's sheet (a tile at each key's time) or, with --at, one frame of it: the scene
    as the shot has it then (scene/shots.py, the studio's own arithmetic), seen from the
    shot's camera, unless --view or a message's line says where to look from."""
    s = scene.data["shots"][shot]
    views = opts.get("views") or []
    theme = opts.get("theme", "dark")

    def at(t: float) -> tuple[Loaded, Any, str]:
        """The scene at t, where it's seen from, and what the caption calls that."""
        posed = replace(scene, data=scene_at_time(scene.data, shot, t))
        if look:
            return posed, look, "the message's view"
        own = _own_camera(posed.data["camera"])
        if views or not own:
            v = views[0] if views else posed.data["camera"]["view"]
            return posed, v, view_label(v)
        return posed, own, "the shot's camera"

    words = f"shot {shot}"
    if opts.get("at") is not None:
        t = float(opts["at"])
        posed, placed, seen = at(t)
        caption = f"{scene.file}{ref}  ·  {words} at {t:g} s"
        side = f".{file_label(views[0])}" if views and not look else ""
        file = f"{stem}{side}.{t:g}s.png"
        r = await page.render(
            job(posed, placed, theme, caption=caption, viewName=seen, before=before(file))
        )
        note(r)
        return [write(file, r["png"], r)], f"{words} at {t:g} s"

    times = key_times(s) or [0.0]
    frames = [(t, *at(t)) for t in times]
    # One scale for every tile when the camera fits the scene, so a move reads as a move.
    fitted = [job(p, v, theme) for _, p, v, _ in frames if isinstance(v, str | list)]
    distance = await _shared_distance(page, fitted) if len(fitted) == len(frames) else None
    tiles = []
    for t, posed, placed, _ in frames:
        r = await page.render(
            job(posed, placed, theme, distance=distance, label=f"{shot} at {t:g} s", caption=None)
        )
        note(r)
        tiles.append(r["png"])
    composed = await page.compose(
        {"tiles": tiles, "cols": min(4, len(tiles)), "gap": 2, "gapColor": "#808080"}
    )
    keys = ", ".join(f"{t:g}" for t in times)
    return [write(f"{stem}.keys.png", composed)], f"{words} · keys at {keys} s"


async def _shot_movie(
    page: PageCalls,
    scene: Loaded,
    shot: str,
    opts: dict[str, Any],
    job: Any,
    file: str,
    write: Any,
    note: Any,
    progress: Callable[[int, int, float], None] | None,
) -> tuple[list[str], str]:
    """A shot played as an MP4 or a GIF: a frame every 1/fps s of the shot's clock from --from
    to --to, each the scene as the shot has it then, from the shot's camera (or --view's)."""
    s = scene.data["shots"][shot]
    lo, hi, _ = shot_range(s, opts)
    fps = s.get("fps") or 24
    count = max(1, round((hi - lo) * fps))
    views = opts.get("views") or []
    theme = opts.get("theme", "dark")
    video = file.endswith(".mp4")

    def at(i: int) -> dict[str, Any]:
        posed = replace(scene, data=scene_at_time(scene.data, shot, lo + i / fps))
        own = _own_camera(posed.data["camera"])
        placed = views[0] if views else own or posed.data["camera"]["view"]
        return job(posed, placed, theme, label=None, caption=None)

    extra: dict[str, Any] = {}
    if video:
        first = at(0)
        # An MP4 has no see-through: a transparent background is the theme's.
        if first.get("background") == "transparent":
            extra["background"] = "theme"
        w, h = first["size"]
        await page.video_start({"width": w, "height": h, "fps": fps})
        extra["video"] = True
    pngs = []
    for i in range(count):
        t0 = time.perf_counter()
        r = await page.render({**at(i), **extra})
        note(r)
        if not video:
            pngs.append(r["png"])
        if progress:
            progress(i + 1, count, (time.perf_counter() - t0) * 1000)
    what = f"shot {shot} · {count} frames at {fps:g} fps"
    if video:
        made = await page.video_end()
        if made["codec"] != "avc":
            note({"notes": [f"encoded as {made['codec'].upper()}: this browser has no H.264 encoder"]})  # fmt: skip
        return [write(file, made["mp4"])], what
    return [write(file, await page.gif({"frames": pngs, "delayMs": round(1000 / fps)}))], what


async def _turntable(
    page: PageCalls, scene: Loaded, opts: dict[str, Any], job: Any, stem: str, write: Any, note: Any
) -> tuple[list[str], str]:
    turn = opts["turntable"]
    frames, swing, gif = turn["frames"], turn.get("swing"), bool(turn.get("gif"))
    video = bool(turn.get("video"))
    views = opts.get("views") or []
    az, el = angles(views[0] if views else "iso")
    theme = opts.get("theme", "dark")
    # Swinging: a sine either side of the view, so the loop has no jump. Else all the way round.
    azimuths = [
        az + swing * math.sin((2 * math.pi * i) / frames) if swing else az + (360 * i) / frames
        for i in range(frames)
    ]
    # One target and one distance for every frame, so the model doesn't pump.
    framed = None
    distance = 0.0
    for a in azimuths:
        f = await page.frame(job(scene, [a, el], theme))
        if f:
            framed = framed or f
            distance = max(distance, f["distance"])
    delay_ms = 120 if swing else 80
    extra: dict[str, Any] = {}
    if video:
        first = job(scene, [az, el], theme)
        # An MP4 has no see-through: a transparent background is the theme's.
        if first.get("background") == "transparent":
            extra["background"] = "theme"
        w, h = first["size"]
        await page.video_start({"width": w, "height": h, "fps": round(1000 / delay_ms)})
        extra["video"] = True
    pngs = []
    for a in azimuths:
        r = await page.render(
            job(
                scene,
                [float(to_fixed(a, 2)), el],
                theme,
                distance=distance or None,
                target=framed["target"] if framed else None,
                **extra,
            )
        )
        note(r)
        pngs.append(r["png"])
    what = f"turntable {frames}{f' ±{_js_num(swing)}°' if swing else ''}"
    if video:
        made = await page.video_end()
        if made["codec"] != "avc":
            # Plays in every current browser, but some players (QuickTime, older TVs) want H.264.
            note(
                {
                    "notes": [
                        f"encoded as {made['codec'].upper()}: this browser has no H.264 encoder"
                    ]
                }
            )
        return [write(f"{stem}.mp4", made["mp4"])], what
    if gif:
        data = await page.gif({"frames": pngs, "delayMs": delay_ms})
        return [write(f"{stem}.gif", data)], what
    width = len(str(frames - 1))
    return [write(f"{stem}.{str(i).zfill(width)}.png", p) for i, p in enumerate(pngs)], what
