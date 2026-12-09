# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""The asset commands: add, assets, versions, ref, restore, tag, untag, mv, rm,
gc. Ported from src/cli/asset-commands.ts: the same arguments, output, messages
and exit codes, so the parity suite (parity/run.py) reads them the same.

Writes go to a running geumul server, or run here under .geumul/assets.lock
when there's none to send them to (server/client.py). Reads (assets, versions,
ref) read the log here: reading needs no writer.
"""

from __future__ import annotations

import glob
import os
import re
import time
from collections.abc import Callable
from pathlib import Path
from typing import Any, NoReturn

import typer

from geumul import cli_options, output, remote
from geumul.assets.derived import is_model, model_stats
from geumul.assets.ops import perform
from geumul.assets.ref import parse_ref, token_of
from geumul.assets.store import MERGING, AssetStore
from geumul.caller import writes_as
from geumul.cli_options import emits_json, in_project
from geumul.config import GeumulConfig
from geumul.exceptions import GeumulError, UsageError
from geumul.home import listed_project, named_project, worktree_of
from geumul.js import js_round, to_fixed
from geumul.linked import read_link
from geumul.output import OK, note, out, out_json, timing, warn
from geumul.scene.normalize import FRONTS
from geumul.server.base import encode_uri_component
from geumul.server.client import call, choose_server, port_from, write_locally

#: What a folder or a glob adds by default: models, images and textures, video.
#: `.bin` is here because a .gltf's buffers live in one.
ASSET_FILE = re.compile(
    r"\.(glb|gltf|urdf|bin|obj|mtl|fbx|stl|usdz|usd|usda|usdc|blend|png|jpe?g|webp|avif|gif|exr|hdr|tga|tiff?|ktx2|dds|mp4|mov|webm|m4v)$",
    re.I,
)

ASSET_HELP = "An <asset> is its path, its id (a_7k2p9qxm) or its link (geumul:shelf/7k2p9qxm@v3, or the older geumul:7k2p9qxm)."


def size_text(n: float) -> str:
    if n >= 1e9:
        return f"{to_fixed(n / 1e9, 1)} GB"
    if n >= 1e6:
        return f"{to_fixed(n / 1e6, 1)} MB"
    if n >= 1e3:
        return f"{int(js_round(n / 1e3))} KB"
    return f"{n} B"


def count(n: int, one: str, many: str | None = None) -> str:
    return f"{n} {one if n == 1 else (many or one + 's')}"


def _who(root: Path) -> str:
    return str(writes_as(GeumulConfig.load(root)).value)


#: The server's note on the last write (a private server, say), said after the timing line.
_NOTES: list[str] = []
PORT_OPTION = typer.Option(None, "--port", hidden=True, help="The Geumul server's port.")
META_OPTION = typer.Option(
    None, "--meta", help="Metadata, as key=value (again for more). key= takes a key off."
)
THREAD_OPTION = typer.Option(
    None,
    "--thread",
    help="The Mycelium task this is for, by its board key (work/…), or channel. GEUMUL_THREAD sets it too.",
)


def _meta(pairs: list[str] | None) -> dict[str, str | None] | None:
    """--meta key=value pairs, as a change; key= takes the key off."""
    if not pairs:
        return None
    out: dict[str, str | None] = {}
    for pair in pairs:
        k, eq, v = pair.partition("=")
        if not eq or not k:
            raise UsageError(f'"{pair}" isn\'t key=value, such as license=CC-BY-4.0')
        out[k.strip()] = v if v != "" else None
    return out


def thread_arg(task: str | None) -> dict[str, str] | None:
    """The thread a version is made in: the room is Mycelium's (MYCELIUM_ROOM_ID), the task is given."""
    task = task or os.environ.get("GEUMUL_THREAD") or None
    if not task:
        return None
    room = os.environ.get("MYCELIUM_ROOM_ID")
    if not room:
        raise UsageError(
            "--thread needs a room: set MYCELIUM_ROOM_ID, as Mycelium does for its agents"
        )
    return {"room": room, **({} if task == "channel" else {"task": task})}


def _store(root: Path, merge_note: bool = True) -> AssetStore:
    """The project's assets, saying so when git stopped merging their log."""
    store = AssetStore(root)
    if merge_note and store.log.merging:
        warn(MERGING)
    return store


def _wrote_to(root: Path) -> str:
    """Which project, and which folder, a write's records went to (#201): with worktrees and
    subfolders, which one is meant isn't always plain."""
    main = worktree_of(root)
    if main:
        return f"records written to {root}, a worktree of {main['slug']}"
    listed = listed_project(root)
    if listed:
        return f"records written to {root}, the project {listed['slug']}"
    return f"records written to {root}, a project that isn't on the project list"


