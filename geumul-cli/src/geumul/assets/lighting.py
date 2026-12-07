# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""How a model on its own is lit: in the viewer, its thumbnail and strip,
Render a sheet and `geumul render <model>`. A lighting setup is a scene's
``lights``, ``environment`` and ``look``, read by the scene's own checks.

Every model is lit by DEFAULT until it has lighting of its own:

    .geumul/lighting/<asset id>.json    the whole setup, committed with the project

It's the asset's, not a version's: every version is lit by it, old ones too.
Deleting the file goes back to the default. Inside a scene, a model is lit by
the scene, never by its own lighting.

A model's pictures carry a fingerprint of its lighting in their names
(derived.py), so new lighting means new pictures, drawn when asked for.
"""

from __future__ import annotations

import hashlib
import json
import os
import secrets
from pathlib import Path
from typing import Any

from geumul.assets.objects import geumul_dir
from geumul.exceptions import UsageError
from geumul.scene.validate import check_scene

#: The three blocks of a scene that light it.
BLOCKS = ("lights", "environment", "look")

#: How a model is lit until it has its own. web/src/scene/lighting-default.json
#: is the same setup (tests/test_lighting.py checks the two match): a key light
#: with its shadow, a low rim light from behind so a dark model still shows on
#: a dark card, and the studio environment, kept weak: it lights every side
#: alike, so at full strength a white wall's faces all came out the same white.
DEFAULT: dict[str, Any] = {
    "lights": {
        "key": {"type": "directional", "intensity": 1.6, "direction": [-0.5, -1, -0.6], "shadow": True},
        "rim": {"type": "directional", "intensity": 1, "direction": [0.55, -0.3, 0.78]},
    },
    "environment": {"hdri": "studio", "intensity": 0.35, "rotate": 0},
    "look": {"toneMapping": "pbr-neutral", "exposure": 0},
}  # fmt: skip


class LightingError(UsageError):
    pass


def lighting_dir(root: Path) -> Path:
    return geumul_dir(root) / "lighting"


def lighting_path(root: Path, asset_id: str) -> Path:
    return lighting_dir(root) / f"{asset_id}.json"


def fingerprint(setup: dict[str, Any]) -> str:
    """12 hex characters that change when the setup does: part of a model's pictures' names."""
    text = json.dumps({k: setup.get(k) for k in BLOCKS}, sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(text.encode("utf-8")).hexdigest()[:12]


def check_lighting(setup: Any) -> list[str]:
    """What's wrong with a setup, in the scene checker's words ("lights.key.intensity: …"); none when it's fine."""
    if not isinstance(setup, dict):
        return ["lighting is a JSON object with lights, environment and look"]
    extra = [k for k in setup if k not in BLOCKS]
    if extra:
        return [f"{extra[0]}: lighting has lights, environment and look only"]
    raw = {"geumul": 1, "units": "m", "objects": {}, **{k: setup[k] for k in BLOCKS if k in setup}}
    read = check_scene(raw, lambda _p: True)
    out = []
    for p in read.problems:
        if p["level"] != "error":
            continue
        out.append(f"{p['path']}: {p['message']}" if p.get("path") else p["message"])
    return out


def read_lighting(root: Path, asset_id: str) -> tuple[dict[str, Any] | None, str | None]:
    """A model's own lighting as saved, or None for the default; and what's wrong
    with the file, when it can't be used (the model is then lit by the default)."""
    file = lighting_path(root, asset_id)
    try:
        text = file.read_text(encoding="utf-8")
    except FileNotFoundError:
        return None, None
    except OSError as e:
        return None, f"{_rel(root, file)}: {e}"
    try:
        setup = json.loads(text)
    except ValueError as e:
        return None, f"{_rel(root, file)} isn't JSON: {e}"
    problems = check_lighting(setup)
    if problems:
        return None, f"{_rel(root, file)}: {problems[0]}"
    return {k: setup[k] for k in BLOCKS if k in setup}, None


def lit_by(root: Path, asset_id: str | None) -> tuple[dict[str, Any], str | None]:
    """The setup a model is lit by, and its fingerprint: None for the default."""
    if asset_id:
        own, _err = read_lighting(root, asset_id)
        if own is not None:
            return own, fingerprint(own)
    return DEFAULT, None


