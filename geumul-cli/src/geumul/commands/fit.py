# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""``geumul fit <scene> <object>… --height 90cm``: give things in a scene a size.

It sets each object's ``scale`` so its own size (its box turned with it, as
scene/measure.py measures it) is the one asked for, keeping its proportions unless
``--stretch`` is given. The change is one version of the scene, as ``set`` makes.
"""

from __future__ import annotations

import fnmatch
import math
import os
import re
import time
from collections.abc import Callable
from pathlib import Path
from typing import Any

import typer

from geumul import remote
from geumul.cli_options import emits_json, in_project
from geumul.commands.assets import THREAD_OPTION, _store, _write, thread_arg
from geumul.commands.scenes import ScenesProblems, _scene_arg, write_edits
from geumul.commands.toolkit import _refuse_unrecorded, _tracked
from geumul.exceptions import UsageError
from geumul.output import OK, out_json, timing, warn
from geumul.output import note as note_
from geumul.scene.edit import Edit
from geumul.scene.files import load_scene, problem_line
from geumul.scene.fit import SIDES, like_factor, new_scale, parse_size, side_length, tidy, unlike
from geumul.scene.gltf import GltfError, read_gltf
from geumul.scene.gltf_scale import scale_model
from geumul.scene.inspect import length, size_of
from geumul.scene.measure import own_box, own_size
from geumul.scene.sizes import _guess, category_of, judge, usual
from geumul.scene.surfaces import top_surface
from geumul.scene.units import LENGTH_UNITS, is_number
from geumul.scene.versions import said_of

#: A thing's new scale from its size in meters and its scale, or why it can't have one.
Scaler = Callable[[list[float], list[float], "Top"], "list[float] | str"]
#: Its working surface's height (meters, at its scale), or why it has none; asked only by
#: --seat and --tabletop, since it reads every triangle.
Top = Callable[[], "float | str"]

#: --seat and --tabletop: one measure, named for what's fitted (scene/surfaces.py).
NAMED = ("seat", "tabletop")
#: What each is for, in the size table's words: a thing known to be something else is
#: refused (a plant's soil isn't a seat). A thing of no known kind is fitted.
FOR = {
    "seat": ("things you sit on", {"chair", "armchair", "office chair", "stool", "bench", "sofa"}),
    "tabletop": (
        "tables, desks and counters",
        {"table", "coffee table", "desk", "standing desk", "counter"},
    ),
}


def _not_for(what: str, kind: str | None, how: str) -> str | None:
    """Why --seat or --tabletop isn't for a thing of this kind, or None."""
    words, kinds = FOR[what]
    if kind is None or kind in kinds or usual(kind) is None:
        return None
    return f"--{what} is for {words}, and this is a {kind} (by its {how})"


def _object_top(project: Path, files: list[dict[str, Any]], obj: dict[str, Any]) -> float | str:
    """A scene object's working surface height above its bottom, at its scale (meters)."""
    sy = abs(obj["scale"][1])
    build = obj.get("build")
    if build:
        kind = build["primitive"]
        if kind == "box":
            return build["size"][1] * sy
        if kind == "cylinder":
            return build["height"] * sy
        return f"a {kind} has no flat top to stand at a height"
    rot = obj.get("rotate") or [0, 0, 0]
    if abs(rot[0]) % 360 > 1e-6 or abs(rot[2]) % 360 > 1e-6:
        return "it's turned about x or z, so what was its top doesn't face up"
    source = obj.get("source") or ""
    if not source.lower().endswith(SCALED_IN_FILE):
        return f"only .glb and .gltf models are measured for this; {source or 'it'} isn't one"
    file = next((f["file"] for f in files if f["ref"] == source), None)
    if file is None:
        return f"{source} didn't read"
    try:
        top = top_surface(Path(file))
    except (GltfError, OSError, ValueError, KeyError, IndexError) as e:
        return f"{source}: {e}"
    return top if isinstance(top, str) else top[0] * sy