#: The writes that say where their records went: those that make or move assets.
SAYS_WHERE = ("add", "mv", "meta")


def _write(
    op: str, body: dict[str, Any], root: Path, port: str | None = None, merge_note: bool = True
) -> Any:
    """A write: through the geumul server, its one writer, when one can be had;
    else here, under the assets lock. Once written, add, mv and meta say where."""
    result = _write_once(op, body, root, port, merge_note)
    if op in SAYS_WHERE:
        _NOTES.append(_wrote_to(root))
    return result


def _write_once(
    op: str, body: dict[str, Any], root: Path, port: str | None, merge_note: bool
) -> Any:
    by = _who(root)
    if not write_locally():
        proj = listed_project(root)
        chosen = None
        try:
            if proj:
                chosen = choose_server(port_from(port))
        except UsageError as e:
            warn(f"{e}; writing here instead")
        if chosen and proj:
            status, answer = call(
                chosen.port,
                f"/api/projects/{encode_uri_component(proj['slug'])}/assets/{op}",
                {**body, "by": by},
            )
            if status == 200:
                if chosen.note:
                    _NOTES.append(chosen.note)
                return answer
            if status in (400, 422):
                raise UsageError(answer.get("error") or f"the Geumul server refused it ({status})")
            raise GeumulError(f"the Geumul server answered {status}: {answer.get('error') or ''}")
    result, _ids = perform(_store(root, merge_note), op, body, by)
    return result


def _done() -> NoReturn:
    for n in dict.fromkeys(_NOTES):  # once each: add --normalize writes twice
        note(n)
    _NOTES.clear()
    raise typer.Exit(OK)


def _asset_arg(arg: str | None, command: str) -> str:
    """An asset named on the command line: its id or token as it is, or its path made absolute."""
    if not arg:
        raise UsageError(f"{command} needs an asset: its id (a_…) or its path")
    return arg if parse_ref(arg) else os.path.abspath(arg)


def expand_files(
    args: list[str], cwd: Path, *, all_files: bool = False
) -> tuple[list[str], list[str]]:
    """Files, folders (everything in them, but hidden things and node_modules) and
    globs, as absolute paths. From folders and globs, only asset files unless
    ``all_files``; the rest are in the second list."""
    found: list[str] = []
    skipped: list[str] = []

    def take(p: str) -> None:
        (found if all_files or ASSET_FILE.search(p) else skipped).append(p)

    def walk(d: str) -> None:
        for e in sorted(os.scandir(d), key=lambda e: e.name):
            if e.name.startswith(".") or e.name == "node_modules":
                continue
            if e.is_dir(follow_symlinks=False):
                walk(e.path)
            elif e.is_file(follow_symlinks=False):
                take(e.path)

    for a in args:
        if re.search(r"[*?[{]", a):
            hits = sorted(
                os.path.abspath(os.path.join(cwd, p))
                for p in glob.glob(a, root_dir=cwd, recursive=True)
            )
            if not hits:
                raise UsageError(f"nothing matches {a}")
            for h in hits:
                walk(h) if os.path.isdir(h) else take(h)
            continue
        p = os.path.abspath(os.path.join(cwd, a))
        if not os.path.exists(p):
            raise UsageError(f"no such file {a}")
        if os.path.isdir(p):
            walk(p)
        else:
            found.append(p)  # named outright: always
    files = list(dict.fromkeys(found))
    return files, [s for s in dict.fromkeys(skipped) if s not in files]


@in_project(folder=True)
@emits_json()
def sync(
    ctx: typer.Context,
    dry_run: bool = typer.Option(
        False, "--dry-run", help="Say what would change, and change nothing."
    ),
    port: str | None = PORT_OPTION,
    project: Path | None = None,
) -> None:
    """Make a new version of every asset whose file changed outside geumul, by a pull or by hand.

    A version from a commit says the commit and its author. If git stopped a
    merge on .geumul/assets.jsonl, sync takes both sides; then `git add` the log
    and finish the merge. Prints one line per changed asset, then the files that
    are gone (sync removes nothing).
    """
    started = time.perf_counter()
    if remote.ACTIVE:
        raise UsageError("sync runs in a project on this machine")
    assert project is not None
    result = _write("sync", {"dryRun": dry_run}, project, port=port, merge_note=False)
    changed, missing = result["changed"], result["missing"]
    if ctx.obj.get("json"):
        out_json(result)
    else:
        if result["merged"]:
            out(
                ".geumul/assets.jsonl  took both sides of the merge"
                if not dry_run
                else ".geumul/assets.jsonl  would take both sides of the merge"
            )
        for c in changed:
            g = c.get("git")
            came = f", from {g['commit'][:7]} by {g['author']}" if g else ""
            out(
                f"{c['id']}  v{c['v']}  {c['path']}  {'would be a ' if dry_run else ''}new version{came}"
            )
        for m in missing:
            out(f"{m['id']}  {m['path']}  isn't on disk")
    parts = [
        ("would take" if dry_run else "took") + " both sides of the log's merge"
        if result["merged"]
        else "",
        ("would make " if dry_run else "") + count(len(changed), "new version") if changed else "",
        f"{len(missing)} missing" if missing else "",
    ]
    timing("sync", started, ", ".join(p for p in parts if p) or "nothing changed")
    if result["merged"] and not dry_run:
        note("next: git add .geumul/assets.jsonl, then finish the merge")
    _done()


