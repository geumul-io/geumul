# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""`geumul make <script>`: a model from a sculta script (github.com/wrong-nebula/sculta).

geumul runs sculta, a program of its own (setup/sculta.py), on the script; the
script and the model it makes are both added as versions, and the model's
version says which of the script's made it (``tool=sculta``,
``inputs=<script>@v<n>``). A script that fails adds nothing. ``--into`` puts the
model in a scene too, as an object whose source is the model's file, so the
scene shows each later version.
"""

from __future__ import annotations

import json
import os
import subprocess
import time
from pathlib import Path
from typing import Any

import typer

from geumul.cli_options import emits_json, in_project
from geumul.commands.assets import (
    META_OPTION,
    PORT_OPTION,
    THREAD_OPTION,
    _done,
    _meta,
    _record,
    thread_arg,
)
from geumul.exceptions import UsageError
from geumul.output import note, out_json, timing
from geumul.scene.edit import Edit, parse_assignment
from geumul.scene.normalize import FRONTS
from geumul.setup.sculta import find_sculta

#: A script that runs longer than this is stopped.
TIMEOUT_S = 300


class ScultaFailed(UsageError):
    """The script didn't make a model: sculta's own words say why."""

    def __init__(self, message: str) -> None:
        super().__init__(message, "fix the script and make again")


def _run_sculta(binary: str, script: Path, out: Path) -> dict[str, Any]:
    """sculta's answer for the script, its model written to ``out``; ScultaFailed if it fails."""
    cmd = [binary, "eval", "--scene", "--json", "--out", str(out), str(script)]
    try:
        r = subprocess.run(
            cmd, capture_output=True, text=True, timeout=TIMEOUT_S, cwd=script.parent
        )
    except subprocess.TimeoutExpired:
        raise ScultaFailed(
            f"sculta ran {script.name} for {TIMEOUT_S} s without finishing"
        ) from None
    except OSError as e:
        raise ScultaFailed(f"sculta didn't start: {e}") from None
    try:
        answer = json.loads(r.stdout)
    except ValueError:
        answer = None
    if not isinstance(answer, dict):
        said = (r.stderr or r.stdout).strip() or f"exit {r.returncode}"
        raise ScultaFailed(f"sculta couldn't run {script.name}: {said}")
    if r.returncode != 0 or answer.get("ok") is False:
        said = answer.get("error") or answer.get("text") or f"exit {r.returncode}"
        raise ScultaFailed(f"{script.name}: {said}")
    if not out.is_file():
        raise ScultaFailed(f"sculta ran {script.name} but wrote no model")
    return answer


def _measured(model: Path) -> dict[str, Any]:
    """The model's size in meters and its triangles, as geumul reads the file."""
    from geumul.scene.gltf import read_gltf

    d = read_gltf(model)
    lo, hi = d.get("min"), d.get("max")
    size = [round(h - lo_, 4) for lo_, h in zip(lo, hi, strict=True)] if lo and hi else None
    return {"size": size, "triangles": d.get("triangles")}


