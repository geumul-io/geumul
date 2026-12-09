# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""``geumul face``, ``snap``, ``align`` and ``distribute``: turn objects toward
something, set them down on what's under them, line them up and space them
evenly. Each is one scene change, as ``geumul set`` makes, written to the
objects' ``rotate`` or ``at``.

  geumul face hall 'chair-*' --toward stage
  geumul face hall lamp --toward 0,1.2,-3m
  geumul snap hall 'chair-*'                 each onto what's under it, or the floor
  geumul snap hall vase --onto table
  geumul snap hall 'crate-*' --grid 50cm     and x and z to the nearest 50 cm
  geumul align hall 'table-*' --z back       their backs in one line
  geumul align hall lectern --x middle --to stage
  geumul distribute hall 'table-*' --along x            the same gap between each
  geumul distribute hall 'table-*' --along x --gap 1m

Objects are named, or matched by a pattern (``chair-*``). A thing's front is +z
and the floor is y = 0, as everywhere in a scene. snap measures each object's
box (align and distribute too), so it reads the scene's models where it runs:
in the project, not on a remote.
"""

from __future__ import annotations

import fnmatch
import math
import time
from pathlib import Path
from typing import Any

import typer

from geumul import remote
from geumul.cli_options import emits_json, in_project
from geumul.commands.assets import THREAD_OPTION, thread_arg
from geumul.commands.scenes import _scene_arg, write_edits
from geumul.commands.shots import _read
from geumul.exceptions import UsageError
from geumul.output import OK, out, out_json, timing, warn
from geumul.scene.edit import Edit
from geumul.scene.inspect import length, measure_object
from geumul.scene.units import LENGTH_UNITS, to_metres

PORT = typer.Option(None, "--port", hidden=True, help="The Geumul server's port.")


def _len(metres: float, units: str) -> str:
    return f"{length(metres, units)} {units}"


def _clean(x: float) -> float | int:
    x = round(x, 4) + 0.0
    return int(x) if x.is_integer() else x


def chosen(scene: dict[str, Any], patterns: list[str], command: str) -> list[str]:
    """The objects named, or matched by a pattern such as ``chair-*``, in the scene's order."""
    if not patterns:
        raise UsageError(f"{command} needs a scene, then the objects: names, or patterns such as 'chair-*'")  # fmt: skip
    names = list(scene["objects"])
    out_: list[str] = []
    for p in patterns:
        hits = [n for n in names if fnmatch.fnmatchcase(n, p)] if any(c in p for c in "*?[") else [p] if p in scene["objects"] else []  # fmt: skip
        if not hits:
            raise UsageError(f'no object {"matches" if any(c in p for c in "*?[") else "named"} "{p}"')  # fmt: skip
        out_ += [h for h in hits if h not in out_]
    return [n for n in names if n in out_]


def _point(text: str, scene: dict[str, Any], flag: str) -> tuple[list[float], str]:
    """An object's position, or a point "x,y,z" (each a length, such as 3m): metres, and how to say it."""
    if text in scene["objects"]:
        return list(scene["objects"][text]["at"]), text
    parts = [p.strip() for p in text.strip("[]()").split(",")]
    if len(parts) == 3:
        m = [to_metres(float(p) if _plain(p) else p, scene["units"]) for p in parts]
        if all(isinstance(x, (int, float)) for x in m):
            return [float(x) for x in m], f"({', '.join(parts)})"  # type: ignore[arg-type]
    raise UsageError(f'{flag} takes an object\'s name, or a point such as 0,1.2,-3m; no object named "{text}"')  # fmt: skip


def _plain(p: str) -> bool:
    try:
        float(p)
    except ValueError:
        return False
    return True


def _yaw(frm: list[float], to: list[float]) -> float | None:
    dx, dz = to[0] - frm[0], to[2] - frm[2]
    if math.hypot(dx, dz) < 1e-9:
        return None
    d = round((math.degrees(math.atan2(dx, dz)) + 180) % 360 - 180, 3)
    return 180.0 if d == -180 else d


def _local(command: str) -> None:
    if remote.ACTIVE:
        raise UsageError(f"{command} measures the scene's models where it runs: run it in the project, not on a remote")  # fmt: skip


