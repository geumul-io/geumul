# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""``geumul layout``: places a scene's layouts. A layout (``layouts`` in the scene;
scene/layout.py) says where copies of one thing go: in rows, an arc or a grid,
along a path, or scattered over an area.
Placing one writes its objects as ordinary scene changes, as ``geumul set`` does,
so the scene's versions and Undo cover it.

  geumul layout hall                   its layouts, and how each stands
  geumul layout hall seating           places seating's objects
  geumul layout hall seating --dry-run what it would change, written nowhere
"""

from __future__ import annotations

import os
import time
from pathlib import Path
from typing import Any

import typer

from geumul import remote
from geumul.cli_options import emits_json, in_project
from geumul.commands.assets import THREAD_OPTION, thread_arg
from geumul.commands.scenes import write_edits
from geumul.commands.shots import _read
from geumul.exceptions import CheckFailed, GeumulError, UsageError
from geumul.output import OK, note, out, out_json, timing, warn
from geumul.scene.edit import Edit
from geumul.scene.inspect import length
from geumul.scene.layout import LayoutError, Plan, leave_out, plan, where

USAGE = """geumul layout <scene>                   its layouts, and how each stands
geumul layout <scene> <name>            places that layout's objects
geumul layout <scene> <name> --dry-run  what it would change, written nowhere"""


def _n(n: int, word: str) -> str:
    return f"{n} {word}{'' if n == 1 else 's'}"


def _some(names: list[str], most: int = 6) -> str:
    shown = ", ".join(names[:most])
    return f"{shown} and {len(names) - most} more" if len(names) > most else shown


def _len(metres: float, units: str) -> str:
    return f"{length(metres, units)} {units}"


def _rule(layout: dict[str, Any], units: str) -> list[str]:
    """The layout's rule in words: its rows, spacing and aisles, and what it faces."""
    f = layout.get("facing")
    facing = f"each faces {f}" if isinstance(f, str) else "each faces the point given" if f else ""
    if layout["kind"] == "along-path":
        n = len(layout["path"])
        return [f"along a path of {n} points, one every {_len(layout['pitch'], units)}, of {layout['of']}", *([facing] if facing else [])]  # fmt: skip
    if layout["kind"] == "scatter":
        w, d = layout["area"]
        return [
            f"{layout['copies']} scattered over {_len(w, units)} × {_len(d, units)}, of {layout['of']}",
            f"at least {_len(layout['spacing'], units)} apart, seed {layout['seed']}",
            *([facing] if facing else []),
        ]
    grid = layout["kind"] == "grid"
    one = "column" if grid else "seat"
    rows, across = layout["rows"], layout["columns" if grid else "seats"]
    curved = "curved " if layout["kind"] == "arc" else ""
    first = f"{curved}rows A–{_letter(rows)}, {_n(across, one)} each, of {layout['of']}"
    spacing = f"rows {_len(layout['rowPitch'], units)} apart, {one}s {_len(layout['columnPitch' if grid else 'seatPitch'], units)} apart"  # fmt: skip
    aisles = layout.get("aisles") or []
    if aisles:
        after = ", ".join(str(a) for a in aisles)
        spacing += f", {'an aisle' if len(aisles) == 1 else 'aisles'} {_len(layout['aisleWidth'], units)} wide after {one} {after}"  # fmt: skip
    if layout["kind"] == "arc" and layout.get("radius"):
        spacing += f", row A {_len(layout['radius'], units)} from the middle of the curve"
    return [first, spacing, *([facing] if facing else [])]


def _letter(rows: int) -> str:
    from geumul.scene.layout import row_letter

    return row_letter(rows - 1)


def _blocked(hits: list[dict[str, Any]], units: str) -> str:
    def one(h: dict[str, Any]) -> str:
        if h.get("depth", 0) > 0 or "gap" not in h:
            return h["id"]
        away = _len(h["gap"], units)
        return f"{h['id']}, touching" if float(away.split()[0]) == 0 else f"{h['id']}, {away} away"

    return ", ".join(one(h) for h in hits)