@in_project(folder=True)
@emits_json()
def make(
    ctx: typer.Context,
    script: str | None = typer.Argument(
        None, help="The sculta script, such as models/lamp.sculta."
    ),
    out: str | None = typer.Option(
        None, "--out", help="The model's file (.glb); default: the script's, as .glb."
    ),
    note_words: str | None = typer.Option(None, "--note", help="A note for the versions."),
    meta: list[str] | None = META_OPTION,
    normalize: bool = typer.Option(
        False,
        "--normalize",
        help="Put the model in meters, on its bottom center, facing +Z, before it's added.",
    ),
    front: str | None = typer.Option(
        None, "--front", help="With --normalize: where the model's front faces now: +x, -x or -z."
    ),
    into: str | None = typer.Option(None, "--into", help="A scene to put the model in, too."),
    as_name: str | None = typer.Option(
        None, "--as", help="With --into: the object's name; default: the model's file name."
    ),
    at: str | None = typer.Option(
        None, "--at", help='With --into: where it stands, such as [1,0,"2m"]; default: [0,0,0].'
    ),
    thread: str | None = THREAD_OPTION,
    port: str | None = PORT_OPTION,
    project: Path | None = None,
) -> None:
    """Make a model from a sculta script, and add the script and the model as versions.

    sculta (github.com/wrong-nebula/sculta) runs the script and writes the model; `geumul
    install --sculta` gets it. Run make again after editing the script, and both get a new
    version; the model's `meta` says which script version made it (tool=sculta,
    inputs=<script>@v<n>). A script that fails adds nothing, and the error is sculta's.

    Its result gives `script` and `model` (each as add lists it: id, v, path,
    result), `sculta` (version, ms, parts, instances, warnings), the model's `size` in
    meters and `triangles`, and with --into, `scene` (path, object, changes).
    """
    started = time.perf_counter()
    assert project is not None
    made_in = thread_arg(thread)
    if not script:
        raise UsageError("make needs a sculta script, such as `geumul make models/lamp.sculta`")
    src = Path(script).resolve()
    if not src.is_file():
        raise UsageError(f"{script} isn't a file")
    model = Path(out).resolve() if out else src.with_suffix(".glb")
    if model.suffix.lower() != ".glb":
        raise UsageError(f"--out {out} isn't a .glb; sculta's model is a GLB")
    if model == src:
        raise UsageError("--out is the script itself")
    for p in (src, model):
        if not p.is_relative_to(project.resolve()):
            raise UsageError(f"{p} isn't in this project ({project})")
    if front is not None and not normalize:
        raise UsageError("--front goes with --normalize")
    if front is not None and front.lower() not in FRONTS:
        raise UsageError(f"--front {front} isn't a side; give +x, -x, +z or -z")
    if (as_name or at) and not into:
        raise UsageError("--as and --at go with --into")
    name = as_name or model.stem
    scene_ref, scene_edit = (
        _scene_edit(project, into, name, model, _at(at)) if into else (None, None)
    )
    change = _meta(meta) or {}
    for k in ("tool", "inputs"):
        if k in change:
            raise UsageError(f"--meta {k} is make's own: it says sculta and the script's version")

    found = find_sculta()
    if found is None:
        raise UsageError(
            "make runs sculta, and none is on this machine",
            "`geumul install --sculta` downloads it, or put a sculta on PATH",
        )
    # Written beside the model and moved into place only once sculta succeeds:
    # a failed script leaves the last good model as it was.
    model.parent.mkdir(parents=True, exist_ok=True)
    tmp = model.with_name(f".{model.stem}.{os.getpid()}.making.glb")
    try:
        answer = _run_sculta(found.path, src, tmp)
        said: list[str] = []
        if normalize:
            from geumul.scene.gltf import GltfError
            from geumul.scene.normalize import normalize as normalize_model

            try:
                said = normalize_model(tmp, (front or "+z").lower())
            except (GltfError, OSError, ValueError) as e:
                raise UsageError(f"the model couldn't be normalized: {e}") from None
        tmp.replace(model)
    finally:
        tmp.unlink(missing_ok=True)

    def record(path: Path, words: str | None, meta_change: dict[str, Any] | None) -> dict[str, Any]:
        return _record([str(path)], words, [], meta_change, made_in, project, port)[0]

    script_asset = record(src, note_words, None)
    inputs = f"{Path(os.path.relpath(src, project.resolve())).as_posix()}@v{script_asset['v']}"
    words = "; ".join(w for w in (note_words, *(["normalized: " + "; ".join(said)] if said else [])) if w)  # fmt: skip
    model_asset = record(model, words or None, {**change, "tool": "sculta", "inputs": inputs})

    result: dict[str, Any] = {
        "script": script_asset,
        "model": model_asset,
        "sculta": {
            "version": found.version,
            "ms": round(answer.get("elapsed_ms") or 0),
            "parts": len(answer.get("parts") or {}),
            "instances": _instances(answer),
            "warnings": answer.get("warnings") or [],
        },
        **_measured(model),
    }
    if into:
        result["scene"] = _put_into(project, scene_ref, scene_edit, name, port, made_in)
    out_json(result)
    timing("make", started, f"{model_asset['path']} {model_asset['result']}")
    for w in result["sculta"]["warnings"]:
        note(f"sculta: {w}")
    _done()


def _instances(answer: dict[str, Any]) -> int:
    """How many copies sculta placed (inst()): its text's ``insts=N``, 0 when it has none."""
    import re

    m = re.search(r"\binsts=(\d+)", answer.get("text") or "")
    return int(m.group(1)) if m else 0


def _at(at: str | None) -> Any:
    """--at as set takes a value: JSON, with lengths such as "2m"."""
    if at is None:
        return [0, 0, 0]
    try:
        return parse_assignment(f"at={at}").value
    except ValueError as e:
        raise UsageError(f"--at {at}: {e}") from None


def _scene_edit(
    project: Path, scene: str, name: str, model: Path, at: Any
) -> tuple[Any, Edit | None]:
    """(the scene, the edit that puts the model in it, or None when it's there already).
    Asked before sculta runs, so a name the scene gives something else makes nothing."""
    from geumul.commands.scenes import _scene_arg
    from geumul.scene.files import load_scene

    ref = _scene_arg(project, scene, "make --into")
    source = Path(os.path.relpath(model, project.resolve())).as_posix()
    objects = (load_scene(project, ref).raw or {}).get("objects") or {}
    had = objects.get(name)
    if isinstance(had, dict):
        if had.get("source") == source:
            return ref, None
        raise UsageError(
            f"{ref.rel} already has a {name}, from {had.get('source') or 'a shape'}",
            f"--as names another object, or `geumul set {ref.name} objects.{name}.source={source}`",
        )
    return ref, Edit(["objects", name], {"source": source, "at": at})


def _put_into(
    project: Path,
    ref: Any,
    edit: Edit | None,
    name: str,
    port: str | None,
    made_in: dict[str, str] | None,
) -> dict[str, Any]:
    """The model as an object in the scene: added, or left as it is when it's there already."""
    from geumul.commands.scenes import apply_edits

    if edit is None:
        return {"path": str(ref.file), "object": name, "changes": [], "warnings": []}
    ref, changes, warnings, notes = apply_edits(project, ref, [edit], port, made_in)
    for n in notes:
        note(n)
    return {"path": str(ref.file), "object": name, "changes": changes, "warnings": warnings}