@in_project(folder=True)
@emits_json()
def face(
    ctx: typer.Context,
    args: list[str] | None = typer.Argument(None, help="The scene, then the objects."),
    toward: str = typer.Option(
        ..., "--toward", help="What they face: an object, or a point such as 0,1.2,-3m."
    ),
    thread: str | None = THREAD_OPTION,
    port: str | None = PORT,
    project: Path | None = None,
) -> None:
    """Turn objects so their fronts face something.

    Each object's front (+z) is turned toward the object or point about y, on its own, so
    a row of chairs all look at the stage. Their x and z turns stay as they are. Patterns
    such as 'chair-*' choose many. One version of the scene. Prints the scene file's path,
    then how far each turned; --json gives each object's turn, and the changes.
    """
    started = time.perf_counter()
    args = args or []
    if not args:
        raise UsageError("face needs a scene, then the objects: names, or patterns such as 'chair-*'")  # fmt: skip
    scene_name = args[0]
    shown, raw, scene = _read(project, scene_name, "face")
    if scene is None:
        raise UsageError(f"{shown} has errors; `geumul inspect {scene_name}` lists them")
    names = chosen(scene, args[1:], "face")
    target, said_target = _point(toward, scene, "--toward")
    edits: list[Edit] = []
    turned: list[dict[str, Any]] = []
    for n in names:
        o = scene["objects"][n]
        yaw = _yaw(o["at"], target)
        if yaw is None:
            continue  # it stands where it would face: no way to turn
        was = raw["objects"][n].get("rotate")
        rx, ry, rz = was if isinstance(was, list) and len(was) == 3 else [0, 0, 0]
        if isinstance(ry, (int, float)) and abs((yaw - ry + 180) % 360 - 180) < 1e-3:
            continue
        edits.append(Edit(["objects", n, "rotate"], [rx, _clean(yaw), rz]))
        turned.append({"name": n, "from": ry, "to": _clean(yaw)})
    lines = [f"{len(turned)} of {len(names)} turned to face {said_target}"]
    lines += [f"  {t['name']}: {t['from']}° → {t['to']}°" for t in turned[:12]]
    if len(turned) > 12:
        lines.append(f"  and {len(turned) - 12} more")
    report = {"facing": said_target, "objects": turned}
    _write(ctx, project, scene_name, shown, edits, port, thread, started, "face", f"{len(turned)} turned", lines, report)  # fmt: skip