@in_project(folder=True)
@emits_json()
def add(
    ctx: typer.Context,
    files: list[str] | None = typer.Argument(None, help="Files, folders or globs."),
    note: str | None = typer.Option(None, "--note", help="A note for the version."),
    tag: list[str] | None = typer.Option(None, "--tag", help="A tag (again for more)."),
    all_files: bool = typer.Option(
        False, "--all", help="From folders and globs, every file, not only asset files."
    ),
    meta: list[str] | None = META_OPTION,
    normalize: bool = typer.Option(
        False,
        "--normalize",
        help="Models (.glb, .gltf): then put them in meters, on their bottom center, facing +Z,"
        " as a new version.",
    ),
    front: str | None = typer.Option(
        None, "--front", help="With --normalize: where the model's front faces now: +x, -x or -z."
    ),
    thread: str | None = THREAD_OPTION,
    port: str | None = PORT_OPTION,
    project: Path | None = None,
) -> None:
    """Add files as assets, or as new versions. A new version starts with its parent's metadata.

    Prints one line per file. With --normalize, a model is added as it is, then as it
    should be: in meters, standing on its bottom center, facing +Z.
    """
    started = time.perf_counter()
    change, made_in = _meta(meta), thread_arg(thread)
    if not files:
        raise UsageError("add needs files, folders or globs, such as `geumul add models/`")
    if front is not None and not normalize:
        raise UsageError("--front goes with --normalize")
    if front is not None and front.lower() not in FRONTS:
        raise UsageError(f"--front {front} isn't a side; give +x, -x, +z or -z")
    found, skipped = expand_files(files, Path.cwd(), all_files=all_files)
    if skipped:
        output.note(f"skipped {count(len(skipped), 'non-asset file')}; --all to include")
    if not found:
        raise UsageError(
            f"no asset files in {' '.join(files)}; --all adds the others"
            if skipped
            else f"no files in {' '.join(files)}"
        )

    def record(paths: list[str], words: str | None) -> list[dict[str, Any]]:
        return _record(paths, words, tag or [], change, made_in, project, port)

    assets = record(found, note)
    if normalize:
        assets += _normalized(found, (front or "+z").lower(), note, record)
    if ctx.obj.get("json"):
        out_json({"assets": assets})
    else:
        words = {
            "same": "unchanged",
            "version": "new version",
            "readded": "added again",
            "added": "added",
        }
        for a in assets:
            out(f"{a['id']}  v{a['v']}  {a['path']}  {words[a['result']]}")

    def n(r: str) -> int:
        return sum(1 for a in assets if a["result"] == r)

    parts = [
        f"{n('added') + n('readded')} added" if n("added") + n("readded") else "",
        count(n("version"), "new version") if n("version") else "",
        f"{n('same')} unchanged" if n("same") else "",
    ]
    timing("add", started, ", ".join(p for p in parts if p))
    _done()


def _record(
    paths: list[str],
    words: str | None,
    tags: list[str],
    change: dict[str, Any] | None,
    made_in: dict[str, str] | None,
    project: Path | None,
    port: str | None,
) -> list[dict[str, Any]]:
    """Files added as assets, or as new versions: on the remote, or here, as add does."""
    if remote.ACTIVE:
        c = remote.client()
        here = project or Path.cwd()
        return [
            a
            for f in paths
            for a in c.upload(f, remote.upload_path(f, here), words, tags, change, made_in)[
                "assets"
            ]
        ]
    assert project is not None
    body: dict[str, Any] = {"files": paths, "note": words, "tags": tags}
    if change:
        body["meta"] = change
    if made_in:
        body["thread"] = made_in
    return _write("add", body, project, port=port)["assets"]