def _said(p: Plan, units: str) -> list[str]:
    out_: list[str] = []
    if full := p.total - len(p.spots) - len(p.skipped):
        out_.append(f"no room for {full} more at that spacing")
    if p.skipped:
        out_.append(
            f"skipped {len(p.skipped)} that would hit something: "
            + _some([f"{k} ({_blocked(v, units)})" for k, v in p.skipped.items()], 4)
        )
    if p.added:
        out_.append(f"added {len(p.added)}")
    if p.changed:
        out_.append(f"put back {len(p.changed)} moved or changed since it last ran: {_some(p.changed)}")  # fmt: skip
    if p.removed:
        out_.append(f"removed {len(p.removed)} it no longer places: {_some(p.removed)}")
    if not out_:
        out_.append("every one already where it says")
    return out_


def _fit(project: Path, scene_name: str, which: str, port: str | None) -> dict[str, Any]:
    """Which copies fit, tried by the geumul server in its render page (POST /api/layout)."""
    from geumul.server.client import call, choose_server, port_from

    server = choose_server(port_from(port))
    ask = {"root": str(project), "target": scene_name, "cwd": os.getcwd(), "layout": which}
    try:
        status, body = call(server.port, "/api/layout", ask)
    except OSError as e:
        if server.note:
            note(server.note)
        raise GeumulError(f"the geumul server on port {server.port} stopped answering: {e}") from None  # fmt: skip
    if status != 200:
        if server.note:
            note(server.note)
        if status == 404:
            raise GeumulError(f"the geumul server on port {server.port} is older than layout's collisions; stop it and run this again")  # fmt: skip
        lines = body.get("errors") or [body.get("error") or f"the server answered {status}"]
        raise (GeumulError if status >= 500 else UsageError)("\n".join(lines))
    return body


def _report(name: str, layout: dict[str, Any], p: Plan, units: str) -> dict[str, Any]:
    return {
        "layout": name,
        "kind": layout["kind"],
        "placed": len(p.spots),
        "of": p.total,
        "added": p.added,
        "changed": p.changed,
        "removed": p.removed,
        "objects": [
            {
                "name": s.name,
                **where(layout, s),
                **{k: p.objects[s.name].get(k) for k in ("at", "rotate") if k in p.objects[s.name]},
            }  # fmt: skip
            for s in p.spots
        ],
        "skipped": [{"name": k, "by": v} for k, v in p.skipped.items()],
    }


