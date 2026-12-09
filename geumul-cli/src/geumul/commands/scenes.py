# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""``geumul new``, ``set`` and ``changes``: the scene file from the command
line, ported from src/cli/scene-commands.ts with the same output, messages and
exit codes.

``set`` sends its edits to a running geumul server, so the studio sees them
at once, and writes here, under .geumul/scenes.lock, when there's none to send
them to (server/client.py).
"""

from __future__ import annotations

import json
import os
import re
import time
from dataclasses import replace
from datetime import datetime
from pathlib import Path
from typing import Any

import typer

from geumul import remote
from geumul.cli_options import emits_json, in_project
from geumul.commands.assets import THREAD_OPTION, thread_arg
from geumul.exceptions import GeumulError, UsageError
from geumul.home import agent_name, listed_project
from geumul.lock import LockedError
from geumul.output import OK, note, out, out_json, timing, warn
from geumul.scene import jsonc, usd
from geumul.scene.changes import describe_change, who_name
from geumul.scene.edit import Edit, parse_assignment
from geumul.scene.files import (
    SCENE_SUFFIX,
    SceneError,
    SceneRef,
    inside,
    log_made,
    parse_time_ms,
    problem_line,
    read_log,
    resolve_scene,
    write_scene,
)
from geumul.scene.validate import SOURCE_FILE
from geumul.scene.versions import said_of
from geumul.server.base import encode_uri_component
from geumul.server.client import call, choose_server, port_from, write_locally

NAME = re.compile(r"[a-z0-9][a-z0-9_-]*", re.I)
MONTHS = [
    "Jan",
    "Feb",
    "Mar",
    "Apr",
    "May",
    "Jun",
    "Jul",
    "Aug",
    "Sept",
    "Oct",
    "Nov",
    "Dec",
]  # en-GB, as ICU writes them


class ScenesProblems(UsageError):
    """Problems with a scene: each one is its own error line."""

    def __init__(self, lines: list[str]) -> None:
        super().__init__("\n".join(lines))
        self.lines = lines


def _scene_arg(root: Path, name: str | None, command: str) -> SceneRef:
    if not name:
        raise UsageError(f"{command} needs a scene: its name, or a path to its {SCENE_SUFFIX} file")
    ref = resolve_scene(root, name, Path.cwd())
    if not ref:
        raise UsageError(
            f'no scene "{name}" in {root}; `geumul new {name.replace(SCENE_SUFFIX, "", 1)}` starts one'
        )
    return ref


#: A new scene's lighting, when it isn't a model's own.
DEFAULT_LIT = """  "lights": {
    "key": { "type": "directional", "intensity": 3, "direction": [-0.4, -1, -0.3], "shadow": true }
  },
  "environment": { "hdri": "studio", "intensity": 1 },
  "look": { "toneMapping": "pbr-neutral", "exposure": 0 }"""


def _lit(lighting: dict[str, Any]) -> str:
    """The three blocks as the template writes them: one light to a line."""

    def one(v: Any) -> str:
        return json.dumps(v, separators=(", ", ": "))

    parts = []
    if "lights" in lighting:
        each = ",\n".join(f"    {json.dumps(n)}: {one(v)}" for n, v in lighting["lights"].items())
        parts.append(f'  "lights": {{\n{each}\n  }}' if each else '  "lights": {}')
    parts += [f'  "{k}": {one(lighting[k])}' for k in ("environment", "look") if k in lighting]
    return ",\n".join(parts)


def template(
    name: str, source: tuple[str, str] | None = None, lighting: dict[str, Any] | None = None
) -> str:
    """A new scene's text; ``lighting`` (a model's own, assets/lighting.py) lights it in place of the usual key light."""
    lit = _lit(lighting) if lighting else None
    obj = (
        f'    "{source[0]}": {{ "source": "{source[1]}" }}'
        if source
        else '    "cube": { "build": { "primitive": "box", "size": "20cm" }, "at": [0, "10cm", 0], "material": "clay" }'
    )
    return f"""// {name}: a geumul scene. Bare lengths are in "units"; others say theirs ("44cm").
