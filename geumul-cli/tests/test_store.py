# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""The asset store: adds and their four results, tags, restore, mv, rm, gc, and
what's on disk (the stat cache and its racy window). test_mixed.py holds it to
the TypeScript store byte for byte; these hold the behaviour without Node."""

from __future__ import annotations

import json
import os
import time
from pathlib import Path

import pytest

from geumul.assets.disk import DiskState
from geumul.assets.objects import has_object, store_object
from geumul.assets.store import GITIGNORE, AssetError, AssetStore


@pytest.fixture
def root(tmp_path: Path) -> Path:
    (tmp_path / ".git").mkdir()
    (tmp_path / "models").mkdir()
    for name, data in (("a.glb", b"aaaa"), ("b.png", b"bb")):
        (tmp_path / "models" / name).write_bytes(data)
    _age(tmp_path)
    return tmp_path


def _age(root: Path) -> None:
    past = time.time() - 60
    for p in (root / "models").rglob("*"):
        os.utime(p, (past, past))


def _add(store: AssetStore, root: Path, *names: str, **kw: object) -> list[dict]:
    return store.add([str(root / "models" / n) for n in names], by="agent:tester", **kw)  # type: ignore[arg-type]


def test_add_records_new_versions_and_nothing_for_the_same_bytes(root: Path) -> None:
    store = AssetStore(root)
    first = _add(store, root, "a.glb", "b.png", tags=["hero"])
    assert [(a["result"], a["v"], a["tagged"]) for a in first] == [
        ("added", 1, ["hero"]),
        ("added", 1, ["hero"]),
    ]
    assert (root / ".geumul/.gitignore").read_text() == GITIGNORE
    assert [a["result"] for a in _add(store, root, "a.glb")] == ["same"]
    (root / "models/a.glb").write_bytes(b"changed")
    again = _add(store, root, "a.glb", tags=["hero", "new"])
    assert (again[0]["result"], again[0]["v"], again[0]["tagged"]) == ("version", 2, ["new"])
    store.remove("models/b.png", by="julia")
    back = _add(store, root, "b.png")[0]
    assert (back["result"], back["v"], back["id"]) == ("readded", 2, first[1]["id"])


def test_bad_tags_and_paths_are_refused(root: Path) -> None:
    store = AssetStore(root)
    with pytest.raises(AssetError, match="can't be a tag"):
        _add(store, root, "a.glb", tags=["no spaces"])
    with pytest.raises(AssetError, match="outside the project"):
        store.add([str(root.parent / "elsewhere.glb")], by="x")
    (root / ".geumul").mkdir()
    (root / ".geumul/x.glb").write_bytes(b"x")
    with pytest.raises(AssetError, match="geumul's or git's own"):
        store.add([str(root / ".geumul/x.glb")], by="x")


def test_restore_records_a_new_version_and_keeps_unrecorded_changes(root: Path) -> None:
    store = AssetStore(root)
    aid = _add(store, root, "a.glb")[0]["id"]
    (root / "models/a.glb").write_bytes(b"second")
    _add(store, root, "a.glb")
    (root / "models/a.glb").write_bytes(b"unsaved work")
    with pytest.raises(AssetError, match="no version holds"):
        store.restore(aid, "v1", by="x")
    out = store.restore(aid, "v1", by="x", force=True)
    assert (out["v"], (root / "models/a.glb").read_bytes()) == (3, b"aaaa")
    assert store.versions(aid)[1][-1]["from"] == "v1"
    with pytest.raises(AssetError, match="has no version v9"):
        store.restore(aid, "v9", by="x")


def test_tag_untag_move_and_remove(root: Path) -> None:
    store = AssetStore(root)
    aid = _add(store, root, "a.glb")[0]["id"]
    assert store.tag(aid, ["x", "y", "x"], "j")["changed"] == ["x", "y"]
    assert store.tag(aid, ["x", "z"], "j", untag=True) == {
        "id": aid,
        "path": "models/a.glb",
        "tags": ["y"],
        "changed": ["x"],
    }
    moved = store.move(aid, str(root / "models/sub") + "/", "j")
    assert moved == {"id": aid, "from": "models/a.glb", "path": "models/sub/a.glb", "op": "move"}
    assert store.move(aid, str(root / "models/sub/c.glb"), "j")["op"] == "rename"
    with pytest.raises(AssetError, match="already exists"):
        store.move(aid, str(root / "models/b.png"), "j")
    assert store.remove(aid, by="j", delete_file=True) == {
        "id": aid,
        "path": "models/sub/c.glb",
        "deleted": True,
    }
    with pytest.raises(AssetError, match="was removed"):
        store.tag(aid, ["x"], "j")


def test_gc_sweeps_only_unnamed_objects(root: Path) -> None:
    store = AssetStore(root)
    kept = _add(store, root, "a.glb")[0]["hash"]
    stray = store_object(root, root / "models/b.png").hash
    assert store.gc(dry_run=True)["removed"] == [stray]
    assert has_object(root, stray)
    out = store.gc()
    assert (out["removed"], out["bytes"]) == ([stray], 2)
    assert has_object(root, kept) and not has_object(root, stray)


def test_disk_state_keeps_hashes_outside_the_racy_window(root: Path) -> None:
    store = AssetStore(root)
    _add(store, root, "a.glb", "b.png")
    assert [r["disk"] for r in store.listing()] == ["ok", "ok"]
    cached = json.loads((root / ".geumul/stat-cache.json").read_text())["files"]
    assert set(cached) == {"models/a.glb", "models/b.png"}
    again = AssetStore(root)
    again.listing()
    assert again.disk.hashed == 0  # every stat key still matched
    (root / "models/a.glb").write_bytes(b"bbbb")  # same size, new bytes, mtime now: racy
    fresh = AssetStore(root)
    assert {r["path"]: r["disk"] for r in fresh.listing()} == {
        "models/a.glb": "changed",
        "models/b.png": "ok",
    }
    assert fresh.disk.hashed == 1
    assert "models/a.glb" not in json.loads((root / ".geumul/stat-cache.json").read_text())["files"]
    (root / "models/b.png").unlink()
    assert DiskState(root).status(fresh.resolve("models/b.png"))[0] == "missing"


def test_listing_filters(root: Path) -> None:
    store = AssetStore(root)
    _add(store, root, "a.glb", "b.png", tags=["t"])
    assert [r["name"] for r in store.listing(format=".PNG")] == ["b.png"]
    assert [r["name"] for r in store.listing(query="A.G")] == ["a.glb"]
    assert store.listing(tags=["t", "u"]) == []
    # a.glb isn't a readable model: its stats are None, so it has no clips
    assert [r["stats"] for r in store.listing(animated=False, format="glb")] == [None]
