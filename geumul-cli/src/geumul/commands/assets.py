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
from pathlib import Path
from typing import Any, NoReturn

import typer

from geumul import cli_options, remote
from geumul.assets.ops import perform
from geumul.assets.ref import parse_ref, token_of
from geumul.assets.store import AssetStore
from geumul.caller import writes_as
from geumul.cli_options import emits_json, in_project
from geumul.config import GeumulConfig
from geumul.exceptions import GeumulError, UsageError
from geumul.home import register_project
from geumul.js import js_round, to_fixed
from geumul.output import OK, err, note, out, out_json, timing, warn
from geumul.server.base import encode_uri_component
from geumul.server.client import call, choose_server, port_from, write_locally

#: What a folder or a glob adds by default: models, images and textures, video.
#: `.bin` is here because a .gltf's buffers live in one.
ASSET_FILE = re.compile(
    r"\.(glb|gltf|bin|obj|mtl|fbx|stl|usdz|usd|usda|usdc|blend|png|jpe?g|webp|avif|gif|exr|hdr|tga|tiff?|ktx2|dds|mp4|mov|webm|m4v)$",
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
PORT_OPTION = typer.Option(None, "--port", hidden=True, help="The geumul server's port.")


def _write(op: str, body: dict[str, Any], root: Path, port: str | None = None) -> Any:
    """A write: through the geumul server, its one writer, when one can be had;
    else here, under the assets lock."""
    by = _who(root)
    if not write_locally():
        proj = register_project(root)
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
                raise UsageError(answer.get("error") or f"the geumul server refused it ({status})")
            raise GeumulError(f"the geumul server answered {status}: {answer.get('error') or ''}")
    result, _ids = perform(AssetStore(root), op, body, by)
    return result


def _done() -> NoReturn:
    for n in _NOTES:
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
def add(
    ctx: typer.Context,
    files: list[str] | None = typer.Argument(None, help="Files, folders or globs."),
    note: str | None = typer.Option(None, "--note", help="A note for the version."),
    tag: list[str] | None = typer.Option(None, "--tag", help="A tag (again for more)."),
    all_files: bool = typer.Option(
        False, "--all", help="From folders and globs, every file, not only asset files."
    ),
    port: str | None = PORT_OPTION,
    project: Path | None = None,
) -> None:
    """Add files as assets, or as new versions.

    Prints one line per file.
    """
    started = time.perf_counter()
    if not files:
        raise UsageError("add needs files, folders or globs, such as `geumul add models/`")
    found, skipped = expand_files(files, Path.cwd(), all_files=all_files)
    if skipped:
        err(f"[geumul] skipped {count(len(skipped), 'non-asset file')}; --all to include")
    if not found:
        raise UsageError(
            f"no asset files in {' '.join(files)}; --all adds the others"
            if skipped
            else f"no files in {' '.join(files)}"
        )
    if remote.ACTIVE:
        c = remote.client()
        here = project or Path.cwd()
        assets = [
            a
            for f in found
            for a in c.upload(f, remote.upload_path(f, here), note, tag or [])["assets"]
        ]
    else:
        assert project is not None
        result = _write(
            "add", {"files": found, "note": note, "tags": tag or []}, project, port=port
        )
        assets = result["assets"]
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
        rows = AssetStore(project).listing(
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
    came = f"  restored from {v['from']}" if v.get("from") and v["from"] != "disk" else ""
    said = f'  "{v["note"]}"' if v.get("note") else ""
    away = "" if v["present"] else "  bytes not on this machine"
    return (
        f"v{v['v']}  {when}  {v['by']}  {size_text(v['size'])}  {v['hash'][:12]}{came}{said}{away}"
    )


@in_project(folder=True)
@emits_json()
def versions(
    ctx: typer.Context,
    asset: list[str] | None = typer.Argument(None, help="The asset."),
    port: str | None = PORT_OPTION,
    project: Path | None = None,
) -> None:
    """List an asset's versions.

    Oldest first.
    """
    started = time.perf_counter()
    if remote.ACTIVE:
        if not asset:
            raise UsageError("versions needs an asset: its id (a_…) or its path")
        got = remote.client().versions(asset[0])
        a_json, rows = got["asset"], got["versions"]
        a_path = a_json["path"]
    else:
        assert project is not None
        a, rows = AssetStore(project).versions(_asset_arg(asset[0] if asset else None, "versions"))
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
        False, "--version", help="Name a version: the newest, or the one given (3 or v3)."
    ),
    url: bool = typer.Option(
        False, "--url", help="A link to the version, from [server] public_url."
    ),
    port: str | None = PORT_OPTION,
    project: Path | None = None,
) -> None:
    """Print the link to an asset, for a Mycelium message.

    Such as geumul:shelf/7k2p9qxm, or geumul:shelf/7k2p9qxm@v3 with --version.
    """
    started = time.perf_counter()
    given = cli_options.optional_value("--version", r"v?\d+") if version else None
    args = list(asset or [])
    if given is not None and given in args:
        args.remove(given)
    if len(args) != 1:
        raise UsageError("ref takes one asset: its path, id or link")
    asset = args
    assert project is not None
    a, rows = AssetStore(project).versions(_asset_arg(asset[0], "ref"))
    token = parse_ref(asset[0])
    if not version:
        v = token[1] if token else None
    elif given is None:
        v = a.head["v"]
    else:
        v = int(re.sub(r"^v", "", given))
    if v is not None and not any(x["v"] == v for x in rows):
        raise UsageError(f"{a.path} has no v{v} (it has v1–v{a.versions})")
    link = None
    entry = register_project(project)
    if url:
        if not entry:
            raise UsageError(
                f"{project} isn't a project (no git repository or .geumul folder), so it has no link"
            )
        base = GeumulConfig.load(project).value("server.public_url")
        link = f"{base}/api/projects/{_uri(entry['slug'])}/assets/{a.id}/v/{v if v is not None else a.head['v']}"
    answer: dict[str, Any] = {
        "token": token_of(a.id, v, entry["slug"] if entry else None),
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


@in_project(folder=True)
@emits_json()
def restore(
    ctx: typer.Context,
    args: list[str] | None = typer.Argument(
        None, help="The asset, then the version (v3), unless its link names one."
    ),
    note: str | None = typer.Option(None, "--note", help="A note for the new version."),
    force: bool = typer.Option(
        False, "--force", help="Restore even if the file changed since its newest version."
    ),
    port: str | None = PORT_OPTION,
    project: Path | None = None,
) -> None:
    """Restore an old version, as a new version."""
    started = time.perf_counter()
    args = args or []
    asset = args[0] if args else None
    v = args[1] if len(args) > 1 else None
    token = parse_ref(asset) if asset else None
    token_v = token[1] if token else None
    if (
        len(args) > 2
        or (v is None and token_v is None)
        or (v is not None and not re.fullmatch(r"v?\d+", v))
    ):
        raise UsageError(
            "restore needs an asset and a version, such as `geumul restore models/chair.glb v3` or `geumul restore geumul:7k2p9qxm@v3`"
        )
    assert project is not None
    result = _write(
        "restore",
        {"asset": _asset_arg(asset, "restore"), "v": v, "note": note, "force": force},
        project,
        port=port,
    )
    out_json(result) if ctx.obj.get("json") else out(
        str(project.joinpath(*result["path"].split("/")))
    )
    timing(
        "restore",
        started,
        f"{result['path']} v{re.sub(r'^v', '', v if v is not None else str(token_v))} → v{result['v']}",
    )
    _done()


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
        None, help="The asset, then where it goes (a path or a folder)."
    ),
    port: str | None = PORT_OPTION,
    project: Path | None = None,
) -> None:
    """Rename or move an asset."""
    started = time.perf_counter()
    args = args or []
    if len(args) != 2:
        raise UsageError(
            "mv needs an asset and where it goes, such as `geumul mv models/chair.glb models/old/`"
        )
    asset, to = args
    assert project is not None
    dest = os.path.abspath(to) + (os.sep if re.search(r"[/\\]$", to) else "")
    result = _write("mv", {"asset": _asset_arg(asset, "mv"), "to": dest}, project, port=port)
    out_json(result) if ctx.obj.get("json") else out(
        str(project.joinpath(*result["path"].split("/")))
    )
    timing("mv", started, f"{result['from']} → {result['path']}")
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
