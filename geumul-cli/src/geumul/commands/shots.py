# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""``geumul shot``: a scene's shots from the command line. A shot is a section
of the scene file (docs/shots.md), so every write here is a scene change, made
as ``geumul set`` makes one: numbered, signed, and shown on the studio at once.

  geumul shot demo                                    its shots
  geumul shot demo add push-in --duration 8           a new shot
  geumul shot demo rm push-in
  geumul shot demo push-in                            its tracks and keys
  geumul shot demo push-in key camera.at 2.5 [value]  a key; no value: the scene's own now
  geumul shot demo push-in key camera 2.5 --from studio   at, target and fov, from the studio
  geumul shot demo push-in unkey camera.at [2.5]      a key, or the whole track
"""

from __future__ import annotations

import json
import time
from pathlib import Path
from typing import Any

import typer

from geumul import remote
from geumul.cli_options import emits_json, in_project
from geumul.commands.assets import THREAD_OPTION, thread_arg
from geumul.commands.scenes import _scene_arg, write_edits
from geumul.context_line import context_in
from geumul.exceptions import UsageError
from geumul.js import js_str
from geumul.output import OK, out, out_json, timing
from geumul.scene.edit import Edit, json_parse
from geumul.scene.files import SCENE_SUFFIX, is_usd
from geumul.scene.paths import MISSING, format_path, get_at, js_keys, parse_path
from geumul.scene.units import LENGTH_UNITS
from geumul.scene.validate import SHOT_NAME, SHOT_WORDS, read_scene
from geumul.server.base import encode_uri_component, find_running_server
from geumul.server.client import get, port_from

SHOT_USAGE = """geumul shot <scene>                                   its shots
geumul shot <scene> add <name> [--duration 5] [--fps 24]
geumul shot <scene> rm <name>
geumul shot <scene> <name>                            its tracks and keys
geumul shot <scene> <name> key <path> <t> [value]     no value: the scene's own value now
geumul shot <scene> <name> key camera <t> --from studio   at, target and fov at once
geumul shot <scene> <name> unkey <path> [t]           one key; without t, the track"""

#: What --from gives, per camera field: the studio's (or a message's) camera in metres.
_FROM = {"at": "position", "target": "target", "fov": "fov"}


def _n(n: int, word: str) -> str:
    return f"{n} {word}{'' if n == 1 else 's'}"


def _usage(why: str) -> UsageError:
    return UsageError(f"{why}\n{SHOT_USAGE}")


def _read(project: Path | None, name: str) -> tuple[str, dict[str, Any], dict[str, Any] | None]:
    """The scene as written, and as read (None while it has errors): (its path, raw, scene)."""
    if remote.ACTIVE:
        c = remote.client()
        text = c.file(name)
        shown = c.where(f"scenes/{name.removesuffix(SCENE_SUFFIX)}{SCENE_SUFFIX}")
    else:
        assert project is not None
        ref = _scene_arg(project, name, "shot")
        shown = str(ref.file)
        if is_usd(ref.file):
            from geumul.scene.usd import read

            text = json.dumps(read(ref.file))
        else:
            text = ref.file.read_text(encoding="utf-8")
    result = read_scene(text)
    if not isinstance(result.raw, dict):
        raise UsageError(f"{shown} isn't a scene file yet; fix it with `geumul inspect {name}`")
    return shown, result.raw, result.scene


def _shots(raw: dict[str, Any]) -> dict[str, Any]:
    shots = raw.get("shots")
    return shots if isinstance(shots, dict) else {}


def _the_shot(raw: dict[str, Any], scene: str, shot: str) -> dict[str, Any]:
    got = _shots(raw).get(shot)
    if not isinstance(got, dict):
        have = ", ".join(js_keys(_shots(raw))) or "none yet"
        raise UsageError(f'{scene} has no shot "{shot}" (it has {have}); `geumul shot {scene} add {shot}` starts one')  # fmt: skip
    return got


def _seconds(text: str, what: str) -> float:
    try:
        t = float(text.removesuffix("s"))
    except ValueError:
        raise UsageError(f'{what} is seconds, such as 2.5, not "{text}"') from None
    if not t >= 0 or t == float("inf"):
        raise UsageError(f"{what} is seconds, 0 or more")
    return t


def _track_path(text: str) -> str:
    """A track's path as the file keys it: "objects.chair.at", however it was written."""
    try:
        return format_path(parse_path(text))
    except ValueError as e:
        raise UsageError(str(e)) from None


def _tracks(shot: dict[str, Any]) -> dict[str, Any]:
    tracks = shot.get("tracks")
    return tracks if isinstance(tracks, dict) else {}


def _written_key(shot: dict[str, Any], path: str) -> str:
    """The track's key as the file writes it, which may differ in form from ``path``."""
    for k in js_keys(_tracks(shot)):
        try:
            if format_path(parse_path(k)) == path:
                return k
        except ValueError:
            continue
    return path


def _with_key(keys: Any, t: float, value: Any) -> list[Any]:
    """The track with a key at t: in place of one at the same time, else in time order."""
    out = [k for k in keys if isinstance(k, dict)] if isinstance(keys, list) else []
    out = [k for k in out if k.get("t") != t]
    out.append({"t": t, "value": value})
    return sorted(out, key=lambda k: k["t"] if isinstance(k.get("t"), int | float) else -1)