def _times(scale: list[float], factor: list[float] | str) -> list[float] | str:
    if isinstance(factor, str):
        return factor
    return [s * f for s, f in zip(scale, factor, strict=True)]


#: What `fit` scales in its own file; other model formats are converted first.
MODEL_FILE = re.compile(r"\.(glb|gltf|stl|obj|fbx|ply|dae|usd|usda|usdc|usdz|abc)$", re.I)
SCALED_IN_FILE = (".glb", ".gltf")


def _fit_model(
    ctx: typer.Context,
    project: Path,
    given: str,
    scale_of: Scaler,
    measured: str,
    like: str | None,
    dry_run: bool,
    force: bool,
    note: str | None,
    made_in: dict[str, str] | None,
    port: str | None,
    started: float,
    judged_as: str | None = None,
) -> None:
    """A model's own file, scaled so the model has the size wanted; ``like``, the kind of
    thing it was fitted like; ``judged_as``, that kind when its proportions were kept, so a
    size no one scale reaches is said."""
    file = Path(given) if Path(given).is_absolute() else Path.cwd() / given
    rel = os.path.relpath(file, project).replace(os.sep, "/")
    if not given.lower().endswith(SCALED_IN_FILE):
        raise UsageError(
            f"fit scales .glb and .gltf files; run `geumul toolkit convert {given}` first"
        )
    if not file.is_file():
        raise UsageError(f"no file {given}")
    if rel.startswith("../"):
        raise UsageError(f"{given} is outside the project, {project}")
    try:
        info = read_gltf(file)
        before = size_of(info)
    except (GltfError, OSError, ValueError) as e:
        raise UsageError(f"{given}: can't measure it: {e}") from None

    surface: list[float] = []

    def top() -> float | str:
        try:
            got = top_surface(file)
        except (GltfError, OSError, ValueError, KeyError, IndexError) as e:
            return str(e)
        if isinstance(got, str):
            return got
        surface.append(got[0])
        return got[0]

    factor = scale_of(before, [1.0, 1.0, 1.0], top)
    if isinstance(factor, str):
        raise UsageError(f"{given}: {factor}")
    after = [b * f for b, f in zip(before, factor, strict=True)]
    same = all(abs(f - 1) < 1e-6 for f in factor)  # what's left of fitting it before
    if judged_as is not None and (off := unlike(after, judged_as)):
        warn(f"{rel}: no one scale makes it a usual {judged_as}: {off}. --stretch fits each side on its own")  # fmt: skip
    shown = tidy(factor, None)
    line = f"{rel}: {_dims(before, 'm')} → {_dims(after, 'm')} m" + (
        " (already)" if same else f" (scale {shown})"
    )
    fitted = _entry(
        {"path": rel}, measured, "m", before, after, shown, same,
        (surface[0], surface[0] * factor[1]) if surface else None,
    )  # fmt: skip
    far = _far(like, before, after)
    if far and not same:
        note_(f"{rel}: {far}")
    if dry_run or same:
        out_json({"path": str(file), "fitted": [fitted], "dryRun": dry_run})
        timing("fit", started, ("would change " if dry_run else "nothing to change: ") + line)
        raise typer.Exit(OK)
    store = _store(project)
    asset = _tracked(store, Path(rel))
    if asset is not None:
        _refuse_unrecorded(store, asset, force)
    kind = _guess(file.stem)
    u = usual(kind) if kind else None
    hold = info["max"][1] if u is not None and u.hangs else info["min"][1]
    try:
        scale_model(file, factor, hold)
    except (GltfError, OSError, ValueError) as e:
        raise UsageError(f"{given}: {e}") from None
    version = None
    if asset is not None:
        body: dict[str, Any] = {"files": [str(file)], "note": note or f"fit: {line}", "tags": []}
        if made_in:
            body["thread"] = made_in
        version = _write("add", body, project, port=port)["assets"][0]
    out_json({"path": str(file), "fitted": [fitted], "asset": version})
    timing("fit", started, line)
    if version is not None:
        note_(f"{rel} is v{version['v']} now")
    raise typer.Exit(OK)