@in_project(folder=True)
@emits_json()
def snap(
    ctx: typer.Context,
    args: list[str] | None = typer.Argument(None, help="The scene, then the objects."),
    onto: str | None = typer.Option(
        None, "--onto", help="What to set them on: floor, or an object (else what's under each)."
    ),
    grid: str | None = typer.Option(
        None, "--grid", help="Also move x and z to the nearest multiple of this length."
    ),
    thread: str | None = THREAD_OPTION,
    port: str | None = PORT,
    project: Path | None = None,
) -> None:
    """Set objects down on what's under them, so none floats or sinks in.

    Each object's box is measured as it stands. Its bottom is set on the top of the highest
    other object under its middle (whose top is below its own middle), or on the floor (y = 0)
    when nothing is. --onto names what to set it on. --grid also moves x and z to the nearest
    multiple of a length. Patterns such as 'chair-*' choose many, and those don't count as under
    one another. One version of the scene. Runs in the project, not on a remote. Prints the
    scene file's path, then what each was set on; --json gives each one's move, and the changes.
    """
    started = time.perf_counter()
    _local("snap")
    args = args or []
    if not args:
        raise UsageError("snap needs a scene, then the objects: names, or patterns such as 'chair-*'")  # fmt: skip
    scene_name = args[0]
    shown, raw, scene = _read(project, scene_name, "snap")
    if scene is None:
        raise UsageError(f"{shown} has errors; `geumul inspect {scene_name}` lists them")
    names = chosen(scene, args[1:], "snap")
    if onto not in (None, "floor") and onto not in scene["objects"]:
        raise UsageError(f'--onto takes floor or an object; no object named "{onto}"')
    step = None
    if grid is not None:
        m = to_metres(grid if not _plain(grid) else float(grid), scene["units"])
        if isinstance(m, str) or m <= 0:
            raise UsageError(f"--grid takes a length more than 0, such as 50cm; {grid} isn't one")
        step = float(m)
    boxes = _boxes(project, scene_name, scene, names, "snap")
    unit = LENGTH_UNITS[scene["units"]]
    edits: list[Edit] = []
    moved: list[dict[str, Any]] = []
    for n in names:
        b = boxes.get(n)
        if not b or not math.isfinite(b["min"][1]):
            continue  # nothing to measure (a model that didn't read: inspect says why)
        middle = [(b["min"][k] + b["max"][k]) / 2 for k in range(3)]
        on, top, over = "floor", 0.0, True
        if onto is not None and onto != "floor":
            t = boxes.get(onto)
            if t and math.isfinite(t["max"][1]):
                on, top = onto, t["max"][1]
                over = t["min"][0] <= middle[0] <= t["max"][0] and t["min"][2] <= middle[2] <= t["max"][2]  # fmt: skip
        elif onto is None:
            for other, t in boxes.items():
                if other in names or not math.isfinite(t["max"][1]):
                    continue
                under = t["min"][0] <= middle[0] <= t["max"][0] and t["min"][2] <= middle[2] <= t["max"][2]  # fmt: skip
                if under and t["max"][1] < middle[1] and t["max"][1] > top:
                    on, top = other, t["max"][1]
        at = list(scene["objects"][n]["at"])
        new = [at[0], at[1] + top - b["min"][1], at[2]]
        if step:
            new[0], new[2] = (math.floor(at[k] / step + 0.5) * step for k in (0, 2))
        if all(abs(new[k] - at[k]) < 1e-7 for k in range(3)):
            continue
        written = [_clean(x / unit) for x in new]
        edits.append(Edit(["objects", n, "at"], written))
        moved.append({"name": n, "onto": on, "over": over, "from": [_clean(x / unit) for x in at], "to": written})  # fmt: skip
    lines = [f"{len(moved)} of {len(names)} set down"]
    for mv in moved[:12]:
        dy = (mv["to"][1] - mv["from"][1]) * unit
        how = (
            ""
            if abs(dy) < 1e-7
            else f"{'up' if dy > 0 else 'down'} {_len(abs(dy), scene['units'])}, "
        )
        lines.append(f"  {mv['name']}: {how}on {mv['onto']}{'' if mv['over'] else ', at its height: it is not over it'}")  # fmt: skip
    if len(moved) > 12:
        lines.append(f"  and {len(moved) - 12} more")
    report = {"objects": moved}
    _write(ctx, project, scene_name, shown, edits, port, thread, started, "snap", f"{len(moved)} set down", lines, report)  # fmt: skip


def _boxes(
    project: Path | None, scene_name: str, scene: dict[str, Any], names: list[str], command: str
) -> dict[str, dict[str, Any]]:
    """Each shown object's box, and each named one's (shown or not), in metres in the scene."""
    assert project is not None
    from geumul.scene.files import load_scene

    loaded = load_scene(project, _scene_arg(project, scene_name, command))
    return {
        n: measure_object(project, loaded.files, n, o, scene["units"]).box
        for n, o in scene["objects"].items()
        if o["visible"] or n in names
    }


def _measured(b: dict[str, Any] | None) -> bool:
    return bool(b) and all(math.isfinite(b["min"][k]) for k in range(3))  # type: ignore[index]


#: Where on each axis a box can be lined up: the word, and 0 (its min), 0.5 or 1 (its max).
SIDES = {
    0: {"left": 0.0, "middle": 0.5, "right": 1.0},
    1: {"bottom": 0.0, "middle": 0.5, "top": 1.0},
    2: {"back": 0.0, "middle": 0.5, "front": 1.0},
}
AXES = {"x": 0, "y": 1, "z": 2}


def _said_side(k: int, f: float) -> str:
    if f == 0.5:
        return f"middles in {'xyz'[k]}"
    word = next(w for w, v in SIDES[k].items() if v == f)
    return f"{word} sides" if word in ("left", "right") else f"{word}s"


def _side(b: dict[str, Any], k: int, f: float) -> float:
    return b["min"][k] + f * (b["max"][k] - b["min"][k])


def _move(
    scene: dict[str, Any], n: str, by: list[float], unit: float
) -> tuple[list[float | int], list[float | int]] | None:
    at = list(scene["objects"][n]["at"])
    if all(abs(d) < 1e-7 for d in by):
        return None
    return [_clean(x / unit) for x in at], [_clean((at[k] + by[k]) / unit) for k in range(3)]


