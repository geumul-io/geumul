# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""``geumul find <words>``: which project a scene or asset is in, and where its file is,
across the project list (#163). Run inside a project that isn't on the list, it looks
there too, and says so.

Every word has to match. A scene matches by its name; an asset by its name, its tags,
its metadata, or what it is (its ``meta.category``, or the size table's word for it in
its file name: scene/sizes.py), so ``find seat`` finds ``props/side-chair.glb``. A
model also says what it is, its size, how many scenes use it, and its picture, when the
studio has made one: what's needed to choose one to place."""

from __future__ import annotations

import os
import time
from pathlib import Path, PurePosixPath
from typing import Any

import typer

from geumul.cli_options import emits_json
from geumul.exceptions import UsageError
from geumul.home import project_root, read_registry
from geumul.output import OK, note, out, out_json, timing, warn

#: What scenes place, and so what find says more about.
MODELS = (
    ".glb",
    ".gltf",
    ".usd",
    ".usda",
    ".usdc",
    ".usdz",
    ".stl",
    ".obj",
    ".fbx",
    ".ply",
    ".dae",
)


def _category(path: str, meta: dict[str, str]) -> str | None:
    from geumul.scene.sizes import _guess, usual

    said = (meta.get("category") or "").strip().lower()
    if said:  # as geumul test reads it: the table's name for it, else what it says
        return said if usual(said) else (_guess(said) or said)
    return _guess(PurePosixPath(path).stem)


def _hit(word: str, name: str, tags: list[str], meta: dict[str, str], kind: str | None) -> bool:
    from geumul.scene.sizes import _guess

    if word in name.casefold() or any(word == t.casefold() for t in tags):
        return True
    if any(word in str(v).casefold() for v in meta.values()):
        return True
    return kind is not None and (word in kind or _guess(word) == kind)


def _uses(root: Path) -> dict[str, int]:
    """How many of the project's scenes place each file (by its path in the project)."""
    from geumul.scene.files import find_scenes, load_scene

    counts: dict[str, int] = {}
    for ref in find_scenes(root):
        try:
            loaded = load_scene(root, ref)
        except Exception:  # noqa: BLE001  a scene that doesn't read places nothing here
            continue
        placed = {
            os.path.relpath(f["file"], root).replace(os.sep, "/")
            for f in loaded.files
            if f.get("file")
        }
        for rel in placed:
            counts[rel] = counts.get(rel, 0) + 1
    return counts


def _model(root: Path, a: Any, kind: str | None, uses: dict[str, int]) -> dict[str, Any]:
    from geumul.assets.derived import thumb_path
    from geumul.scene.gltf import GltfError, read_gltf
    from geumul.scene.inspect import size_of

    size = None
    if a.path.lower().endswith((".glb", ".gltf")):
        try:
            size = [round(v, 4) for v in size_of(read_gltf(root / a.path))]
        except (GltfError, OSError, ValueError, KeyError):
            size = None
    h = (a.head or {}).get("hash")
    picture = thumb_path(root, h) if h else None
    return {
        "category": kind,
        "size": size,
        "uses": uses.get(a.path, 0),
        "picture": str(picture) if picture is not None and picture.is_file() else None,
    }


def _matches(root: Path, slug: str, listed: bool, words: list[str]) -> list[dict[str, Any]]:
    from geumul.assets.log import AssetLog, log_path
    from geumul.scene.files import find_scenes

    found: list[dict[str, Any]] = []
    for s in find_scenes(root):
        if all(w in s.name.casefold() for w in words):
            found.append(
                {
                    "project": slug,
                    "listed": listed,
                    "kind": "scene",
                    "name": s.name,
                    "path": s.rel,
                    "file": str(s.file),
                }
            )
    if log_path(root).exists():
        log = AssetLog(root)
        log.refresh()
        uses: dict[str, int] | None = None
        for a in log.in_use():
            name = a.path.rsplit("/", 1)[-1]
            is_model = a.path.lower().endswith(MODELS)
            kind = _category(a.path, a.meta or {}) if is_model else None
            if not all(_hit(w, name, a.tags, a.meta or {}, kind) for w in words):
                continue
            m: dict[str, Any] = {
                "project": slug,
                "listed": listed,
                "kind": "asset",
                "name": name,
                "path": a.path,
                "file": str(root / a.path),
            }
            if is_model:
                uses = _uses(root) if uses is None else uses
                m["model"] = _model(root, a, kind, uses)
            found.append(m)
    return found


#: How many of a source's models the text lists.
SHOWN = 10


def _about_online(o: dict[str, Any]) -> str:
    """An online model's line's end: what it is, the box it fits in, its license and who
    made it."""
    parts = [o["category"] or ""]
    if o["box"]:
        parts.append("in a " + " × ".join(f"{v:.3g}" for v in o["box"]) + " m box")
    parts.append(o["license"] + (f", {', '.join(o['authors'])}" if o["authors"] else ""))
    return "  · " + " · ".join(p for p in parts if p)


def _about(model: dict[str, Any]) -> str:
    """A model's line's end: what it is, its size, its use."""
    parts = [model["category"] or ""]
    if model["size"]:
        parts.append(" × ".join(f"{v:.3g}" for v in model["size"]) + " m")
    n = model["uses"]
    parts.append("in no scene" if not n else f"in {n} scene" + ("" if n == 1 else "s"))
    return "  · " + " · ".join(p for p in parts if p)


@emits_json()
def find(
    ctx: typer.Context,
    args: list[str] | None = typer.Argument(
        None, help="Words: part of a name, a tag, or what it is (chair, lamp)."
    ),
    online: bool = typer.Option(
        False, "--online", help="Poly Haven's models too (CC0): what's there to bring in."
    ),
) -> None:
    """Find a scene or asset in every project: its project and its file.

    Every word has to match: a name, a tag, its metadata, or what a model is (`find seat`
    finds chairs). A model also says what it is, its size and how many scenes use it.
    """
    started = time.perf_counter()
    words = [w.casefold() for a in args or [] for w in a.split()]
    if not words:
        raise UsageError(
            "find takes one name, or words for what you're after: `geumul find kitchen`,"
            " `geumul find wooden chair`"
        )
    projects = [p for p in read_registry() if Path(p["path"]).is_dir()]
    here = project_root(os.getcwd())
    unlisted = here is not None and all(Path(p["path"]) != here for p in projects)
    matches: list[dict[str, Any]] = []
    for p in projects:
        matches += _matches(Path(p["path"]), p["slug"], True, words)
    if unlisted and here is not None:
        from geumul.home import named_project

        named = named_project(here)
        matches += _matches(here, named["slug"] if named else here.name, False, words)
    found_online: list[dict[str, Any]] = []
    if online:
        from geumul.sources import polyhaven

        try:
            everything, old = polyhaven.models()
        except polyhaven.SourceError as e:
            warn(str(e))
        else:
            if old:
                note(old)
            found_online = polyhaven.search(words, everything)
    if (ctx.obj or {}).get("json"):
        out_json({"matches": matches, **({"online": found_online} if online else {})})
    else:
        for m in matches:
            mark = "" if m["listed"] else "  (this folder, not on the list)"
            about = _about(m["model"]) if "model" in m else ""
            out(f"{m['project']}  {m['kind']}  {m['path']}  {m['file']}{about}{mark}")
        for o in found_online[:SHOWN]:
            out(f"{o['source']}  model  {o['id']}  {o['page']}{_about_online(o)}")
        if len(found_online) > SHOWN:
            note(f"and {len(found_online) - SHOWN} more on Poly Haven (--json lists every one)")
    if not matches and not found_online:
        note(f'nothing found named like "{" ".join(args or []).strip()}"')
    said = f"{len(matches)} found"
    if online:
        said += f", {len(found_online)} on Poly Haven"
    timing("find", started, said)
    raise typer.Exit(OK)