def _stays(
    project: Path, loaded: Any, n: str, scale: list[float], units: str
) -> list[float] | None:
    """Where the object goes so its bottom stays at the height it was (its top, for a thing
    that hangs, such as a pendant lamp): a thing scales about its origin, and a box's origin
    is its middle, so a chair on the floor would sink into it or float above it. In the
    scene's units, as written; None when it needn't move."""
    obj = loaded.scene["objects"][n]
    was = own_box(project, loaded.files, obj, units, obj["rotate"], obj["scale"])
    now = own_box(project, loaded.files, obj, units, obj["rotate"], scale)
    if was is None or now is None:
        return None
    category, _how = category_of(n, obj)
    u = usual(category) if category else None
    end = "max" if u is not None and u.hangs else "min"
    shift = was[end][1] - now[end][1]
    if abs(shift) < 1e-9:
        return None
    per = LENGTH_UNITS[units]
    raw = (((loaded.raw or {}).get("objects") or {}).get(n) or {}).get("at")
    if not (isinstance(raw, list) and len(raw) == 3 and all(is_number(v) for v in raw)):
        raw = [v / per for v in obj["at"]]
    return [_short(v) for v in (raw[0], raw[1] + shift / per, raw[2])]


def _short(v: float) -> float:
    v = float(f"{v:.6g}")
    return int(v) if v.is_integer() else v


def _dims(size: list[float], unit: str) -> str:
    return " × ".join(length(m, unit) for m in size)


def _in(units: str, meters: float) -> float:
    return _short(meters / LENGTH_UNITS[units])


def _entry(
    head: dict[str, Any],
    measured: str,
    units: str,
    before: list[float],
    after: list[float],
    value: Any,
    same: bool,
    surface: tuple[float, float] | None,
) -> dict[str, Any]:
    """What `fitted` says of one thing: what was measured, and its box (and surface) before
    and after, in the scene's units (meters for a model file)."""
    entry = {
        **head, "measured": measured, "units": units,
        "before": [_in(units, v) for v in before], "after": [_in(units, v) for v in after],
        "scale": value, "changed": not same,
    }  # fmt: skip
    if surface is not None:
        entry[measured] = {"before": _in(units, surface[0]), "after": _in(units, surface[1])}
    return entry


#: --like scaling by more than this either way, not a units slip: a note that it may be
#: another kind of thing (a wardrobe fitted like a cabinet).
LIKE_FAR = 2.0


def _far(like: str | None, before: list[float], after: list[float]) -> str | None:
    """A note when --like changed a thing a lot, and not because it was made in other units."""
    u = (usual(like) or usual(_guess(like) or "")) if like is not None else None
    if u is None:
        return None
    v = judge(u.category, before)
    if v is not None and v.units:
        return None
    f = max(
        (a / b for a, b in zip(after, before, strict=True) if a > 0 and b > 0),
        key=lambda r: abs(math.log(r)),
        default=1.0,
    )
    if 1 / LIKE_FAR <= f <= LIKE_FAR:
        return None
    return (
        f"scaled by {f:.3g} to a usual {u.category}; if it really is"
        " this size, it may be another kind of thing"
    )


