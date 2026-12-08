# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""What a geumul: link names, for an agent woken by a message that carries one
(`geumul ref <link>`), and the view its context line names (`geumul render
"<line>"`). A link names a model or a scene in a project, and maybe one
version of a model (context_line.py says how it's written).

The link's project is found by its name on this machine's list, wherever the
command runs, so an agent needn't be in that folder; a link from before the
project was named is read in the project here. Over --remote it's their
project of that name.
"""

from __future__ import annotations

import json
import os
import re
import shlex
import subprocess
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from geumul import remote
from geumul.assets.derived import is_model, model_stats
from geumul.assets.ref import token_of
from geumul.context_line import context_in, token
from geumul.exceptions import GeumulError, UsageError
from geumul.home import named_project, read_registry
from geumul.scene.files import parse_time_ms


@dataclass
class Linked:
    """A link, or a whole context line, read: what it names and where."""

    line: dict[str, Any]
    #: The project's folder on this machine (None over --remote).
    root: Path | None
    #: Its name, as links write it.
    slug: str | None

    @property
    def ref(self) -> dict[str, Any]:
        return self.line["ref"]


#: A Mycelium message's id, or its start: wakes and `room messages` show eight characters.
_MESSAGE_ID = re.compile(r"[0-9a-f]{8}[0-9a-f-]{0,28}")


def message_text(message_id: str) -> str | None:
    """A Mycelium message's text, by its id, from the room the agent is in
    (MYCELIUM_ROOM_ID, which Mycelium sets for its agents); None when there's no
    room, no mycelium, or no such message."""
    room = os.environ.get("MYCELIUM_ROOM_ID")
    if not room:
        return None
    from geumul.config import GeumulConfig

    cli = shlex.split(GeumulConfig.load().value("mycelium.cli") or "mycelium")
    try:
        done = subprocess.run(
            [*cli, "--json", "room", "messages", room, "--id", message_id],
            capture_output=True,
            text=True,
            timeout=20,
        )
        found = json.loads(done.stdout).get("messages") if done.returncode == 0 else None
    except (OSError, subprocess.TimeoutExpired, ValueError, AttributeError):
        return None
    if not isinstance(found, list) or not found or not isinstance(found[0], dict):
        return None
    content = found[0].get("content")
    return content if isinstance(content, str) else None


def read_link(text: str) -> dict[str, Any] | None:
    """What ``text`` names in geumul, read: a message's context block or line (as
    the message wrote it), a bare link, or a message's id in the agent's room;
    None when it's none of those."""
    if _MESSAGE_ID.fullmatch(text.strip()) and (said := message_text(text.strip())) is not None:
        read = context_in(said) if "geumul:" in said else None
        if read is None:
            raise UsageError(f"message {text.strip()} doesn't say where in geumul it was sent from")
        return read
    if "geumul:" not in text:
        return None
    return context_in(text.replace("\\n", "\n"))


def locate(line: dict[str, Any], here: Path) -> Linked:
    """Where the line's project is: by its name on this machine's list, else ``here``'s."""
    named = line["ref"]["project"]
    if remote.ACTIVE:
        if named and not remote.PROJECT:
            remote.PROJECT = named
        return Linked(line, None, named)
    if named:
        p = next((x for x in read_registry() if x["slug"] == named), None)
        if p:
            return Linked(line, Path(p["path"]), named)
        entry = named_project(here)
        if entry and entry["slug"] == named:
            return Linked(line, Path(entry["path"]), named)
        raise UsageError(
            f'no project "{named}" on this machine; open it in Geumul once, '
            "or run this inside it, or reach theirs with --remote"
        )
    entry = named_project(here)
    return Linked(line, Path(entry["path"]) if entry else here, entry["slug"] if entry else None)


def ago(at: Any, now_ms: float) -> str:
    """How long ago, the short way: "just now", "5m ago", "2h ago", "3d ago", else the date."""
    ms = parse_time_ms(at)
    s = max(0, (now_ms - ms) / 1000)
    if s < 60:
        return "just now"
    if s < 3600:
        return f"{int(s // 60)}m ago"
    if s < 86400:
        return f"{int(s // 3600)}h ago"
    if s < 30 * 86400:
        return f"{int(s // 86400)}d ago"
    return datetime.fromtimestamp(ms / 1000, UTC).strftime("%Y-%m-%d")


