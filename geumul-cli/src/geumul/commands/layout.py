# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""``geumul layout``: places a scene's layouts. A layout (``layouts`` in the scene;
scene/layout.py) says where copies of one thing go: in rows, an arc or a grid.
Placing one writes its objects as ordinary scene changes, as ``geumul set`` does,
so the scene's versions and Undo cover it.

  geumul layout hall                   its layouts, and how each stands
  geumul layout hall seating           places seating's objects
  geumul layout hall seating --dry-run what it would change, written nowhere
"""

from __future__ import annotations

import time
from pathlib import Path
from typing import Any

import typer

from geumul.cli_options import emits_json, in_project
from geumul.commands.assets import THREAD_OPTION, thread_arg
from geumul.commands.scenes import write_edits
from geumul.commands.shots import _read
from geumul.exceptions import CheckFailed, UsageError
from geumul.output import OK, out_json, timing
from geumul.scene.edit import Edit
from geumul.scene.layout import LayoutError, Plan, plan

USAGE = """geumul layout <scene>                   its layouts, and how each stands
geumul layout <scene> <name>            places that layout's objects
geumul layout <scene> <name> --dry-run  what it would change, written nowhere"""


def _n(n: int, word: str) -> str:
    return f"{n} {word}{'' if n == 1 else 's'}"


def _report(name: str, layout: dict[str, Any], p: Plan, units: str) -> dict[str, Any]:
    place = "column" if layout["kind"] == "grid" else "seat"
    return {
        "layout": name,
        "kind": layout["kind"],
        "placed": len(p.spots),
        "added": p.added,
        "changed": p.changed,
        "removed": p.removed,
        "objects": [
            {
                "name": s.name,
                "row": s.row,
                place: s.seat,
                **{k: p.objects[s.name].get(k) for k in ("at", "rotate") if k in p.objects[s.name]},
            }  # fmt: skip
            for s in p.spots
        ],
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
    """Place copies of one thing in rows, an arc or a grid, as the scene's layouts say.

    A layout is an entry under the scene's layouts (schema/scene.schema.json):
    what to place (of), where (at), what each faces (facing), how many rows and
    seats, how far apart, and its aisles. Placing it writes each copy as an
    object, named as its names say, in its group, with meta.layout, row and
    seat. Placed again, it writes only what differs and removes the ones it no
    longer places. One placing is one version of the scene.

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
        out_json({"path": shown, "layouts": rows})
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
    count = lay.get("count")
    if count is not None and len(p.spots) < count:
        raise CheckFailed(f"{which} places {len(p.spots)}; it needs {count}. Nothing was written")
    report = {**_report(which, lay, p, units), "rule": (raw.get("layouts") or {}).get(which)}
    edits = [Edit(["objects", k], p.objects[k]) for k in p.added + p.changed]
    edits += [Edit(["objects", k], None, remove=True) for k in p.removed]
    said = f"{which}: {len(p.spots)} placed"
    if dry_run or not edits:
        out_json({"path": shown, **report, "written": False, "changes": [], "warnings": []})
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
        report={**report, "written": True},
    )