// Edit it by hand, with `geumul set`, or in the studio (`geumul app`).
{{
  "geumul": 1,
  "units": "m",
  "up": "+y",
  "objects": {{
{obj}
  }},
  "materials": {{
    "clay": {{ "baseColor": "#d9d9d9", "roughness": 0.6 }}
  }},
{lit or DEFAULT_LIT},
  "camera": {{ "view": "iso", "fit": 0.8, "fov": 35 }}
}}
"""


def create_scene(
    project: Path,
    name: str,
    model: str | None = None,
    given: str | None = None,
    who: str | None = None,
    thread: dict[str, str] | None = None,
) -> Path:
    """Starts scenes/<name>.scene.usda and its base layer in ``project``, from ``model`` (an absolute
    .glb or .gltf path inside the project, said as ``given``) or a cube, and logs it as the scene's
    v1, made by ``who`` (in ``thread``). Raises UsageError, in words the CLI and the agent routes
    both say."""
    made = _create_scene(project, name, model, given)
    log_made(project, made, who or signed(), thread)
    return made


def _create_scene(project: Path, name: str, model: str | None, given: str | None) -> Path:
    if not NAME.fullmatch(name):
        raise UsageError(f'"{name}" isn\'t a scene name; use letters, digits, - and _')
    file = project / "scenes" / f"{name}{SCENE_SUFFIX}"
    # A scene starts as USD; a JSON scene of the name would be hidden by it, so it counts too.
    made = file.with_name(f"{name}{usd.SUFFIX}")
    for there in (file, made, usd.base_path(made)):
        if there.exists():
            raise UsageError(f"{os.path.relpath(there, project)} already exists")
    source = None
    if model is not None:
        given = given or model
        if not os.path.exists(model):
            raise UsageError(f"no such file {given}")
        if not SOURCE_FILE.search(model):
            raise UsageError("--from takes a .glb, .gltf or .urdf file")
        if not inside(project, model):
            raise UsageError(f"{given} is outside the project; copy it in first")
        obj = (
            re.sub(
                r"[^\w-]",
                "_",
                SOURCE_FILE.sub("", os.path.basename(model)),
                flags=re.ASCII,
            )
            or "model"
        )
        source = (obj, os.path.relpath(model, project).replace(os.sep, "/"))
    lighting = _own_lighting(project, source[1]) if source else None
    file.parent.mkdir(parents=True, exist_ok=True)
    if made != file:
        # the template's scene, as USD; its two comment lines aren't kept, as no comment in a scene file is
        usd.convert(jsonc.parse(template(name, source, lighting), allow_trailing_comma=True), made)
        return made
    with open(file, "x", encoding="utf-8", newline="") as f:
        f.write(template(name, source, lighting))
    return file


def _own_lighting(project: Path, rel: str) -> dict[str, Any] | None:
    """The model's own lighting, when it's an asset with lighting of its own."""
    from geumul.assets.lighting import read_lighting
    from geumul.assets.log import AssetLog

    log = AssetLog(project)
    log.refresh()
    a = log.at_path(rel)
    return read_lighting(project, a.id)[0] if a and not a.removed else None


@in_project(folder=True)
@emits_json()
def new(
    ctx: typer.Context,
    args: list[str] | None = typer.Argument(None, help="The scene's name."),
    from_: str | None = typer.Option(
        None, "--from", help="Start from a .glb, .gltf or .urdf in the project."
    ),
    thread: str | None = THREAD_OPTION,
    project: Path | None = None,
) -> None:
    """Start a scene in scenes/<name>.scene.usda: its v1."""
    started = time.perf_counter()
    args = args or []
    if not args:
        raise UsageError("new needs a name: `geumul new logo`")
    if len(args) > 1:
        raise UsageError(f'new takes one name, got "{args[1]}" as well')
    name = args[0]
    if remote.ACTIVE:
        c = remote.client()
        made = c.new(
            name,
            None
            if from_ is None
            else remote.upload_path(os.path.abspath(from_), project or Path.cwd()),
            thread_arg(thread),
        )
        if ctx.obj.get("json"):
            out_json({"path": c.where(made["path"]), "name": name})
        else:
            out(c.where(made["path"]))
        timing("new", started, made["path"], remote.ACTIVE.name)
        raise typer.Exit(OK)
    assert project is not None
    file = create_scene(
        project,
        name,
        None if from_ is None else os.path.abspath(from_),
        from_,
        thread=thread_arg(thread),
    )
    if ctx.obj.get("json"):
        out_json({"path": str(file), "name": name})
    else:
        out(str(file))
    timing("new", started, os.path.relpath(file, project).replace(os.sep, "/"))
    raise typer.Exit(OK)


@in_project(folder=True)
@emits_json()
def convert(
    ctx: typer.Context,
    args: list[str] | None = typer.Argument(None, help="The scene."),
    project: Path | None = None,
) -> None:
    """Write a scene as USD: scenes/<name>.scene.usda and its base layer.

    Leaves the .scene.json as it is; geumul then reads the USD one. A JSON scene is
    also converted on its first change.
    Prints the two paths."""
    from geumul.scene import usd
    from geumul.scene.files import load_scene
    from geumul.scene.jsonc import count_comments

    started = time.perf_counter()
    args = args or []
    if len(args) != 1:
        raise UsageError("convert takes one scene: `geumul convert example`")
    assert project is not None
    ref = _scene_arg(project, args[0], "convert")
    if not ref.file.name.endswith(SCENE_SUFFIX):
        raise UsageError(f"{ref.rel} is already USD")
    loaded = load_scene(project, ref)
    if not isinstance(loaded.raw, dict):
        raise ScenesProblems([problem_line(ref, p) for p in loaded.problems])
    target = ref.file.with_name(ref.file.name[: -len(SCENE_SUFFIX)] + usd.SUFFIX)
    if target.exists():
        raise UsageError(f"{os.path.relpath(target, project)} already exists")
    written = usd.convert(loaded.raw, target, project=project)
    dropped = count_comments(loaded.text)
    if dropped:
        warn(
            f"{ref.rel} has {dropped} comment{'' if dropped == 1 else 's'}; "
            "USD doesn't carry them, so the .scene.usda has none"
        )
    if usd.read(target) != loaded.raw:
        warn("the USD scene reads back differently from the JSON one; `geumul inspect` it")
    paths = [str(p) for p in written]
    if ctx.obj.get("json"):
        out_json({"paths": paths})
    else:
        for p in paths:
            out(p)
    timing("convert", started, os.path.relpath(target, project).replace(os.sep, "/"))
    raise typer.Exit(OK)


@in_project(folder=True)
@emits_json()
def open_(
    ctx: typer.Context,
    args: list[str] | None = typer.Argument(None, help="The USD file, in the project."),
    project: Path | None = None,
) -> None:
    """Make a scene of a USD file from another tool, leaving the file as it is.

    Writes scenes/<name>.scene.usda: the file as one object, with its lights and camera
    as the scene's own, so `geumul set` changes them. Prints the scene's path."""
    from geumul.scene import usd, usd_foreign

    started = time.perf_counter()
    args = args or []
    if len(args) != 1:
        raise UsageError("open takes one USD file: `geumul open models/kitchen.usd`")
    assert project is not None
    file = Path(os.path.abspath(args[0]))
    if not usd_foreign.is_usd_source(file.name):
        raise UsageError(f"{args[0]} isn't a USD file (.usd, .usda, .usdc or .usdz)")
    if not file.is_file():
        raise UsageError(f"no file {args[0]}")
    if not file.is_relative_to(project):
        raise UsageError(f"{args[0]} isn't in the project {project}; copy it in first")
    name = usd.prim_name(file.name.split(".")[0])
    target = project / "scenes" / f"{name}{usd.SUFFIX}"
    if target.exists():
        raise UsageError(f"{os.path.relpath(target, project)} already exists")
    try:
        notes = usd_foreign.open_usd(file, project, target)
        log_made(project, target, signed())
    except ValueError as e:
        raise UsageError(str(e)) from None
    for n in notes:
        note(n)
    if ctx.obj.get("json"):
        out_json({"path": str(target), "name": name, "notes": notes})
    else:
        out(str(target))
    timing("open", started, os.path.relpath(target, project).replace(os.sep, "/"))
    raise typer.Exit(OK)


@in_project(folder=True)
@emits_json()
def set(  # noqa: A001 - the command's name
    ctx: typer.Context,
    args: list[str] | None = typer.Argument(None, help="The scene, then path=value edits."),
    note: str | None = typer.Option(
        None,
        "--note",
        help='A note for the version this makes, such as "before the lighting pass".',
    ),
    thread: str | None = THREAD_OPTION,
    port: str | None = typer.Option(None, "--port", hidden=True, help="The Geumul server's port."),
    project: Path | None = None,
) -> None:
    """Change values in a scene, leaving the rest of its file as it was.

    Each set is one version of the scene (`geumul versions <scene>` lists them).
    """
    started = time.perf_counter()
    made_in = thread_arg(thread)
    args = args or []
    name, assignments = (args[0] if args else None), args[1:]
    if not assignments:
        raise UsageError(
            "set needs a scene and at least one path=value, such as `geumul set logo materials.wire.roughness=0.2`"
        )
    edits = []
    for a in assignments:
        try:
            edits.append(parse_assignment(a))
        except ValueError as e:
            raise UsageError(str(e)) from None
    write_edits(
        ctx, project, name, edits, port, made_in, started, "set", version=said_of({"note": note})
    )


def write_edits(
    ctx: typer.Context,
    project: Path | None,
    name: str | None,
    edits: list[Edit],
    port: str | None,
    made_in: dict[str, str] | None,
    started: float,
    command: str,
    said: str | None = None,
    version: dict[str, str] | None = None,
    report: tuple[list[str], dict[str, Any]] | None = None,
) -> None:
    """Writes edits to a scene as ``set`` does: on the remote, through the
    geumul server here, or into the file under the lock. Prints the file (with
    --json, its changes and warnings) and the timing line; ``said`` names what
    was done, in place of the changes; ``version`` is the version's own words (its note,
    or what it restored: scene/versions.py). ``report``: lines printed after the file,
    and keys added to --json's object."""
    lines, extra = report or ([], {})
    if remote.ACTIVE and name:
        c = remote.client()
        answer = c.set(name, [_wire(e) for e in edits], version)
        changes, warnings = answer.get("changes", []), answer.get("warnings", [])
        converted = answer.get("note")
        shown = c.where(
            answer.get("file") or f"scenes/{name.removesuffix(SCENE_SUFFIX)}{SCENE_SUFFIX}"
        )
        if ctx.obj.get("json"):
            out_json({"path": shown, **extra, "changes": changes, "warnings": warnings})
        else:
            out(shown)
            for line in lines:
                out(line)
        timing(command, started, said or _said(changes), remote.ACTIVE.name)
        if converted:
            note(converted)
        for w in warnings:
            warn(w)
        raise typer.Exit(OK)
    assert project is not None
    ref = _scene_arg(project, name, command)
    said_note, answer = _set_through_server(project, ref, edits, port, made_in, version)
    converted = None
    if answer is not None:
        changes, warnings = answer.get("changes", []), answer.get("warnings", [])
        converted = answer.get("note")
        if answer.get("file"):
            ref = replace(ref, file=project / answer["file"], rel=answer["file"])
    else:
        try:
            result = write_scene(project, ref, edits, signed(), thread=made_in, said=version)
        except SceneError as e:
            raise ScenesProblems([problem_line(ref, p) for p in e.problems]) from None
        except LockedError:
            raise
        except (ValueError, OSError) as e:
            raise UsageError(f"{ref.rel}: {e}") from None
        changes, warnings, converted = result.changes, result.warnings, result.note
        ref = result.ref or ref
    if ctx.obj.get("json"):
        out_json({"path": str(ref.file), **extra, "changes": changes, "warnings": warnings})
    else:
        out(str(ref.file))
        for line in lines:
            out(line)
    timing(command, started, said or _said(changes), ref.rel)
    if said_note:
        note(said_note)
    if converted:
        note(converted)
    for w in warnings:
        warn(w)
    raise typer.Exit(OK)