def _version(row: dict[str, Any], of: int) -> dict[str, Any]:
    return {
        "v": row["v"],
        "of": of,
        "hash": row["hash"],
        "by": row.get("by"),
        "at": row.get("at"),
        "size": row.get("size"),
        **({"note": row["note"]} if row.get("note") else {}),
        **({"thread": row["thread"]} if row.get("thread") else {}),
        **({"present": row["present"]} if "present" in row else {}),
    }


def _pick(rows: list[dict[str, Any]], ref: dict[str, Any], path: str) -> dict[str, Any]:
    if ref["sha"]:
        got = next((r for r in rows if r["hash"].startswith(ref["sha"])), None)
        if not got:
            raise GeumulError(f"{path} has no version {ref['sha']}")
        return got
    if ref["v"] is not None:
        got = next((r for r in rows if r["v"] == ref["v"]), None)
        if not got:
            raise GeumulError(f"{path} has no v{ref['v']} (it has v1–v{len(rows)})")
        return got
    return rows[-1]


def describe(it: Linked) -> dict[str, Any]:
    """What the link names, as `ref --json` gives it."""
    return _model(it) if it.ref["asset"] else _scene(it)


def _model(it: Linked) -> dict[str, Any]:
    ref = it.ref
    stats = None
    if remote.ACTIVE:
        c = remote.client()
        got = c.versions(ref["asset"])
        asset, rows = got["asset"], got["versions"]
        slug = c.project()
    else:
        from geumul.assets.store import AssetStore

        assert it.root is not None
        store = AssetStore(it.root)
        a, rows = store.versions(ref["asset"])
        asset, slug = a.as_json(), it.slug
    rows = sorted(rows, key=lambda r: r["v"])
    row = _pick(rows, ref, asset["path"])
    newest = rows[-1]
    if remote.ACTIVE:
        if row is newest:
            listed = next(
                (r for r in remote.client().assets(None, [], None, None) if r["id"] == asset["id"]),
                None,
            )
            stats = (listed or {}).get("stats")
    elif is_model(asset["path"]):
        assert it.root is not None
        stats = model_stats(it.root, row["hash"], asset["path"])
    out: dict[str, Any] = {
        "token": token_of(asset["id"], slug, row["hash"]),
        "id": asset["id"],
        "path": asset["path"],
        "v": row["v"],
        "kind": "model" if is_model(asset["path"]) else "file",
        "project": slug,
        "version": _version(row, len(rows)),
    }
    if newest is not row:
        out["newest"] = _version(newest, len(rows))
    if stats:
        out["stats"] = stats
    if asset.get("tags"):
        out["tags"] = asset["tags"]
    if asset.get("meta"):
        out["meta"] = asset["meta"]
    if asset.get("removed"):
        out["removed"] = True
    return out


def _scene(it: Linked) -> dict[str, Any]:
    from geumul.scene.validate import read_scene

    name = it.ref["scene"]
    if remote.ACTIVE:
        c = remote.client()
        log = c.changes(name)
        text, rel = c.text(name)
        slug = c.project()
        changes = log.get("changes") or []
        lines = changes  # value lines carry their version's number (scene/versions.py)
    else:
        from geumul.scene.files import is_usd, log_outside, read_lines, read_log, resolve_scene

        assert it.root is not None
        sref = resolve_scene(it.root, name, it.root)
        if not sref:
            raise GeumulError(f'no scene "{name}" in {it.slug or it.root}')
        rel, slug = sref.rel, it.slug
        if is_usd(sref.file):
            import json

            from geumul.scene import usd

            text = json.dumps(usd.read(sref.file))
        else:
            text = sref.file.read_text(encoding="utf-8")
        log_outside(it.root, sref)  # an edit made outside Geumul since is a version too
        changes = read_log(it.root, sref)
        lines = read_lines(it.root, sref)
    raw = read_scene(text).raw
    objects = raw.get("objects") if isinstance(raw, dict) else None
    out: dict[str, Any] = {
        "token": token(slug, scene=name),
        "scene": name,
        "path": rel,
        "kind": "scene",
        "project": slug,
        "objects": sorted(objects) if isinstance(objects, dict) else [],
        "changes": len(changes),
    }
    if changes:
        last = changes[-1]
        out["last"] = {"who": last.get("who"), "at": last.get("at")}
    v = it.ref.get("v")
    if v is not None:
        # a link that names a version (kitchen@v6): the scene as it was after that save
        from geumul.scene.versions import through, versions

        rows = versions(lines)
        latest = rows[-1]["v"] if rows else 0
        if through(lines, v) is None:
            raise GeumulError(
                f"{name} has no v{v}; it has {latest} {'version' if latest == 1 else 'versions'}"
            )
        out["version"], out["latest"] = v, latest
        return out
    seen = it.line.get("change")
    if seen is not None:
        out["seen"] = seen
    return out


