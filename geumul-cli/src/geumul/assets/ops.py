# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""The asset writes, by name, as src/assets/ops.ts names them: what the server's
POST /api/projects/:slug/assets/<op> takes (phase 3), and what a CLI with no
server to be had runs itself. Either way the store does the work under the
assets lock."""

from __future__ import annotations

from typing import Any

from geumul.assets.store import AssetStore
from geumul.exceptions import UsageError

OPS = (
    "add", "restore", "meta", "sync", "tag", "untag", "mv", "mkdir", "rmdir", "rm", "gc", "export", "lighting",
)  # fmt: skip


class BadOp(UsageError):
    """A body that's missing something (400 from the API, a usage error to the CLI)."""


def perform(store: AssetStore, op: str, b: dict[str, Any], by: str) -> tuple[Any, list[str]]:
    """Runs one write: (its result, the ids of the assets it changed, for the live push)."""

    def text(k: str) -> str | None:
        v = b.get(k)
        return v if isinstance(v, str) and v != "" else None

    def texts(k: str) -> list[str] | None:
        v = b.get(k)
        return v if isinstance(v, list) and all(isinstance(x, str) for x in v) else None

    def meta(k: str) -> dict[str, str | None] | None:
        v = b.get(k)
        if v is None:
            return None
        if not isinstance(v, dict) or not all(x is None or isinstance(x, str) for x in v.values()):
            raise BadOp(f"send {k} as {{ key: string, or null to take it off }}")
        return v

    def thread() -> dict[str, str] | None:
        v = b.get("thread")
        if v is None:
            return None
        if not isinstance(v, dict) or not all(isinstance(x, str) for x in v.values()):
            raise BadOp("send thread as { room, task }")
        return v

    def need(v: Any, what: str) -> Any:
        if v is None or (isinstance(v, list) and not v):
            raise BadOp(f"send {what}")
        return v

    if op == "sync":
        result = store.sync(by=by, dry_run=b.get("dryRun") is True)
        return result, [c["id"] for c in result["changed"]] if not result["dryRun"] else []
    if op == "add":
        out = store.add(
            need(texts("files"), "{ files: [absolute paths] }"),
            by=by,
            note=text("note"),
            tags=texts("tags") or [],
            meta=meta("meta"),
            thread=thread(),
        )
        return {"assets": out}, [a["id"] for a in out if a["result"] != "same" or a["tagged"]]
    if op == "restore":
        out = store.restore(
            need(text("asset"), "{ asset, v }"),
            text("v"),
            by=by,
            note=text("note"),
            force=b.get("force") is True,
            thread=thread(),
        )
        return out, [out["id"]]
    if op == "meta":
        out = store.meta(
            need(text("asset"), "{ asset, set }"), need(meta("set"), "{ asset, set }"), by=by
        )
        return out, [out["id"]] if out["changed"] else []
    if op in ("tag", "untag"):
        out = store.tag(
            need(text("asset"), "{ asset, tags }"),
            need(texts("tags"), "{ asset, tags }"),
            by,
            op == "untag",
        )
        return out, [out["id"]] if out["changed"] else []
    if op == "mv" and "undo" in b:
        u = b["undo"]
        if not (u is True or (isinstance(u, str) and u)):
            raise BadOp("send { undo: <move id> }, or { undo: true } for your last move")
        out = store.undo_move(by, u if isinstance(u, str) else None)
        return out, [a["id"] for a in out.get("assets", [out] if "id" in out else [])]
    if op == "mv":
        many = texts("assets")
        if many is None and text("asset") is None:
            raise BadOp("send { assets: [path, folder or asset, …], to }")
        out = store.move_many(
            many or [need(text("asset"), "{ asset, to }")], need(text("to"), "{ assets, to }"), by
        )
        return out, [a["id"] for a in out.get("assets", [out] if "id" in out else [])]
    if op in ("mkdir", "rmdir"):
        return store.folder(op, need(text("path"), "{ path }")), []
    if op == "rm":
        out = store.remove(
            need(text("asset"), "{ asset }"),
            by=by,
            delete_file=b.get("delete") is True,
            force=b.get("force") is True,
        )
        return out, [out["id"]]
    if op == "gc":
        return store.gc(dry_run=b.get("dryRun") is True), []
    if op == "export":
        # a file written, not a change to any asset: nothing to push (toolkit/export.py)
        from geumul.toolkit import export

        return export.write(export.plan(store, b)), []
    if op == "lighting":
        return set_lighting(store, b)
    raise BadOp(f'no asset operation "{op}"')


def set_lighting(store: AssetStore, b: dict[str, Any]) -> tuple[dict[str, Any], list[str]]:
    """{ asset, lighting }: a model's own lighting, whole, or null to go back to the default (assets/lighting.py)."""
    from geumul.assets.derived import MODEL, ROBOT
    from geumul.assets.lighting import read_lighting, write_lighting
    from geumul.assets.store import AssetError

    ref, setup = b.get("asset"), b.get("lighting", ...)
    if not isinstance(ref, str) or not ref or setup is ...:
        raise BadOp(
            "send { asset, lighting }: lighting is the whole setup, or null for the default"
        )
    if setup is not None and not isinstance(setup, dict):
        raise BadOp("send lighting as { lights, environment, look }, or null for the default")
    a = store.resolve(ref)
    if a.removed:
        raise AssetError(f"{a.path} ({a.id}) was removed")
    if not (MODEL.search(a.path) or ROBOT.search(a.path)):
        raise AssetError(f"{a.path} isn't a model or a robot; lighting is for those")
    fp = write_lighting(store, a.id, setup)
    own, _bad = read_lighting(store.root, a.id)
    return {"asset": a.id, "lighting": own, "fingerprint": fp}, [a.id]
