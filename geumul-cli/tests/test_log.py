# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""The asset log: the lines the TypeScript store wrote, folded the way it folded them."""

from __future__ import annotations

import json
import os
from pathlib import Path

from geumul.assets.log import AssetLog, event_line, log_path
from geumul.assets.ref import new_id, parse_ref, token_of

A = "a_7k2p9qxm"
B = "a_0000abcd"
H1, H2 = "1" * 64, "2" * 64


def ev(**kw) -> dict:
    return {"at": "2026-12-06T00:00:00.000Z", "by": "julia", **kw}


def test_a_line_is_written_as_json_stringify_writes_it_keys_sorted() -> None:
    line = event_line(
        {
            "op": "add",
            "id": A,
            "path": 'models/chäir "x".glb',
            "v": 1,
            "size": 3,
            "hash": H1,
            "by": "j",
            "at": "t",
            "note": None,
        }
    )
    assert (
        line
        == '{"at":"t","by":"j","hash":"'
        + H1
        + '","id":"a_7k2p9qxm","op":"add","path":"models/chäir \\"x\\".glb","size":3,"v":1}\n'
    )


def test_the_fold(tmp_path: Path) -> None:
    log = AssetLog(tmp_path)
    assert log.refresh() is False
    log.append([ev(op="add", id=A, path="chair.glb", hash=H1, size=10, v=1, note="first")])
    log.append(
        [
            ev(op="version", id=A, hash=H2, size=12, v=2, **{"from": "disk"}),
            ev(op="tag", id=A, tag="hero"),
            ev(op="tag", id=A, tag="b"),
        ]
    )
    a = log.get(A)
    assert a is not None
    assert a.as_json() == {
        "id": A, "path": "chair.glb",
        "head": {"v": 2, "hash": H2, "size": 12, "at": "2026-12-06T00:00:00.000Z", "by": "julia", "from": "disk"},
        "versions": 2, "tags": ["b", "hero"], "removed": False,
        "createdAt": "2026-12-06T00:00:00.000Z", "updatedAt": "2026-12-06T00:00:00.000Z", "updatedBy": "julia", "meta": {},
    }  # fmt: skip
    assert [v["v"] for v in log.versions(A)] == [1, 2]
    assert list(log.versions(A)[0]) == ["v", "hash", "size", "at", "by", "note", "meta"]
    assert log.referenced() == {H1, H2}
    assert log.at_path("chair.glb") is a

    log.append(
        [ev(op="move", id=A, path="props/chair.glb", was="chair.glb"), ev(op="remove", id=A)]
    )
    assert log.at_path("chair.glb") is None and log.at_path("props/chair.glb") is None
    assert log.in_use() == [] and log.last_at_path("props/chair.glb") is a
    log.append([ev(op="add", id=A, path="props/chair.glb", hash=H1, size=10, v=3)])
    assert log.at_path("props/chair.glb").versions == 3  # type: ignore[union-attr]
    assert log.folds == 1 and log.appends == 4


def test_only_what_was_appended_is_read_and_a_half_line_waits(tmp_path: Path) -> None:
    log = AssetLog(tmp_path)
    log.append([ev(op="add", id=A, path="a.glb", hash=H1, size=1, v=1)])
    line = event_line(ev(op="add", id=B, path="b.glb", hash=H2, size=1, v=1)).encode()
    with open(log_path(tmp_path), "ab") as f:
        f.write(line[:20])
    assert log.refresh() is False and log.get(B) is None
    with open(log_path(tmp_path), "ab") as f:
        f.write(line[20:])
    assert log.refresh() is True and log.touched == {B} and log.folds == 1


def test_bad_lines_are_skipped_as_json_parse_would(tmp_path: Path) -> None:
    f = log_path(tmp_path)
    f.parent.mkdir(parents=True)
    good = event_line(ev(op="add", id=A, path="a.glb", hash=H1, size=1, v=1))
    f.write_text(
        "not json\n"
        + json.dumps(ev(op="add", id=B, path="b.glb", hash=H2, size=float("nan"), v=1)) + "\n"  # NaN: JSON.parse refuses it
        + '["a list"]\n'
        + json.dumps(ev(op="tag", id="a_zzzzzzzz", tag="x")) + "\n"  # never added
        + json.dumps(ev(op="add", id="a_ILLEGAL1", path="c", hash=H1, v=1)) + "\n"
        + json.dumps(ev(op="add", id=B, path="b.glb", hash=H2, v=True)) + "\n"  # v isn't read: a version is its hash
        + good
    )  # fmt: skip
    log = AssetLog(tmp_path)
    log.refresh()
    assert [a.id for a in log.all()] == [B, A]
    assert log.skipped == 5


def test_a_different_file_is_folded_afresh(tmp_path: Path) -> None:
    log = AssetLog(tmp_path)
    log.append([ev(op="add", id=A, path="a.glb", hash=H1, size=1, v=1)])
    f = log_path(tmp_path)
    # Replaced (a git checkout): a new inode with other contents.
    tmp = f.with_name("x")
    tmp.write_text(event_line(ev(op="add", id=B, path="b.glb", hash=H2, size=1, v=1)) * 3)
    os.replace(tmp, f)
    assert log.refresh() is True and log.touched is None
    assert [a.id for a in log.all()] == [B] and log.folds == 2
    f.unlink()
    assert log.refresh() is True and log.all() == []


def test_ids_and_tokens() -> None:
    ids = {new_id() for _ in range(200)}
    assert all(len(i) == 10 and parse_ref(i) == (i, None, None) for i in ids)
    assert parse_ref(" geumul:7k2p9qxm@v3 ") == (A, 3, None)
    assert parse_ref("a_7k2p9qxm\n") == (A, None, None)
    assert (
        parse_ref("a_7k2p9qxmx") is None
        and parse_ref("models/a.glb") is None
        and parse_ref("geumul:7k2p9qxm@v٣") is None
    )
    assert token_of(A) == "geumul:7k2p9qxm" and token_of(A, sha=H1) == f"geumul:7k2p9qxm@{H1[:8]}"