@in_project(folder=True)
@emits_json()
def fit(
    ctx: typer.Context,
    args: list[str] | None = typer.Argument(
        None, help="The scene, then its objects: ids, or patterns such as 'chair-*'."
    ),
    height: str | None = typer.Option(None, "--height", help="Its height, such as 90cm."),
    width: str | None = typer.Option(None, "--width", help="Its width (along X)."),
    depth: str | None = typer.Option(None, "--depth", help="Its depth (along Z, front to back)."),
    size: str | None = typer.Option(
        None, "--size", help="Width x height x depth, such as 50x90x50cm: it fits inside."
    ),
    like: str | None = typer.Option(
        None,
        "--like",
        help="The usual size of a kind of thing, such as chair or table: `geumul test`'s sizes.",
    ),
    seat: str | None = typer.Option(
        None, "--seat", help="Its seat's height, such as 45cm: the top of a chair's, a sofa's."
    ),
    tabletop: str | None = typer.Option(
        None, "--tabletop", help="Its top's height, such as 75cm: a table's, a desk's, a counter's."
    ),
    stretch: bool = typer.Option(
        False, "--stretch", help="Set each given side on its own, changing its proportions."
    ),
    dry_run: bool = typer.Option(False, "--dry-run", help="Say what would change; change nothing."),
    force: bool = typer.Option(
        False,
        "--force",
        help="A model file: write over it even if it changed since its newest version.",
    ),
    note: str | None = typer.Option(None, "--note", help="A note for the version this makes."),
    thread: str | None = THREAD_OPTION,
    port: str | None = typer.Option(None, "--port", hidden=True, help="The Geumul server's port."),
    project: Path | None = None,
) -> None:
    """Give objects in a scene, or a model file, a size, keeping their proportions.

    In a scene: measures each object's own size (turning it doesn't change it) and sets
    its scale; a bare number is in the scene's units; one version, as `set` makes. A
    .glb or .gltf: scales the model in its file, so every scene using it changes; a
    bare number is in meters; a new version when the file is an asset.
    """
    started = time.perf_counter()
    made_in = thread_arg(thread)
    args = args or []
    if remote.ACTIVE:
        raise UsageError(
            "fit measures the scene's model files, so it runs where they are: on that machine"
        )
    is_model = bool(args) and MODEL_FILE.search(args[0]) is not None
    if not is_model and len(args) < 2:
        raise UsageError(
            "fit needs a scene and its objects (`geumul fit hall chair-B07 --height 90cm`),"
            " or a model file (`geumul fit models/chair.glb --height 90cm`)"
        )
    if size is not None and any(v is not None for v in (height, width, depth)):
        raise UsageError("give --size, or --height, --width and --depth, not both")
    sized = size is not None or any(v is not None for v in (height, width, depth))
    named = [(k, v) for k, v in zip(NAMED, (seat, tabletop), strict=True) if v is not None]
    sides = [k for k, v in zip(SIDES, (width, height, depth), strict=True) if v is not None]
    measured = named[0][0] if named else sides[0] if len(sides) == 1 else "box"
    if sum((sized, like is not None, bool(named))) > 1 or len(named) > 1:
        raise UsageError("give one of: a size, --like, --seat or --tabletop")
    if like is None and not sized and not named:
        raise UsageError(
            "fit needs a size: --height, --width, --depth or --size, such as --height 90cm,"
            " --like chair, or --seat 45cm"
        )
    assert project is not None

    def scaler(units: str) -> Scaler:
        """How to scale a thing measured in meters, by the sizes asked for or --like."""
        if like is not None:
            return lambda before, scale, _top: _times(scale, like_factor(before, like, stretch))
        if named:
            what, given = named[0]
            target = side_length(given, units)
            if isinstance(target, str):
                raise UsageError(f"--{what} {target}")
            if target <= 0:
                raise UsageError(f"--{what} must be more than 0")

            def to_surface(before: list[float], scale: list[float], top: Top) -> list[float] | str:
                h = top()
                if isinstance(h, str):
                    return f"can't find its {what}: {h}"
                f = target / h
                return [scale[0], scale[1] * f, scale[2]] if stretch else [v * f for v in scale]

            return to_surface
        want = wanted(units)
        return lambda before, scale, _top: new_scale(before, scale, want, stretch)

    def wanted(units: str) -> dict[int, float]:
        want: dict[int, float] = {}
        if size is not None:
            parsed = parse_size(size, units)
            if isinstance(parsed, str):
                raise UsageError(f"--size {parsed}")
            want = dict(enumerate(parsed))
        for axis, given in enumerate((width, height, depth)):
            if given is not None:
                v = side_length(given, units)
                if isinstance(v, str):
                    raise UsageError(f"--{SIDES[axis]} {v}")
                want[axis] = v
        return want

    if is_model:
        if len(args) > 1:
            raise UsageError(f"a model file is fitted as a whole; {args[1]} isn't needed")
        if named:
            why = _not_for(named[0][0], _guess(Path(args[0]).stem), "file name")
            if why:
                raise UsageError(f"{args[0]}: {why}")
        _fit_model(
            ctx,
            project,
            args[0],
            scaler("m"),
            measured,
            like,
            dry_run,
            force,
            note,
            made_in,
            port,
            started,
            None if stretch else like,
        )
    name, patterns = args[0], args[1:]
    ref = _scene_arg(project, name, "fit")
    loaded = load_scene(project, ref)
    if not loaded.scene:
        raise ScenesProblems(
            [problem_line(ref, p) for p in loaded.problems if p["level"] == "error"]
        )
    scene = loaded.scene
    units = scene["units"]

    scale_of = scaler(units)

    names: list[str] = []
    for pattern in patterns:
        hit = [n for n in scene["objects"] if fnmatch.fnmatchcase(n, pattern)]
        if not hit:
            raise UsageError(
                f'no object in {ref.rel} is "{pattern}"; it has {len(scene["objects"])} objects'
                " (`geumul inspect` lists them)"
            )
        names += [n for n in hit if n not in names]

    fitted: list[dict[str, Any]] = []
    lines: list[str] = []
    edits: list[Edit] = []
    for n in names:
        obj = scene["objects"][n]
        before = own_size(project, loaded.files, obj, units)
        if before is None:
            what = obj.get("source") or "it"
            raise UsageError(f"objects.{n}: can't measure it: {what} didn't read")
        if named:
            kind, how = category_of(n, obj)
            why = _not_for(named[0][0], kind, how)
            if why:
                raise UsageError(f"objects.{n}: {why}")
        top = _object_top(project, loaded.files, obj) if named else 0.0
        scale = scale_of(before, obj["scale"], lambda top=top: top)
        if isinstance(scale, str):
            raise UsageError(f"objects.{n}: {scale}")
        written = ((loaded.raw or {}).get("objects") or {}).get(n, {}).get("scale")
        value = tidy(scale, written)
        as_list = value if isinstance(value, list) else [value] * 3
        after = [
            b / abs(s) * abs(v) if s else 0
            for b, s, v in zip(before, obj["scale"], as_list, strict=True)
        ]
        same = all(abs(a - b) < 1e-9 for a, b in zip(as_list, obj["scale"], strict=True))
        surface = ""
        heights = None
        if named and isinstance(top, float):
            now = top * abs(as_list[1]) / abs(obj["scale"][1])
            surface = f", its {named[0][0]} {_dims([top], units)} → {_dims([now], units)} {units}"
            heights = (top, now)
        entry = _entry({"name": n}, measured, units, before, after, value, same, heights)
        far = _far(like, before, after)
        if far and not same:
            note_(f"objects.{n}: {far}")
        lines.append(
            f"{n}: {_dims(before, units)} → {_dims(after, units)} {units}"
            + (" (already)" if same else f" (scale {value}{surface})")
        )
        if like is not None and not stretch and (off := unlike(after, like)):
            warn(f"{n}: no one scale makes it a usual {like}: {off}. --stretch fits each side on its own")  # fmt: skip
        if not same:
            edits.append(Edit(["objects", n, "scale"], value))
            at = _stays(project, loaded, n, as_list, units)
            if at is not None:
                edits.append(Edit(["objects", n, "at"], at))
                entry["at"] = at
        fitted.append(entry)

    changed = sum(1 for f in fitted if f["changed"])
    said = lines[0] if len(lines) == 1 else f"{changed} of {len(lines)} objects"
    if dry_run or not edits:
        out_json({"path": str(ref.file), "units": units, "fitted": fitted, "dryRun": dry_run})
        timing(
            "fit", started, ("would change " if dry_run else "nothing to change: ") + said, ref.rel
        )
        raise typer.Exit(OK)
    write_edits(
        ctx, project, name, edits, port, made_in, started, "fit",
        said=said, version=said_of({"note": note}),
        report={"units": units, "fitted": fitted},
    )  # fmt: skip