def _camera_from(where: str, name: str, port: str | None) -> tuple[dict[str, Any], str]:
    """The camera --from names, in metres: the studio's, or a message's ↳ line's view."""
    if where != "studio":
        line = context_in(where)
        cam = line.get("camera") if line else None
        if not cam or None in (*cam["position"], *cam["target"], cam["fov"]):
            raise UsageError('--from is studio, or a message\'s line with its view ("↳ geumul:… · view from … to … at 35°")')  # fmt: skip
        return cam, "the message's view"
    if remote.ACTIVE:
        return remote.client().camera(name), "the studio's camera"
    p = port_from(port)
    if not find_running_server(p):
        raise UsageError(f"no geumul app runs on port {p}, so there's no studio camera; open {name} in the studio, or give a value")  # fmt: skip
    status, body = get(p, f"/api/projects/{encode_uri_component(_slug())}/scenes/{encode_uri_component(name)}/camera")  # fmt: skip
    if status != 200:
        raise UsageError(body.get("error") or f"the geumul server answered {status}")
    return body["camera"], "the studio's camera"


def _slug() -> str:
    from geumul import caller
    from geumul.home import register_project

    root = caller.project_folder(None)
    proj = register_project(root)
    if not proj:
        raise UsageError(f"{root} isn't on the project list; run `geumul app` there once")
    return proj["slug"]


def _from_metres(m: float, units: str) -> float:
    return round(m / LENGTH_UNITS.get(units, 1), 6)


