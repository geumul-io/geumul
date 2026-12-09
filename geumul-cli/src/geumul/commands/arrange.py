# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""``geumul face`` and ``geumul snap``: turn objects toward something, and set
them down on what's under them. Each is one scene change, as ``geumul set``
makes, written to the objects' ``rotate`` or ``at``.

  geumul face hall 'chair-*' --toward stage
  geumul face hall lamp --toward 0,1.2,-3m
  geumul snap hall 'chair-*'                 each onto what's under it, or the floor
  geumul snap hall vase --onto table
  geumul snap hall 'crate-*' --grid 50cm     and x and z to the nearest 50 cm

Objects are named, or matched by a pattern (``chair-*``). A thing's front is +z
and the floor is y = 0, as everywhere in a scene. snap measures each object's
box, so it reads the scene's models where it runs: in the project, not on a
remote.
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
from geumul.output import OK, out, out_json, timing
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
    assert project is not None
    from geumul.scene.files import load_scene

    loaded = load_scene(project, _scene_arg(project, scene_name, "snap"))
    boxes = {
        n: measure_object(project, loaded.files, n, o, scene["units"]).box
        for n, o in scene["objects"].items()
        if o["visible"] or n in names
    }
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