def _who(who: Any) -> str:
    from geumul.scene.changes import who_name

    return who_name(str(who or ""))


def lines(d: dict[str, Any], line: dict[str, Any], now_ms: float) -> list[str]:
    """What `ref` prints for a link: the link, then what it names, a fact a line."""
    rows: list[tuple[str, str]] = []
    if d["kind"] == "scene":
        n = d["changes"]
        rows.append(("scene", f"{d['path']} in {d['project']}"))
        objs = d["objects"]
        rows.append(("objects", f"{len(objs)}: {', '.join(objs)}" if objs else "none"))
        changed = f"{n} {'change' if n == 1 else 'changes'}"
        if d.get("last"):
            changed += f", the last by {_who(d['last']['who'])} {ago(d['last']['at'], now_ms)}"
        rows.append(("changes", changed))
        if "version" in d:
            v, latest = d["version"], d["latest"]
            later = latest - v
            rows.append(
                (
                    "version",
                    f"the message saw v{v}; {later} {'version' if later == 1 else 'versions'} came after"
                    if later > 0
                    else f"v{v}, the newest",
                )
            )
        elif "seen" in d and d["seen"] != n:
            later = n - d["seen"]
            rows.append(
                (
                    "since",
                    f"the message saw change {d['seen']}; {later} {'change' if later == 1 else 'changes'} came after"
                    if later > 0
                    else f"the message saw change {d['seen']}; the log has {n} now",
                )
            )
    else:
        v, a = d["version"], d.get("newest")
        rows.append((d["kind"], f"{d['path']} in {d['project']} ({d['id']})"))
        said = f'  "{v["note"]}"' if v.get("note") else ""
        rows.append(
            (
                "version",
                f"v{v['v']} of {v['of']} by {_who(v['by'])} {ago(v['at'], now_ms)}{said}",
            )
        )
        if a:
            rows.append(
                (
                    "newest",
                    f"v{a['v']} by {_who(a['by'])} {ago(a['at'], now_ms)}: {token_of(d['id'], d['project'], a['hash'])}",
                )
            )
        if d.get("removed"):
            rows.append(("removed", "yes: `geumul add` its file to bring it back"))
        from geumul.commands.assets import count, size_text

        facts = [size_text(v["size"])] if v.get("size") is not None else []
        st = d.get("stats") or {}
        if st.get("triangles") is not None:
            facts.append(count(st["triangles"], "triangle"))
        clips = st.get("clips") or []
        if clips:
            facts.append(f"{count(len(clips), 'clip')}: {', '.join(c['name'] for c in clips)}")
        if facts:
            rows.append(("size", ", ".join(facts)))
        if d.get("tags"):
            rows.append(("tags", " ".join(f"#{t}" for t in d["tags"])))
        for k, val in (d.get("meta") or {}).items():
            rows.append(("meta", f"{k}: {val}"))
        t = v.get("thread")
        if t:
            rows.append(("made in", f"{t['room']}/{t['task']}" if t.get("task") else t["room"]))
    if line.get("selection"):
        rows.append(("selected", ", ".join(line["selection"])))
    if line.get("clip"):
        rows.append(("clip", f"{line['clip']['name']} at {_n(line['clip']['time'])} s"))
    if line.get("shot"):
        rows.append(("shot", f"{line['shot']['name']} at {_n(line['shot']['time'])} s"))
    cam = line.get("camera")
    if cam:
        rows.append(
            ("view", f"from {_v(cam['position'])} to {_v(cam['target'])} at {_n(cam['fov'])}°")
        )
    width = max(len(k) for k, _ in rows)
    return [d["token"], *(f"{k.ljust(width)}  {val}" for k, val in rows)]