@in_project(folder=True)
@emits_json()
def shot(
    ctx: typer.Context,
    args: list[str] | None = typer.Argument(None, help="The scene, then what to do: see above."),
    duration: float = typer.Option(5, "--duration", help="A new shot's length, in seconds."),
    fps: int | None = typer.Option(
        None, "--fps", help="A new shot's frames a second (24 if not given)."
    ),
    from_: str | None = typer.Option(
        None, "--from", help="key's value from studio (its camera now), or from a message's ↳ line."
    ),
    thread: str | None = THREAD_OPTION,
    port: str | None = typer.Option(None, "--port", hidden=True, help="The geumul server's port."),
    project: Path | None = None,
) -> None:
    """List, add and remove a scene's shots, and key their tracks.

    A shot is keys on scene fields over time: camera.at, camera.target, camera.fov, an object's
    at, rotate, scale, visible or material, a light's or a material's values. Each write is a
    scene change, as `geumul set` makes. A length may carry its unit ("44cm"). Rotations are
    plain degrees: 350 to 10 turns the long way. Prints the scene file's path after a write;
    --json gives the shots, or the write's changes and warnings.
    """
    started = time.perf_counter()
    args = args or []
    if not args:
        raise _usage("shot needs a scene")
    name, rest = args[0], args[1:]
    shown, raw, checked = _read(project, name)
    shots = _shots(raw)
    word = rest[0] if rest else "ls"

    if word == "ls" and len(rest) <= 1:
        rows: list[dict[str, Any]] = []
        for n in js_keys(shots):
            s = shots[n] if isinstance(shots[n], dict) else {}
            tracks = _tracks(s)
            keys = sum(len(v) for v in tracks.values() if isinstance(v, list))
            rows.append({"name": n, "duration": s.get("duration"), "fps": s.get("fps", 24), "tracks": len(tracks), "keys": keys})  # fmt: skip
        if ctx.obj.get("json"):
            out_json({"path": shown, "shots": rows})
        else:
            for r in rows:
                out(f"{r['name']}  {js_str(r['duration'])} s  {r['fps']} fps  {_n(r['tracks'], 'track')}  {_n(r['keys'], 'key')}")  # fmt: skip
        timing("shot", started, f"{len(rows)} shot{'' if len(rows) == 1 else 's'}", name)
        raise typer.Exit(OK)

    made_in = thread_arg(thread)
    if word == "add":
        if len(rest) != 2:
            raise _usage("add takes the new shot's name")
        new = rest[1]
        if not SHOT_NAME.fullmatch(new) or new in SHOT_WORDS:
            raise UsageError(f'"{new}" can\'t be a shot\'s name: letters, digits, - and _, starting with a letter or digit, and not {", ".join(SHOT_WORDS)}')  # fmt: skip
        if new in shots:
            raise UsageError(f'{name} has a shot "{new}" already')
        body: dict[str, Any] = {"duration": duration, **({"fps": fps} if fps is not None else {}), "tracks": {}}  # fmt: skip
        write_edits(ctx, project, name, [Edit(["shots", new], body)], port, made_in, started, "shot", f"added {new}, {js_str(duration)} s")  # fmt: skip
    if word == "rm":
        if len(rest) != 2:
            raise _usage("rm takes the shot's name")
        _the_shot(raw, name, rest[1])
        write_edits(ctx, project, name, [Edit(["shots", rest[1]], None, remove=True)], port, made_in, started, "shot", f"removed {rest[1]}")  # fmt: skip

    shot_name = word
    s = _the_shot(raw, name, shot_name)
    verb = rest[1] if len(rest) > 1 else None
    if verb is None:
        if ctx.obj.get("json"):
            out_json({"path": shown, "name": shot_name, **s})
        else:
            out(f"{shot_name}: {js_str(s.get('duration'))} s at {s.get('fps', 24)} fps")
            for m in s.get("markers") or []:
                if isinstance(m, dict):
                    out(f"marker {js_str(m.get('t'))} s  {m.get('label')}")
            for path in js_keys(_tracks(s)):
                out(path)
                for k in _tracks(s)[path] if isinstance(_tracks(s)[path], list) else []:
                    if isinstance(k, dict):
                        out(f"  {js_str(k.get('t'))} s  {json_dumps(k.get('value'))}")
        timing("shot", started, _n(len(_tracks(s)), "track"), f"{name} {shot_name}")
        raise typer.Exit(OK)

    if verb == "key":
        if len(rest) not in (4, 5):
            raise _usage("key takes a path and a time, then a value if it isn't the scene's own")
        path, t = _track_path(rest[2]), _seconds(rest[3], "the time")
        if from_ is not None:
            if len(rest) == 5:
                raise UsageError("give a value or --from, not both")
            fields = ["at", "target", "fov"] if path == "camera" else [path.removeprefix("camera.")]
            if path != "camera" and not (path.startswith("camera.") and fields[0] in _FROM):
                raise UsageError("--from gives a camera: key camera (its at, target and fov), camera.at, camera.target or camera.fov")  # fmt: skip
            cam, said_from = _camera_from(from_, name, port)
            units = _units(raw)
            values = {
                f"camera.{f}": round(cam["fov"], 3)
                if f == "fov"
                else [_from_metres(x, units) for x in cam[_FROM[f]]]
                for f in fields
            }
        else:
            if path == "camera":
                raise UsageError("key camera takes --from; for one field, key camera.at, camera.target or camera.fov")  # fmt: skip
            if len(rest) == 5:
                text = rest[4]
                try:
                    value = json_parse(text)
                except ValueError:
                    value = text
            else:
                value = _own_value(raw, checked, path, name)
            values = {path: value}
            said_from = None
        edits = []
        for p, value in values.items():
            key = _written_key(s, p)
            edits.append(
                Edit(["shots", shot_name, "tracks", key], _with_key(_tracks(s).get(key), t, value))
            )
        said = f"keyed {', '.join(str(e.path[-1]) for e in edits)} at {js_str(t)} s in {shot_name}"
        write_edits(ctx, project, name, edits, port, made_in, started, "shot", f"{said}, from {said_from}" if said_from else said)  # fmt: skip

    if verb == "unkey":
        if len(rest) not in (3, 4):
            raise _usage("unkey takes a path, and a time for one key")
        path = _track_path(rest[2])
        key = _written_key(s, path)
        keys = _tracks(s).get(key)
        if not isinstance(keys, list):
            raise UsageError(f"{shot_name} has no track {path}")
        if len(rest) == 3:
            edit = Edit(["shots", shot_name, "tracks", key], None, remove=True)
            said = f"removed the track {path} from {shot_name}"
        else:
            t = _seconds(rest[3], "the time")
            left = [k for k in keys if not (isinstance(k, dict) and k.get("t") == t)]
            if len(left) == len(keys):
                raise UsageError(f"{path} has no key at {js_str(t)} s in {shot_name}")
            edit = (
                Edit(["shots", shot_name, "tracks", key], left)
                if left
                else Edit(["shots", shot_name, "tracks", key], None, remove=True)
            )
            said = f"removed the key at {js_str(t)} s on {path} in {shot_name}"
        write_edits(ctx, project, name, [edit], port, made_in, started, "shot", said)

    raise _usage(f'"{verb}" isn\'t something shot does')


def _units(raw: dict[str, Any]) -> str:
    units = raw.get("units")
    return units if isinstance(units, str) and units in LENGTH_UNITS else "m"


def _own_value(raw: dict[str, Any], checked: dict[str, Any] | None, path: str, scene: str) -> Any:
    """The scene's own value at path, for "move it, then key it": as written, else
    its default, a length in the file's units."""
    field = parse_path(path)
    got = get_at(raw, field)
    if got is not MISSING:
        return got
    if path in ("camera.at", "camera.target"):
        raise UsageError(f"{scene} has no {path}: its camera frames the scene by view and fit; give a value, set one with `geumul set {scene} {path}=[x,y,z]`, or key camera --from studio")  # fmt: skip
    if checked is None:
        raise UsageError(f"{scene} has errors, so it has no value at {path} to key; give one, or fix them (`geumul inspect {scene}`)")  # fmt: skip
    got = get_at(checked, field)
    if got is MISSING or got is None:
        raise UsageError(f"{path} isn't in {scene}; give the value to key")
    if field[-1] in ("at", "target") and isinstance(got, list):
        return [_from_metres(x, _units(raw)) for x in got]
    return got


def json_dumps(v: Any) -> str:
    import json

    return json.dumps(v, ensure_ascii=False)