def _normalized(
    found: list[str],
    front: str,
    note: str | None,
    record: Callable[[list[str], str | None], list[dict[str, Any]]],
) -> list[dict[str, Any]]:
    """add --normalize: each model, once added as it was, normalized in its file and added
    again, its note saying what changed (scene/normalize.py)."""
    from geumul.scene.gltf import GltfError
    from geumul.scene.normalize import normalize as normalize_model

    made: list[dict[str, Any]] = []
    for f in found:
        rel = os.path.relpath(f)
        if not f.lower().endswith((".glb", ".gltf")):
            warn(
                f"{rel} isn't normalized: --normalize works on .glb and .gltf;"
                f" run `geumul toolkit convert {rel}` first"
            )
            continue
        try:
            said = normalize_model(Path(f), front)
        except (GltfError, OSError, ValueError) as e:
            raise UsageError(f"{rel} couldn't be normalized: {e}") from None
        if not said:
            _NOTES.append(f"{rel} was already normalized")
            continue
        for line in said:
            _NOTES.append(f"{rel}: {line}")
        words = "normalized: " + "; ".join(said)
        made += record([f], f"{note}; {words}" if note else words)
    return made


def _asset_line(r: dict[str, Any]) -> str:
    disk = (
        "  changed on disk"
        if r["disk"] == "changed"
        else "  missing on disk"
        if r["disk"] == "missing"
        else ""
    )
    tags = "  " + " ".join(f"#{t}" for t in r["tags"]) if r["tags"] else ""
    clips = (r["stats"] or {}).get("clips") or []
    clip_text = (
        f"  {count(len(clips), 'clip')}: {', '.join(c['name'] for c in clips)}" if clips else ""
    )
    return f"{r['id']}  v{r['head']['v']}  {r['path']}  {size_text(r['head']['size'])}{clip_text}{tags}{disk}"


@in_project(folder=True)
@emits_json()
def assets(
    ctx: typer.Context,
    query: list[str] | None = typer.Argument(None, help="Matches paths and clip names."),
    tag: list[str] | None = typer.Option(
        None, "--tag", help="Only assets with this tag (again for more)."
    ),
    format: str | None = typer.Option(None, "--format", help="Only this extension, such as glb."),  # noqa: A002
    animated: bool = typer.Option(False, "--animated", help="Only models with animation clips."),
    static: bool = typer.Option(False, "--static", help="Only models without."),
    port: str | None = PORT_OPTION,
    project: Path | None = None,
) -> None:
    """List the assets.

    Prints one line per asset: id, version, path, size, clips, tags, and
    "changed on disk" or "missing on disk".
    """
    started = time.perf_counter()
    if animated and static:
        raise UsageError("--animated and --static don't go together")
    if query and len(query) > 1:
        raise UsageError(f'assets takes one query, got "{" ".join(query)}"; quote it')
    if remote.ACTIVE:
        rows = remote.client().assets(
            query[0] if query else None,
            tag or [],
            format,
            True if animated else False if static else None,
        )
    else:
        assert project is not None
        rows = _store(project).listing(
            query=query[0] if query else None,
            tags=tag or [],
            format=format,
            animated=True if animated else False if static else None,
        )
    if ctx.obj.get("json"):
        out_json({"assets": rows})
    else:
        for r in rows:
            out(_asset_line(r))
    changed = sum(1 for r in rows if r["disk"] == "changed")
    missing = sum(1 for r in rows if r["disk"] == "missing")
    timing(
        "assets",
        started,
        count(len(rows), "asset"),
        *([f"{changed} changed on disk"] if changed else []),
        *([f"{missing} missing"] if missing else []),
    )
    _done()


def _version_line(v: dict[str, Any]) -> str:
    when = v["at"].replace("T", " ", 1)[:16]
    g = v.get("git")
    came = (
        f"  restored from {v['from']}"
        if v.get("from") and v["from"] != "disk"
        else f"  from {g['commit'][:7]} by {g['author']}"
        if g
        else ""
    )
    said = f'  "{v["note"]}"' if v.get("note") else ""
    away = "" if v["present"] else "  bytes not on this machine"
    t = v.get("thread")
    made_in = (
        f"  in {t['room']}/{t['task']}" if t and t.get("task") else f"  in {t['room']}" if t else ""
    )
    return f"v{v['v']}  {when}  {v['by']}  {size_text(v['size'])}  {v['hash'][:12]}{came}{said}{made_in}{away}"


def _scene_named(project: Path, arg: str | None) -> Any:
    """The scene ``arg`` names (its name, or its file), when it names one rather than a
    model: a scene's versions are its saves (scene/versions.py), not files in the store."""
    from geumul.scene.files import is_scene_file, resolve_scene

    if not arg or parse_ref(arg) or (os.path.exists(arg) and not is_scene_file(arg)):
        return None
    return resolve_scene(project, arg, Path.cwd())