def _wire(e: Edit) -> dict[str, Any]:
    """An edit as the server takes it: a value, or the key taken out."""
    return {"path": e.path, "remove": True} if e.remove else {"path": e.path, "value": e.value}


def _said(changes: list[dict[str, Any]]) -> str:
    n = len(changes)
    return "no change" if n == 0 else describe_change(changes[0]) if n == 1 else f"{n} changes"


def _set_through_server(
    root: Path,
    ref: SceneRef,
    edits: list[Edit],
    port: str | None,
    thread: dict[str, str] | None = None,
    said: dict[str, str] | None = None,
) -> tuple[str | None, dict[str, Any] | None]:
    """Sends the edits to the geumul server, the scenes' one writer: (its note,
    its answer), or (None, None) to write here instead, under the lock."""
    if write_locally():
        return None, None
    proj = listed_project(root)
    if not proj:
        return None, None
    try:
        chosen = choose_server(port_from(port))
    except UsageError as e:
        # No server could be had: write here instead, under the lock.
        warn(f"{e}; writing {ref.rel} directly")
        return None, None
    status, answer = call(
        chosen.port,
        f"/api/projects/{encode_uri_component(proj['slug'])}/scenes/{encode_uri_component(ref.name)}/set",
        {
            "edits": [_wire(e) for e in edits],
            **({"thread": thread} if thread else {}),
            **(said or {}),
        },
    )
    if status == 422:
        raise ScenesProblems(
            answer.get("errors") or [answer.get("error") or f"{ref.rel}: the write was refused"]
        )
    if status != 200:
        why = answer.get("error") or "; ".join(answer.get("errors") or [])
        raise GeumulError(f"the Geumul server answered {status}: {why}")
    return chosen.note, answer


