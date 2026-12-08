# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""GET /api/projects/:slug/activity: the project's record, for the project
home's feed (schema/openapi.json's Activity). Every line of the asset log and
every entry of each scene's change log, one event each, newest first, a page at
a time. A scene whose file is newer than its last change (made, or changed on
disk without geumul) adds one ``scene-file`` event at the file's time. A move
(geumul mv, the Library) is one event of its own, from .geumul/moves.jsonl; the
rows and scene changes it wrote, which carry its id, aren't events of their own.
``before`` is the cursor: the oldest time on the last page, every event
at that time being on that page. Grouping events into cards is the page's.

  ?before=<iso>   events strictly older
  ?limit=<n>      up to 200; 50 by default
  ?kinds=asset,scene (the default), or one of them; moves come with asset
  ?who=<name>     a person, or an agent's handle (with or without agent:)
"""

from __future__ import annotations

import math
import re
from datetime import UTC, datetime
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs

from geumul.assets.derived import MODEL, thumb_url
from geumul.assets.display import can_show
from geumul.assets.lighting import lit_by
from geumul.assets.log import parse_line
from geumul.assets.moving import moves
from geumul.assets.objects import has_object
from geumul.assets.store import AssetStore
from geumul.scene.files import (
    DISK_SLACK_MS,
    file_time_ms,
    find_scenes,
    iso,
    parse_time_ms,
    read_lines,
)
from geumul.server.base import encode_uri_component

IMAGE = re.compile(r"\.(png|jpe?g|webp|gif|avif)$", re.I)
OPS = {"add", "version", "tag", "untag", "rename", "move", "remove"}
# via: "disk" for an edit made outside Geumul, seen afterwards: nobody in Geumul made it
SCENE_KEYS = ("at", "who", "path", "from", "to", "thread", "via")


def _limit(text: str | None) -> int:
    """Math.min(Math.max(Number(limit) || 50, 1), 200)."""
    try:
        n = float(text) if text not in (None, "") else 0.0
    except ValueError:
        n = 0.0
    if math.isnan(n) or n == 0:
        n = 50
    return int(min(max(n, 1), 200))


def _asset_events(
    store: AssetStore, slug: str, who: str | None, move_events: dict[str, dict[str, Any]]
) -> list[dict[str, Any]]:
    """The asset log's lines, as events. A move's lines are its one event, from ``move_events``
    (taken out of it), where the first of them is."""
    base = f"/api/projects/{encode_uri_component(slug)}"
    store.log.refresh()
    out = []
    try:
        lines = store.log.file.read_bytes().split(b"\n")
    except OSError:
        return []
    # Versions are labelled by time (log.py): each line's label, by its asset, time and hash.
    labels: dict[str, dict[tuple[Any, str], int]] = {}

    # Each model's pictures are named by its lighting (assets/lighting.py).
    fps: dict[str, str | None] = {}

    def fp_of(aid: str) -> str | None:
        if aid not in fps:
            fps[aid] = lit_by(store.root, aid)[1]
        return fps[aid]

    def label(aid: str, at: Any, h: Any) -> int | None:
        if aid not in labels:
            labels[aid] = {(r["at"], r["hash"]): r["v"] for r in store.log.versions(aid)}
        return labels[aid].get((at, h))

    for raw in lines:
        if not raw.strip():
            continue
        try:
            e = parse_line(raw)
        except ValueError:
            continue
        if not isinstance(e, dict) or e.get("op") not in OPS:
            continue
        if not isinstance(e.get("at"), str) or not isinstance(e.get("by"), str):
            continue
        if who and e["by"] not in (who, f"agent:{who}"):
            continue
        if "move" in e:
            # its move's event says it, where its first line is: a tie in time keeps the log's order
            if (m := move_events.pop(e["move"], None)) is not None:
                out.append(m)
            continue
        asset = store.log.get(e["id"]) if isinstance(e.get("id"), str) else None
        if not asset:
            continue
        h = e.get("hash") if e["op"] in ("add", "version") else None
        if isinstance(h, str):
            e = {**e, "v": label(e["id"], e["at"], h)}
        present = isinstance(h, str) and has_object(store.root, h)
        path = asset.path
        thumb = None
        if present and MODEL.search(path) and can_show(store.root, h, path):
            thumb = thumb_url(base, h, fp_of(asset.id))
        elif present and IMAGE.search(path):
            thumb = f"{base}/assets/{e['id']}/v/{e.get('v')}"
        # { kind, ...line, path, thumb }: the line's own keys keep their places
        out.append({"kind": "asset", **e, "path": path, "thumb": thumb})
    return out


def _scene_events(root: Path, who: str | None) -> list[dict[str, Any]]:
    out = []
    for ref in find_scenes(root):
        from geumul.scene.versions import is_change, numbered

        lines = read_lines(root, ref)
        log = [e for e in lines if is_change(e)]
        for entry, v in zip(lines, numbered(lines), strict=True):
            # a move's changes are its own event (_move_events)
            if not is_change(entry) or (who and entry.get("who") != who) or "move" in entry:
                continue
            event: dict[str, Any] = {"kind": "scene", "scene": ref.name, "file": ref.rel}
            event |= {k: entry[k] for k in SCENE_KEYS if k in entry}
            event["v"] = v  # the version it was saved in (scene/versions.py), what Undo takes back
            out.append(event)
        # A scene made, or changed, without geumul writing its change log (a new scene, a file
        # an agent wrote itself): one event at the file's time. Nobody's recorded as doing it,
        # so a `who` filter leaves it out.
        file_ms = file_time_ms(ref)
        newest = max((parse_time_ms(e.get("at")) for e in log), default=math.nan)
        if who is None and not math.isnan(file_ms) and (math.isnan(newest) or file_ms - newest > DISK_SLACK_MS):  # fmt: skip
            at = datetime.fromtimestamp(file_ms / 1000, UTC)
            out.append({"kind": "scene-file", "scene": ref.name, "file": ref.rel, "at": iso(at), "made": not log})  # fmt: skip
    return out


def _move_events(store: AssetStore, who: str | None) -> list[dict[str, Any]]:
    """Each move, as one event: what moved where, how many files, and the move it undid."""
    out = []
    for m in moves(store):
        by = m.get("by")
        if not isinstance(by, str) or not isinstance(m.get("at"), str):
            continue
        if who and by not in (who, f"agent:{who}"):
            continue
        moved = [
            {"from": x["from"], "path": x["path"]}
            for x in m["moved"]
            if isinstance(x, dict)
            and isinstance(x.get("from"), str)
            and isinstance(x.get("path"), str)
        ]
        event: dict[str, Any] = {
            "kind": "move",
            "id": m["id"],
            "at": m["at"],
            "by": by,
            "moved": moved,
        }
        event["files"] = m["files"] if isinstance(m.get("files"), int) else len(moved)
        if isinstance(m.get("undoes"), str):
            event["undoes"] = m["undoes"]
        out.append(event)
    return out


def activity(store: AssetStore, slug: str, search: str) -> dict[str, Any]:
    q = parse_qs(search[1:], keep_blank_values=True)
    first = {k: v[0] for k, v in q.items()}
    kinds = {k for k in (first.get("kinds") or "asset,scene").split(",") if k}
    who = re.sub(r"^@", "", first["who"]) if "who" in first else None
    before = first.get("before")
    limit = _limit(first.get("limit"))
    events: list[dict[str, Any]] = []
    if "asset" in kinds:
        move_events = {m["id"]: m for m in _move_events(store, who)}
        events += _asset_events(store, slug, who, move_events)
        # a move with no asset lines (only folders, or scenes) is after them
        events += move_events.values()
    if "scene" in kinds:
        events += _scene_events(store.root, who)
    # Newest first; lines written at the same moment, the last written first.
    kept = [e for e in events if not before or e["at"] < before]
    # (reversed() sets the order of ties: a reverse sort keeps equal items in input order)
    ordered = sorted(reversed(kept), key=lambda e: e["at"], reverse=True)  # noqa: C414
    end = min(limit, len(ordered))
    while end < len(ordered) and ordered[end]["at"] == ordered[end - 1]["at"]:
        end += 1
    page = ordered[:end]
    return {"events": page, "before": page[-1]["at"] if end < len(ordered) else None}