def _scene_version_line(v: dict[str, Any]) -> str:
    when = (v.get("at") or "").replace("T", " ", 1)[:16]
    n = v["changes"]
    if v.get("original"):
        return f"v{v['v']}  the file before its first change in Geumul"
    what = "made" if v.get("made") else f"{n} {'change' if n == 1 else 'changes'}"
    came = (
        "  changed outside Geumul"
        if v.get("from") == "disk"
        else f"  restored from {v['from']}"
        if v.get("from")
        else ""
    )
    if v.get("undoes"):
        came += f"  undoes {v['undoes']}"
    said = f'  "{v["note"]}"' if v.get("note") else ""
    t = v.get("thread")
    made_in = (
        f"  in {t['room']}/{t['task']}" if t and t.get("task") else f"  in {t['room']}" if t else ""
    )
    return f"v{v['v']}  {when}  {v['by']}  {what}{came}{said}{made_in}"


@in_project(folder=True)
@emits_json()
def versions(
    ctx: typer.Context,
    asset: list[str] | None = typer.Argument(None, help="The asset: a model, or a scene."),
    port: str | None = PORT_OPTION,
    project: Path | None = None,
) -> None:
    """List an asset's versions.

    Oldest first. A scene's versions are its saves: each `set`, studio edit, shot key
    or restore is one.
    """
    started = time.perf_counter()
    scene = (
        None
        if remote.ACTIVE or project is None
        else _scene_named(project, asset[0] if asset else None)
    )
    if scene is not None:
        from geumul.scene.files import log_outside, read_lines
        from geumul.scene.versions import versions as scene_versions

        assert project is not None
        log_outside(project, scene)  # an edit made outside geumul since is a version too
        rows = scene_versions(read_lines(project, scene))
        if ctx.obj.get("json"):
            out_json({"scene": {"name": scene.name, "path": scene.rel}, "versions": rows})
        else:
            for v in rows:
                out(_scene_version_line(v))
            if len(rows) == 1 and rows[0].get("original"):
                out("No changes yet: v1 is the file as it is.")
        timing("versions", started, scene.rel, count(len(rows), "version"))
        _done()
    if remote.ACTIVE:
        if not asset:
            raise UsageError("versions needs an asset: its id (a_…) or its path")
        got = remote.client().versions(asset[0])
        a_json, rows = got["asset"], got["versions"]
        a_path = a_json["path"]
    else:
        assert project is not None
        a, rows = _store(project).versions(_asset_arg(asset[0] if asset else None, "versions"))
        a_json, a_path = a.as_json(), a.path
    if ctx.obj.get("json"):
        out_json({"asset": a_json, "versions": rows})
    else:
        for v in rows:
            out(_version_line(v))
    away = sum(1 for v in rows if not v["present"])
    timing(
        "versions",
        started,
        a_path,
        count(len(rows), "version"),
        *([f"{away} not on this machine"] if away else []),
    )
    _done()


@in_project(folder=True)
@emits_json()
def ref(
    ctx: typer.Context,
    asset: list[str] | None = typer.Argument(None, help="The asset."),
    version: bool = typer.Option(
        False,
        "--version",
        help="Name a version: the newest, or the one given (v3, or the start of its hash).",
    ),
    url: bool = typer.Option(
        False, "--url", help="A link to the version, from [server] public_url."
    ),
    port: str | None = PORT_OPTION,
    project: Path | None = None,
) -> None:
    """Print the link to an asset, for a Mycelium message, or read one.

    Such as geumul:shelf/7k2p9qxm, or geumul:shelf/7k2p9qxm@3fa9c1d2 with
    --version. Given a link, a message's id, or the context block a message
    carries (the ↳ line, in older ones), prints what it names instead: the link
    first, then a fact a line (the model and its version, who made it and when, a
    newer one, size, tags, meta, the thread; or the scene, its objects and
    changes) and the view the message saw.
    """
    started = time.perf_counter()
    if not version and not url and (line := read_link(" ".join(asset or []))):
        from geumul.linked import answer, describe, lines, locate

        assert project is not None
        d = describe(locate(line, project))
        if ctx.obj.get("json"):
            out_json(answer(d, line))
        else:
            for text in lines(d, line, time.time() * 1000):
                out(text)
        timing("ref", started, d["path"])
        _done()
    if remote.ACTIVE:
        raise UsageError(
            "over --remote, ref reads a link (geumul:…, a message's id or its context block); "
            "`versions <asset>` lists an asset's versions there"
        )
    given = cli_options.optional_value("--version", r"v?\d+|[0-9a-f]{8,64}") if version else None
    args = list(asset or [])
    if given is not None and given in args:
        args.remove(given)
    if len(args) != 1:
        raise UsageError("ref takes one asset: its path, id or link")
    asset = args
    assert project is not None
    store = _store(project)
    a = store.resolve(_asset_arg(asset[0], "ref"))
    named = parse_ref(asset[0])
    row = None
    if version:
        row = store.pick(a, given) if given is not None else a.head
    elif named and (named.v is not None or named.sha):
        row = store.pick(a, f"v{named.v}" if named.v is not None else str(named.sha))
    v = row["v"] if row else None
    link = None
    entry = named_project(project)
    if url:
        if not entry:
            raise UsageError(
                f"{project} isn't a project (no git repository or .geumul folder), so it has no link"
            )
        base = GeumulConfig.load(project).value("server.public_url")
        link = f"{base}/api/projects/{_uri(entry['slug'])}/assets/{a.id}/v/{v if v is not None else a.head['v']}"
    answer: dict[str, Any] = {
        "token": token_of(a.id, entry["slug"] if entry else None, row["hash"] if row else None),
        "id": a.id,
        "path": a.path,
    }
    if v is not None:
        answer["v"] = v
    if link:
        answer["url"] = link
    if ctx.obj.get("json"):
        out_json(answer)
    else:
        out(link or answer["token"])
    timing("ref", started, a.path)
    _done()