@in_project(folder=True)
@emits_json()
def layout(
    ctx: typer.Context,
    args: list[str] | None = typer.Argument(None, help="The scene, then a layout's name."),
    dry_run: bool = typer.Option(
        False, "--dry-run", help="Say what placing it would change, and write nothing."
    ),
    thread: str | None = THREAD_OPTION,
    port: str | None = typer.Option(None, "--port", hidden=True, help="The Geumul server's port."),
    project: Path | None = None,
) -> None:
    """Place copies of one thing as the scene's layouts say: rows, an arc, a grid,
    along a path, or scattered.

    A layout is an entry under the scene's layouts (schema/scene.schema.json):
    what to place (of), where (at), what each faces (facing), how many rows and
    seats, how far apart, and its aisles; along-path, its path and pitch; scatter,
    its area, copies, spacing and seed. Placing it writes each copy as an object,
    named as its names say, in its group, with meta.layout and its row and seat
    (or n). A copy that would hit something is skipped. Placed again, it writes
    only what differs and removes the ones it no longer places. One placing is
    one version of the scene.

    With a scene alone, lists its layouts. Prints the scene file's path, then
    what it placed. --json gives the placed objects, what was added, changed
    and removed, and the changes. Exits 1 when fewer fit than the layout's count.
    """
    started = time.perf_counter()
    args = args or []
    if not args or len(args) > 2:
        raise UsageError(f"layout takes a scene, then a layout's name\n{USAGE}")
    scene_name, which = args[0], (args[1] if len(args) > 1 else None)
    shown, raw, scene = _read(project, scene_name, "layout")
    if scene is None:
        raise UsageError(f"{shown} has errors; `geumul inspect {scene_name}` lists them")
    layouts: dict[str, Any] = scene["layouts"]
    units: str = scene["units"]

    if which is None:
        rows: list[dict[str, Any]] = []
        for name, lay in layouts.items():
            row: dict[str, Any] = {"name": name, "kind": lay["kind"]}
            try:
                p = plan(name, raw, scene)
            except LayoutError as e:
                row |= {"places": None, "problem": str(e)}
            else:
                differ = len(p.added) + len(p.changed) + len(p.removed)
                row |= {"places": len(p.spots), "placed": len(p.spots) - len(p.added), "differ": differ}  # fmt: skip
            rows.append(row)
        if ctx.obj.get("json"):
            out_json({"path": shown, "layouts": rows})
        else:
            width = max((len(r["name"]) for r in rows), default=0)
            for r in rows:
                if r["places"] is None:
                    state = f"can't be placed: {r['problem']}"
                elif r["placed"] == 0:
                    state = f"{r['places']} to place; not placed yet"
                elif r["differ"]:
                    state = f"{r['places']} to place; {r['differ']} differ from it"
                else:
                    state = f"{r['places']} placed"
                out(f"{r['name'].ljust(width)}  {r['kind'].ljust(4)}  {state}")
        timing("layout", started, _n(len(rows), "layout"), scene_name)
        raise typer.Exit(OK)

    if which not in layouts:
        has = (
            f"; it has {', '.join(layouts)}" if layouts else "; a scene's layouts are under layouts"
        )
        raise UsageError(f'{scene_name} has no layout "{which}"{has}')
    lay = layouts[which]
    try:
        p = plan(which, raw, scene)
    except LayoutError as e:
        raise UsageError(f"{which}: {e}") from None
    if remote.ACTIVE:
        warn("on a remote, the copies are placed without trying them for collisions")
    else:
        assert project is not None
        fit = _fit(project, scene_name, which, port)
        leave_out(p, raw, {s["id"]: s["by"] for s in fit.get("skipped") or []})
        for n in fit.get("shapeless") or []:
            warn(f"{n}: no shape to try (its model didn't load), so it's placed untried")
    placed = len(p.spots)
    count = lay.get("count")
    if count is not None and placed < count:
        why = f"; {_said(p, units)[0]}" if placed < p.total else ""
        raise CheckFailed(f"{which} places {placed} of {p.total}; it needs {count}{why}. Nothing was written")  # fmt: skip
    head = (
        f"{which}: {placed} of {p.total} placed"
        if placed < p.total
        else f"{which}: {placed} placed"
    )
    lines = [head, *(f"  {x}" for x in _rule(lay, units) + _said(p, units))]
    report = _report(which, lay, p, units)
    edits = [Edit(["objects", k], p.objects[k]) for k in p.added + p.changed]
    edits += [Edit(["objects", k], None, remove=True) for k in p.removed]
    said = f"{which}: {placed} placed"
    if dry_run or not edits:
        if ctx.obj.get("json"):
            out_json({"path": shown, **report, "written": False, "changes": [], "warnings": []})
        else:
            out(shown)
            for line in lines:
                out(line)
        timing("layout", started, f"{said}, nothing written" if dry_run and edits else said if edits else f"{which}: no change", scene_name)  # fmt: skip
        raise typer.Exit(OK)
    write_edits(
        ctx,
        project,
        scene_name,
        edits,
        port,
        thread_arg(thread),
        started,
        "layout",
        said,
        report=(lines, {**report, "written": True}),
    )