def _moves(moved: list[dict[str, Any]], unit: float, units: str) -> list[str]:
    lines = []
    for mv in moved[:12]:
        parts = []
        for k, (minus, plus) in enumerate((("left", "right"), ("down", "up"), ("back", "forward"))):
            d = (mv["to"][k] - mv["from"][k]) * unit
            if abs(d) >= 1e-7:
                parts.append(f"{plus if d > 0 else minus} {_len(abs(d), units)}")
        lines.append(f"  {mv['name']}: {', '.join(parts)}")
    if len(moved) > 12:
        lines.append(f"  and {len(moved) - 12} more")
    return lines


@in_project(folder=True)
@emits_json()
def align(
    ctx: typer.Context,
    args: list[str] | None = typer.Argument(None, help="The scene, then the objects."),
    x: str | None = typer.Option(None, "--x", help="left, middle or right."),
    z: str | None = typer.Option(None, "--z", help="back, middle or front."),
    y: str | None = typer.Option(None, "--y", help="bottom, middle or top."),
    to: str | None = typer.Option(
        None, "--to", help="Line them up on this object (else on all of them together)."
    ),
    thread: str | None = THREAD_OPTION,
    port: str | None = PORT,
    project: Path | None = None,
) -> None:
    """Line objects up by their edges or middles.

    --x left lines up their left sides (-x) on the leftmost of them; middle lines up
    their middles on the middle of them all; --z front is +z, as a thing's front is.
    --to lines them up on another object instead. Give one or more of --x, --z and --y.
    Each object's box is measured as it stands. Patterns such as 'table-*' choose many.
    One version of the scene. Runs in the project, not on a remote. Prints the scene
    file's path, then how far each moved; --json gives each one's move, and the changes.
    """
    started = time.perf_counter()
    _local("align")
    args = args or []
    if not args:
        raise UsageError("align needs a scene, then the objects: names, or patterns such as 'table-*'")  # fmt: skip
    want: dict[int, float] = {}
    for k, given in ((0, x), (1, y), (2, z)):
        if given is None:
            continue
        if given not in SIDES[k]:
            flag = "xyz"[k]
            raise UsageError(f"--{flag} takes {', '.join(SIDES[k])}; not {given}")
        want[k] = SIDES[k][given]
    if not want:
        raise UsageError("align needs one or more of --x left|middle|right, --z back|middle|front and --y bottom|middle|top")  # fmt: skip
    scene_name = args[0]
    shown, raw, scene = _read(project, scene_name, "align")
    if scene is None:
        raise UsageError(f"{shown} has errors; `geumul inspect {scene_name}` lists them")
    names = chosen(scene, args[1:], "align")
    if to is not None and to not in scene["objects"]:
        raise UsageError(f'--to takes an object; no object named "{to}"')
    boxes = _boxes(project, scene_name, scene, [*names, *([to] if to else [])], "align")
    if to is not None and not _measured(boxes.get(to)):
        raise UsageError(f"{to} has no size to line up on (`geumul inspect {scene_name}` says why)")
    them = [n for n in names if n != to and _measured(boxes.get(n))]
    if not them:
        raise UsageError("none of them has a size to line up (`geumul inspect` says why)")
    if to is not None:
        line = {k: _side(boxes[to], k, f) for k, f in want.items()}
    else:
        lo = {k: min(boxes[n]["min"][k] for n in them) for k in want}
        hi = {k: max(boxes[n]["max"][k] for n in them) for k in want}
        line = {k: lo[k] + f * (hi[k] - lo[k]) for k, f in want.items()}
    unit = LENGTH_UNITS[scene["units"]]
    edits: list[Edit] = []
    moved: list[dict[str, Any]] = []
    for n in them:
        by = [line[k] - _side(boxes[n], k, want[k]) if k in want else 0.0 for k in range(3)]
        m = _move(scene, n, by, unit)
        if m is None:
            continue
        edits.append(Edit(["objects", n, "at"], m[1]))
        moved.append({"name": n, "from": m[0], "to": m[1]})
    said = " and ".join(_said_side(k, f) for k, f in want.items())
    on = f" on {to}" if to else ""
    lines = [f"{len(moved)} of {len(them)} moved to line up their {said}{on}", *_moves(moved, unit, scene["units"])]  # fmt: skip
    report = {"to": to, "objects": moved}
    _write(ctx, project, scene_name, shown, edits, port, thread, started, "align", f"{len(moved)} lined up", lines, report)  # fmt: skip