def _uri(s: str) -> str:
    """encodeURIComponent."""
    from urllib.parse import quote

    return quote(s, safe="-_.!~*'()")


def _restore_scene(
    ctx: typer.Context,
    args: list[str],
    note: str | None,
    thread: str | None,
    port: str | None,
    project: Path | None,
    started: float,
) -> bool:
    """`restore` for a scene (scene/versions.py); False when ``args`` don't name one."""
    from geumul.commands.scenes import write_edits
    from geumul.scene.versions import restore_edits, said_of

    if not args or len(args) > 2:
        return False
    m = re.fullmatch(r"(.+)@v(\d+)", args[0])
    name, v = (m[1], m[2]) if m else (args[0], args[1] if len(args) == 2 else None)
    if parse_ref(name):
        return False
    if remote.ACTIVE:
        c = remote.client()
        try:
            got = c.read(name)
        except GeumulError:
            return False  # not a scene there: an asset
        raw, lines, rel = got.get("raw"), c.changes(name).get("changes") or [], got.get("file")
    else:
        assert project is not None
        ref = _scene_named(project, name)
        if ref is None:
            return False
        from geumul.scene.files import load_scene, log_outside, read_log

        log_outside(project, ref)  # so the log can rebuild across an edit made outside geumul
        name, rel = ref.name, ref.rel
        raw, lines = load_scene(project, ref).raw, read_log(project, ref)
    if v is None or not re.fullmatch(r"v?\d+", v):
        raise UsageError(
            f"restore needs the version too, such as `geumul restore {name} v3` (`geumul versions {name}` lists them)"
        )
    n = int(v.lstrip("v"))
    try:
        edits = restore_edits(raw, lines, n)
    except ValueError as e:
        raise GeumulError(f"{rel or name}: {e}") from None
    if not edits:
        out(str(rel or name))
        timing("restore", started, f"already as at v{n}", str(rel or name))
        _done()
    said = {"restored": f"v{n}", **said_of({"note": note})}
    write_edits(
        ctx, project, name, edits, port, thread_arg(thread), started, "restore", f"to v{n}", said
    )
    return True


@in_project(folder=True)
@emits_json()
def restore(
    ctx: typer.Context,
    args: list[str] | None = typer.Argument(
        None,
        help="The asset, then the version (v3, or the start of its hash), unless its link names one.",
    ),
    note: str | None = typer.Option(None, "--note", help="A note for the new version."),
    force: bool = typer.Option(
        False, "--force", help="Restore even if the file changed since its newest version."
    ),
    thread: str | None = THREAD_OPTION,
    port: str | None = PORT_OPTION,
    project: Path | None = None,
) -> None:
    """Restore an old version, as a new version.

    A scene too: `geumul restore kitchen v3` (or kitchen@v3) writes the differences
    as one new version, which can be undone like any other.
    """
    started = time.perf_counter()
    args = args or []
    if _restore_scene(ctx, args, note, thread, port, project, started):
        return
    asset = args[0] if args else None
    v = args[1] if len(args) > 1 else None
    named = parse_ref(asset) if asset else None
    names = named is not None and (named.v is not None or named.sha is not None)
    if (
        len(args) > 2
        or (v is None and not names)
        or (v is not None and not re.fullmatch(r"v?\d+|[0-9a-f]{8,64}", v))
    ):
        raise UsageError(
            "restore needs an asset and a version, such as `geumul restore models/chair.glb v3` or `geumul restore geumul:7k2p9qxm@3fa9c1d2`"
        )
    assert project is not None
    body: dict[str, Any] = {
        "asset": _asset_arg(asset, "restore"),
        "v": v,
        "note": note,
        "force": force,
    }
    if made_in := thread_arg(thread):
        body["thread"] = made_in
    result = _write("restore", body, project, port=port)
    out_json(result) if ctx.obj.get("json") else out(
        str(project.joinpath(*result["path"].split("/")))
    )
    which = (
        v
        if v is not None
        else (f"v{named.v}" if named and named.v is not None else named and named.sha)
    )
    timing("restore", started, f"{result['path']} {which} → v{result['v']}")
    _done()