def signed() -> str:
    """Who this agent's changes are signed as: ``agent:<name>`` (GEUMUL_AGENT, or
    its Mycelium handle), else ``agent``."""
    name = agent_name()
    return f"agent:{name}" if name else "agent"


def since_time(value: str, log: list[dict[str, Any]], now_ms: float) -> float:
    """``--since 10m``, ``2h``, ``1d``, an ISO time, or ``last`` (since the agent's own last change)."""
    if value == "last":
        me = {"agent", signed()}
        mine = next((e for e in reversed(log) if e.get("who") in me), None)
        return parse_time_ms(mine.get("at")) if mine else 0
    rel = re.fullmatch(r"(\d+)(s|m|h|d)", value)
    if rel:
        return (
            now_ms - int(rel.group(1)) * {"s": 1e3, "m": 6e4, "h": 36e5, "d": 864e5}[rel.group(2)]
        )
    t = parse_time_ms(value)
    if t != t:
        raise UsageError(
            f'--since takes 10m, 2h, 1d, a time such as 2026-12-05T14:00, or last; got "{value}"'
        )
    return t


def change_line(e: dict[str, Any], now: datetime) -> str:
    """``Julia  14:03  lights.key.intensity 3 → 5``, with the date when it isn't today (local time)."""
    at = datetime.fromtimestamp(parse_time_ms(e.get("at")) / 1000).astimezone()
    here = now.astimezone()
    hm = at.strftime("%H:%M")
    when = hm if at.date() == here.date() else f"{at.day} {MONTHS[at.month - 1]} {hm}"
    return f"{who_name(e.get('who', '')).ljust(5)}  {when}  {describe_change(e)}"