def _n(x: Any) -> str:
    return "?" if x is None else f"{x:g}" if isinstance(x, float) else str(x)


def _v(xs: list[Any]) -> str:
    return ",".join(_n(x) for x in xs)


def answer(d: dict[str, Any], line: dict[str, Any]) -> dict[str, Any]:
    """`ref --json` for a link: what it names, and what the message's line saw, when it has more than the link."""
    seen = {
        k: line[k]
        for k in ("change", "selection", "pins", "clip", "shot", "camera", "point")
        if k in line
    }
    return {**d, **({"line": seen} if seen else {})}


def scene_at(raw: Any, log: list[dict[str, Any]], seen: int) -> Any | None:
    """A scene's file as it was at change ``seen``: its changes after that undone,
    newest first. None when the file doesn't hold what a change says it left
    (someone edited it outside geumul), so the log can't rebuild it."""
    import copy

    from geumul.scene.paths import MISSING, get_at, parse_path, set_at

    doc = copy.deepcopy(raw)
    for c in reversed(log[seen:]):
        try:
            path = parse_path(str(c["path"]))
        except (KeyError, ValueError):
            return None
        here = get_at(doc, path)
        if ("to" in c and here != c["to"]) or ("to" not in c and here is not MISSING):
            return None
        doc = set_at(doc, path, c["from"]) if "from" in c else _without(doc, path)
    return doc


def _without(doc: Any, path: list[Any]) -> Any:
    """A copy of ``doc`` with what's at ``path`` taken out."""
    if not path:
        return doc
    if len(path) == 1:
        if isinstance(doc, dict):
            return {k: v for k, v in doc.items() if k != str(path[0])}
        if isinstance(doc, list) and isinstance(path[0], int) and path[0] < len(doc):
            return doc[: path[0]] + doc[path[0] + 1 :]
        return doc
    key = path[0]
    if isinstance(doc, dict) and str(key) in doc:
        return {**doc, str(key): _without(doc[str(key)], path[1:])}
    if isinstance(doc, list) and isinstance(key, int) and key < len(doc):
        return [*doc[:key], _without(doc[key], path[1:]), *doc[key + 1 :]]
    return doc


def render_target(root: Path, link: str) -> tuple[str, list[str]]:
    """What `render` draws for a link in the project at ``root``: a scene's name, with
    ``@vN`` when the link names a version (render/jobs.py rebuilds it as it was then), or the path (from the
    root) of a file that holds the linked version of a model, written under
    .geumul/renders/versions/ when the working file doesn't hold it."""
    import shutil

    from geumul.assets.objects import has_object, object_path
    from geumul.assets.store import AssetStore
    from geumul.context_line import parse_token
    from geumul.scene.files import resolve_scene

    ref = parse_token(link)
    if not ref:
        raise UsageError(f'"{link}" isn\'t a geumul link')
    if ref.scene:
        sref = resolve_scene(root, ref.scene, root)
        if not sref:
            raise GeumulError(f'no scene "{ref.scene}" in this project')
        return sref.name + (f"@v{ref.v}" if ref.v is not None else ""), []
    assert ref.asset is not None
    store = AssetStore(root)
    a, rows = store.versions(ref.asset)
    row = _pick(sorted(rows, key=lambda r: r["v"]), {"sha": ref.sha, "v": ref.v}, a.path)
    if not is_model(a.path):
        raise GeumulError(f"{a.path} isn't a model, so there's nothing to render")
    if row["hash"] == a.head["hash"] and not a.removed:
        status, h = store.disk.status(a)
        if status == "ok" and h == row["hash"]:
            return a.path, []
    if not has_object(root, row["hash"]):
        raise GeumulError(
            f"v{row['v']} of {a.path} isn't on this machine (`geumul versions` says which are)"
        )
    rel = f".geumul/renders/versions/{row['hash'][:12]}/{Path(a.path).name}"
    file = root / rel
    if not file.exists():
        file.parent.mkdir(parents=True, exist_ok=True)
        tmp = file.with_name(f".{file.name}.{os.getpid()}.tmp")
        shutil.copyfile(object_path(root, row["hash"]), tmp)
        os.replace(tmp, file)
    return rel, []