@in_project(folder=True)
@emits_json()
def meta(
    ctx: typer.Context,
    args: list[str] | None = typer.Argument(
        None, help="The asset, then key=value to set (key= takes a key off)."
    ),
    port: str | None = PORT_OPTION,
    project: Path | None = None,
) -> None:
    """Show or set an asset's metadata: license, source, author, style, how it was made. New versions start with it."""
    started = time.perf_counter()
    args = args or []
    if not args:
        raise UsageError(
            "meta needs an asset, such as `geumul meta models/chair.glb license=CC-BY-4.0`"
        )
    assert project is not None
    asset = _asset_arg(args[0], "meta")
    change = _meta(args[1:])
    changed: list[str] | None = None
    facts: dict[str, Any] = {}
    if change:
        result: dict[str, Any] = _write("meta", {"asset": asset, "set": change}, project, port=port)
        changed = list(result["changed"])
        now: dict[str, Any] = result["meta"]
    else:
        store = _store(project)
        a = store.resolve(asset)
        facts = _facts(
            model_stats(store.root, a.head["hash"], a.path) if is_model(a.path) else None
        )
        now = dict(a.meta)
        result = {
            "id": a.id,
            "path": a.path,
            "v": a.head["v"],
            "meta": a.meta,
            "facts": facts,
        }
    if ctx.obj.get("json"):
        out_json(result)
    else:
        for k, v in now.items():
            out(f"{k}: {v}")
        for k, v in facts.items():
            out(f"{k}: {v}  (from the file)")
    said = [] if changed is None else ["set " + ", ".join(changed) if changed else "no change"]
    timing("meta", started, str(result["path"]), f"v{result['v']}", *said)
    _done()


def _facts(stats: dict[str, Any] | None) -> dict[str, Any]:
    """What Geumul reads from a model's file itself, beside the metadata people and agents set."""
    if not stats:
        return {}
    out: dict[str, Any] = {}
    if isinstance(stats.get("triangles"), int):
        out["triangles"] = stats["triangles"]
    size = stats.get("size")
    if isinstance(size, list) and len(size) == 3 and all(isinstance(x, int | float) for x in size):
        # the bounding box in meters (glTF's unit), x × y × z: its real size
        out["dimensions"] = " × ".join(f"{round(x, 3):g}" for x in size) + " m"
    for k in ("vertices", "materials", "textures"):
        if isinstance(stats.get(k), int):
            out[k] = stats[k]
    clips = stats.get("clips") or []
    if clips:
        out["clips"] = ", ".join(str(c.get("name")) for c in clips)
    return out


def _tag(
    ctx: typer.Context, args: list[str] | None, project: Path | None, untag: bool, port: str | None
) -> None:
    started = time.perf_counter()
    command = "untag" if untag else "tag"
    args = args or []
    if len(args) < 2:
        raise UsageError(
            f"{command} needs an asset and at least one tag, such as `geumul {command} models/chair.glb hero`"
        )
    assert project is not None
    result = _write(
        command, {"asset": _asset_arg(args[0], command), "tags": args[1:]}, project, port=port
    )
    out_json(result) if ctx.obj.get("json") else out(" ".join(f"#{t}" for t in result["tags"]))
    sign = "-" if untag else "+"
    changed = result["changed"]
    timing(
        command,
        started,
        result["path"],
        f"{sign}{f' {sign}'.join(changed)}" if changed else "no change",
    )
    _done()


@in_project(folder=True)
@emits_json()
def tag(
    ctx: typer.Context,
    args: list[str] | None = typer.Argument(None, help="The asset, then its tags."),
    port: str | None = PORT_OPTION,
    project: Path | None = None,
) -> None:
    """Tag an asset."""
    _tag(ctx, args, project, untag=False, port=port)


@in_project(folder=True)
@emits_json()
def untag(
    ctx: typer.Context,
    args: list[str] | None = typer.Argument(None, help="The asset, then the tags to take off."),
    port: str | None = PORT_OPTION,
    project: Path | None = None,
) -> None:
    """Take tags off an asset."""
    _tag(ctx, args, project, untag=True, port=port)