@in_project(folder=True)
@emits_json()
def changes(
    ctx: typer.Context,
    args: list[str] | None = typer.Argument(None, help="The scene."),
    since: str | None = typer.Option(
        None, "--since", help="Only since: 10m, 2h, 1d, a time, or last."
    ),
    after: int | None = typer.Option(
        None,
        "--after",
        min=0,
        help="Only changes after change N.",
    ),
    project: Path | None = None,
) -> None:
    """Show a scene's changes."""
    started = time.perf_counter()
    args = args or []
    if len(args) > 1:
        raise UsageError(f'changes takes one scene, got "{args[1]}" as well')
    if remote.ACTIVE:
        if not args:
            raise UsageError(
                f"changes needs a scene: its name, or a path to its {SCENE_SUFFIX} file"
            )
        c = remote.client()
        got = c.changes(args[0])
        log, shown, rel = (
            got.get("changes") or [],
            c.where(got.get("path", "")),
            got.get("path", ""),
        )
    else:
        assert project is not None
        ref = _scene_arg(project, args[0] if args else None, "changes")
        log, shown, rel = read_log(project, ref), str(ref.file), ref.rel
    now = datetime.now().astimezone()
    if after is not None:
        log = log[after:]
    if since is not None:
        cut = since_time(since, log, now.timestamp() * 1000)
        log = [e for e in log if parse_time_ms(e.get("at")) > cut]
    if ctx.obj.get("json"):
        out_json({"path": shown, "changes": log})
    else:
        for e in log:
            out(change_line(e, now))
    timing("changes", started, f"{len(log)} {'change' if len(log) == 1 else 'changes'}", rel)
    raise typer.Exit(OK)