def file_lighting(root: Path, file: Path) -> tuple[dict[str, Any] | None, str | None]:
    """The own lighting of the model at ``file`` (an asset's working file), or None;
    and what's wrong with its lighting file, if it can't be used."""
    from geumul.assets.log import AssetLog

    rel = "/".join(Path(os.path.relpath(file, root)).parts)
    log = AssetLog(root)
    log.refresh()
    a = log.at_path(rel)
    if not a or a.removed:
        return None, None
    return read_lighting(root, a.id)


def write_lighting(store: Any, asset_id: str, setup: dict[str, Any] | None) -> str | None:
    """Saves a model's own lighting (None goes back to the default) and deletes
    its pictures drawn with the lighting it had. Returns the new fingerprint."""
    root = Path(store.root)
    if setup is not None:
        problems = check_lighting(setup)
        if problems:
            raise LightingError(problems[0])
        setup = {k: setup[k] for k in BLOCKS if k in setup}
    was, _err = read_lighting(root, asset_id)
    file = lighting_path(root, asset_id)
    if setup is None:
        file.unlink(missing_ok=True)
    else:
        file.parent.mkdir(parents=True, exist_ok=True)
        tmp = file.with_name(f"{file.name}.{os.getpid()}.{secrets.token_hex(3)}.tmp")
        try:
            tmp.write_text(json.dumps(setup, indent=2) + "\n", encoding="utf-8")
            tmp.replace(file)
        except BaseException:
            tmp.unlink(missing_ok=True)
            raise
    now = fingerprint(setup) if setup is not None else None
    if was is not None and fingerprint(was) != now:
        forget_pictures(store, asset_id, fingerprint(was))
    return now


def forget_pictures(store: Any, asset_id: str, fp: str) -> None:
    """Deletes a model's pictures drawn with lighting ``fp``: its own versions'
    only, and only when no other asset with the same bytes is lit the same way."""
    from geumul.assets.derived import ROBOT, strip_path, thumb_path

    root = Path(store.root)
    others = [a for a in store.log.in_use() if a.id != asset_id]
    for v in store.log.versions(asset_id):
        h = v["hash"]
        shared = any(
            any(x["hash"] == h for x in store.log.versions(a.id)) and lit_by(root, a.id)[1] == fp
            for a in others
        )
        if shared:
            continue
        for f in (thumb_path(root, h, fp), strip_path(root, h, fp)):
            f.unlink(missing_ok=True)
    # a robot's picture is named by its picture key (server/assets.py robot_look), not a version's hash
    a = store.log.get(asset_id)
    if a and ROBOT.search(a.path):
        from geumul.server.assets import robot_look

        row = next((r for r in store.listing() if r["id"] == asset_id), None)
        look = robot_look(root, row) if row else None
        if look:
            thumb_path(root, look, fp).unlink(missing_ok=True)


def set_values(setup: dict[str, Any], assignments: list[str]) -> dict[str, Any]:
    """``key.intensity=2``, ``environment.rotate=90``, ``look.exposure=0.5``:
    a first word that isn't environment or look names a light. A value is read
    as JSON when it is JSON (2, true, [0, -1, 0]), else as text; ``null`` takes
    the field off (``rim=null`` takes the light away)."""
    out = json.loads(json.dumps(setup))
    for a in assignments:
        name, eq, value = a.partition("=")
        parts = [p for p in name.strip().split(".") if p]
        if not eq or not parts:
            raise LightingError(f'"{a}" isn\'t name=value; e.g. key.intensity=2')
        path = parts if parts[0] in ("environment", "look", "lights") else ["lights", *parts]
        if len(path) < 2:
            raise LightingError(f'"{a}": say which field, e.g. {path[0]}.intensity=1')
        try:
            v = json.loads(value)
        except ValueError:
            v = value
        at = out
        for p in path[:-1]:
            nxt = at.get(p)
            if not isinstance(nxt, dict):
                if v is None:
                    break
                nxt = at[p] = {}
            at = nxt
        else:
            if v is None:
                at.pop(path[-1], None)
            else:
                at[path[-1]] = v
    return out


def lighting_scene_blocks(setup: dict[str, Any]) -> dict[str, Any]:
    """The setup as a scene's three blocks, for a scene file (Make a scene from it)."""
    return {k: json.loads(json.dumps(setup[k])) for k in BLOCKS if k in setup}


def _rel(root: Path, file: Path) -> str:
    return "/".join(Path(os.path.relpath(file, root)).parts)