@in_project(folder=True)
@emits_json()
def mv(
    ctx: typer.Context,
    args: list[str] | None = typer.Argument(
        None, help="What moves (files, folders or assets), then where it goes."
    ),
    undo: bool = typer.Option(
        False,
        "--undo",
        help="Undo your last move, or the move whose id is given (as --json says it): everything "
        "goes back, and scenes change back. Refused if anything it moved has changed since.",
    ),
    port: str | None = PORT_OPTION,
    project: Path | None = None,
) -> None:
    """Rename or move files, folders and assets.

    An asset moved stays the same asset, with its versions. Every scene that
    names a file that moves is changed to name it where it is now, as a change in
    that scene's log. Several things, or a destination that is a folder or ends
    in /, go into that folder under their own names. Prints each new path.
    """
    started = time.perf_counter()
    args = args or []
    assert project is not None
    if undo:
        if len(args) > 1:
            raise UsageError("mv --undo takes one move's id, or none for your last move")
        result = _write("mv", {"undo": args[0] if args else True}, project, port=port)
        if ctx.obj.get("json"):
            out_json(result)
        else:
            for m in result["moved"]:
                out(str(project.joinpath(*m["path"].split("/"))))
            for s in result.get("scenes", []):
                note(f"changed {s['file']}: {s['changes']} path{'' if s['changes'] == 1 else 's'}")
        timing("mv", started, f"undid {result['undoes']}")
        _done()
        return
    if len(args) < 2:
        raise UsageError(
            "mv needs what moves and where it goes, such as `geumul mv models/chair.glb models/old/`"
        )
    *given, to = args
    dest = os.path.abspath(to) + (os.sep if re.search(r"[/\\]$", to) else "")
    sources = [_asset_arg(g, "mv") for g in given]
    result = _write("mv", {"assets": sources, "to": dest}, project, port=port)
    if ctx.obj.get("json"):
        out_json(result)
    else:
        for m in result.get("moved", [result]):
            out(str(project.joinpath(*m["path"].split("/"))))
        for s in result.get("scenes", []):
            note(f"changed {s['file']}: {s['changes']} path{'' if s['changes'] == 1 else 's'}")
    moved = result.get("moved", [result])
    timing(
        "mv",
        started,
        f"{moved[0]['from']} → {moved[0]['path']}"
        + (f" and {len(moved) - 1} more" if len(moved) > 1 else ""),
    )
    _done()


@in_project(folder=True)
@emits_json()
def rm(
    ctx: typer.Context,
    asset: list[str] | None = typer.Argument(None, help="The asset."),
    delete: bool = typer.Option(False, "--delete", help="Delete the file too."),
    keep: bool = typer.Option(False, "--keep", hidden=True),  # the default; an old flag still taken
    force: bool = typer.Option(
        False, "--force", help="Delete the file even if it changed since its newest version."
    ),
    port: str | None = PORT_OPTION,
    project: Path | None = None,
) -> None:
    """Stop tracking an asset.

    The file isn't deleted unless you pass --delete.
    """
    started = time.perf_counter()
    if asset and len(asset) > 1:
        raise UsageError("rm takes one asset at a time")
    if delete and keep:
        raise UsageError("rm takes --delete or --keep, not both")
    assert project is not None
    result = _write(
        "rm",
        {"asset": _asset_arg(asset[0] if asset else None, "rm"), "delete": delete, "force": force},
        project,
        port=port,
    )
    out_json(result) if ctx.obj.get("json") else out(result["id"])
    timing(
        "rm",
        started,
        result["path"],
        "file deleted" if result["deleted"] else "file not deleted",
    )
    _done()


@in_project(folder=True)
@emits_json()
def gc(
    ctx: typer.Context,
    args: list[str] | None = typer.Argument(None, hidden=True),
    dry_run: bool = typer.Option(
        False, "--dry-run", help="Show what would be deleted, and delete nothing."
    ),
    port: str | None = PORT_OPTION,
    project: Path | None = None,
) -> None:
    """Delete stored files that no version uses."""
    started = time.perf_counter()
    if args:
        raise UsageError("gc takes no arguments")
    assert project is not None
    result = _write("gc", {"dryRun": dry_run}, project, port=port)
    if ctx.obj.get("json"):
        out_json(result)
    else:
        for h in result["removed"]:
            out(h)
    timing(
        "gc",
        started,
        f"{'would remove' if dry_run else 'removed'} {count(len(result['removed']), 'object')} ({size_text(result['bytes'])})",
        *([f"{result['parts']} unfinished copies"] if result["parts"] else []),
    )
    _done()