@in_project(folder=True)
@emits_json()
def distribute(
    ctx: typer.Context,
    args: list[str] | None = typer.Argument(None, help="The scene, then the objects."),
    along: str = typer.Option(..., "--along", help="x or z (or y, to stack)."),
    gap: str | None = typer.Option(
        None,
        "--gap",
        help="The space between each, such as 1m (else even, the first and last staying put).",
    ),
    thread: str | None = THREAD_OPTION,
    port: str | None = PORT,
    project: Path | None = None,
) -> None:
    """Space objects evenly along x or z.

    They are taken in the order they stand along it. With no --gap, the first and last
    stay where they are and the ones between move so the space between each two is the
    same. --gap sets that space: the first stays, and each after it follows at that gap.
    Spaces are between their boxes, so things of different sizes still look even. Each
    object's box is measured as it stands. Patterns such as 'table-*' choose many. One
    version of the scene. Runs in the project, not on a remote. Prints the scene file's
    path, then how far each moved; --json gives each one's move, and the changes.
    """
    started = time.perf_counter()
    _local("distribute")
    args = args or []
    if not args:
        raise UsageError("distribute needs a scene, then the objects: names, or patterns such as 'table-*'")  # fmt: skip
    if along not in AXES:
        raise UsageError(f"--along takes x, z or y; not {along}")
    k = AXES[along]
    scene_name = args[0]
    shown, raw, scene = _read(project, scene_name, "distribute")
    if scene is None:
        raise UsageError(f"{shown} has errors; `geumul inspect {scene_name}` lists them")
    names = chosen(scene, args[1:], "distribute")
    step: float | None = None
    if gap is not None:
        m = to_metres(gap if not _plain(gap) else float(gap), scene["units"])
        if isinstance(m, str) or m < 0:
            raise UsageError(f"--gap takes a length of 0 or more, such as 1m; {gap} isn't one")
        step = float(m)
    boxes = _boxes(project, scene_name, scene, names, "distribute")
    them = sorted((n for n in names if _measured(boxes.get(n))), key=lambda n: (boxes[n]["min"][k] + boxes[n]["max"][k]) / 2)  # fmt: skip
    if len(them) < (2 if step is not None else 3):
        need = "two" if step is not None else "three (the first and last stay put)"
        raise UsageError(f"distribute needs {need} or more objects with a size; it has {len(them)}")  # fmt: skip
    sizes = [boxes[n]["max"][k] - boxes[n]["min"][k] for n in them]
    start = boxes[them[0]]["min"][k]
    if step is None:
        step = (boxes[them[-1]]["max"][k] - start - sum(sizes)) / (len(them) - 1)
    unit = LENGTH_UNITS[scene["units"]]
    edits: list[Edit] = []
    moved: list[dict[str, Any]] = []
    edge = start
    for n, size in zip(them, sizes, strict=True):
        by = [0.0, 0.0, 0.0]
        by[k] = edge - boxes[n]["min"][k]
        edge += size + step
        mv = _move(scene, n, by, unit)
        if mv is None:
            continue
        edits.append(Edit(["objects", n, "at"], mv[1]))
        moved.append({"name": n, "from": mv[0], "to": mv[1]})
    head = f"{len(moved)} of {len(them)} moved: {_len(step, scene['units'])} between each, along {along}"  # fmt: skip
    if step < 0:
        head += "; they overlap: the first and last are closer than their sizes"
        warn(f"they overlap: {them[0]} and {them[-1]} are closer than their sizes")
    lines = [head, *_moves(moved, unit, scene["units"])]
    report = {"along": along, "gap": _clean(step / unit), "objects": moved}
    _write(ctx, project, scene_name, shown, edits, port, thread, started, "distribute", f"{len(moved)} spaced", lines, report)  # fmt: skip


def _write(
    ctx: typer.Context,
    project: Path | None,
    scene_name: str,
    shown: str,
    edits: list[Edit],
    port: str | None,
    thread: str | None,
    started: float,
    command: str,
    said: str,
    lines: list[str],
    report: dict[str, Any],
) -> None:
    if not edits:
        if ctx.obj.get("json"):
            out_json({"path": shown, **report, "changes": [], "warnings": []})
        else:
            out(shown)
            for line in lines:
                out(line)
        timing(command, started, "no change", scene_name)
        raise typer.Exit(OK)
    write_edits(ctx, project, scene_name, edits, port, thread_arg(thread), started, command, said, report=(lines, report))  # fmt: skip
