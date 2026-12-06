# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""The object store: the layout the TypeScript store wrote, so its projects read the same."""

from __future__ import annotations

import hashlib
import os
import time
from pathlib import Path

import pytest

from geumul.assets.objects import (
    has_object,
    hash_file,
    list_objects,
    object_path,
    objects_dir,
    store_object,
    sweep,
)


def _file(tmp_path: Path, name: str, data: bytes) -> Path:
    f = tmp_path / name
    f.write_bytes(data)
    return f


def test_an_object_is_stored_once_by_its_sha256(tmp_path: Path) -> None:
    root = tmp_path / "proj"
    data = b"glTF" + bytes(range(256)) * 5000
    h = hashlib.sha256(data).hexdigest()
    first = store_object(root, _file(tmp_path, "a.glb", data))
    assert (first.hash, first.size, first.created) == (h, len(data), True)
    assert object_path(root, h) == root / ".geumul/objects" / h[:2] / h
    assert object_path(root, h).read_bytes() == data
    again = store_object(root, _file(tmp_path, "b.glb", data))
    assert (again.hash, again.created) == (h, False)
    assert list_objects(root) == [h]
    assert [n for n in os.listdir(objects_dir(root)) if n.endswith(".part")] == []
    assert has_object(root, h) and not has_object(root, "../x")
    assert hash_file(tmp_path / "a.glb") == (h, len(data))


def test_a_hash_that_is_not_one_is_refused(tmp_path: Path) -> None:
    with pytest.raises(ValueError):
        object_path(tmp_path, "../../etc/passwd")


def test_sweep_removes_what_nothing_names_and_old_parts_only(tmp_path: Path) -> None:
    root = tmp_path / "proj"
    keep = store_object(root, _file(tmp_path, "k", b"keep")).hash
    drop = store_object(root, _file(tmp_path, "d", b"drop")).hash
    old = objects_dir(root) / ".old.part"
    new = objects_dir(root) / ".new.part"
    old.write_bytes(b"x")
    new.write_bytes(b"y")
    past = time.time() - 7200
    os.utime(old, (past, past))

    dry = sweep(root, {keep}, dry_run=True)
    assert (dry.removed, dry.bytes, dry.parts) == ([drop], 4, 1)
    assert has_object(root, drop) and old.exists()

    done = sweep(root, {keep})
    assert done.removed == [drop]
    assert list_objects(root) == [keep]
    assert not old.exists() and new.exists()
