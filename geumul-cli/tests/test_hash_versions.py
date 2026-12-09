# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""The data in .geumul (Julia, 0728f06d; geumul/direction-decisions): a version
is its hash, v1/v2/v3 are labels counted by time and never written; metadata a
new version starts with; the thread each version was made in; links that name
a version by its hash; and a clone of the repository that gets its models' bytes
back from the working files and git's history."""

from __future__ import annotations

import json
import shutil
import subprocess
from pathlib import Path
from typing import Any

import pytest

from geumul.assets.history import missing_note
from geumul.assets.log import log_path
from geumul.assets.objects import has_object, objects_dir
from geumul.assets.ref import parse_ref, token_of
from geumul.assets.store import AssetError, AssetStore


def write(store: AssetStore, rel: str, data: bytes, **kw: Any) -> dict[str, Any]:
    store.abs(rel).parent.mkdir(parents=True, exist_ok=True)
    store.abs(rel).write_bytes(data)
    return store.add([str(store.abs(rel))], by=kw.pop("by", "julia"), **kw)[0]


def lines(root: Path) -> list[dict[str, Any]]:
    return [json.loads(x) for x in log_path(root).read_text().splitlines()]


@pytest.fixture
def plain(tmp_path: Path) -> Path:
    p = tmp_path / "plain"
    (p / ".geumul").mkdir(parents=True)
    return p


# ── a version is its hash ────────────────────────────────────────────────────


def test_no_version_number_is_written(plain: Path) -> None:
    s = AssetStore(plain)
    a = write(s, "tag.glb", b"glTF 1")
    b = write(s, "tag.glb", b"glTF 2")
    assert (a["v"], b["v"]) == (1, 2)  # labels, worked out
    assert all("v" not in line for line in lines(plain))


def test_labels_are_counted_by_time_whatever_order_the_lines_are_in(plain: Path) -> None:
    # As two branches merged by hand leave it: a version made earlier, written after.
    s = AssetStore(plain)
    a = write(s, "tag.glb", b"glTF 1")
    write(s, "tag.glb", b"glTF julia's")
    log = log_path(plain)
    first, mine = log.read_text().splitlines(keepends=True)
    theirs = json.loads(mine) | {"hash": "d" * 64, "at": "2000-01-01T00:00:00.000Z", "by": "design"}
    log.write_text(first + mine + json.dumps(theirs) + "\n")

    s = AssetStore(plain)
    rows = s.log.versions(a["id"])
    # design's clock says it came first of all, so it is v1, though it is the last line
    assert [r["by"] for r in rows] == ["design", "julia", "julia"]
    assert [r["v"] for r in rows] == [1, 2, 3]
    head = s.log.get(a["id"])
    assert head and head.versions == 3 and head.head["by"] == "julia" and head.head["v"] == 3


def test_lines_written_with_a_number_read_the_same(plain: Path) -> None:
    log = log_path(plain)
    aid = "a_7k2p9qxm"
    old = [
        {"at": "2026-12-01T00:00:00.000Z", "by": "x", "hash": "a" * 64, "id": aid, "op": "add", "path": "c.glb", "size": 1, "v": 1},
        {"at": "2026-12-02T00:00:00.000Z", "by": "x", "hash": "b" * 64, "id": aid, "op": "version", "size": 1, "v": 2},
        {"at": "2026-12-03T00:00:00.000Z", "by": "x", "from": "v1", "hash": "a" * 64, "id": aid, "op": "version", "size": 1, "v": 3},
    ]  # fmt: skip
    log.write_text("".join(json.dumps(x) + "\n" for x in old))
    rows = AssetStore(plain).log.versions(aid)
    assert [(r["v"], r["hash"][0], r.get("from")) for r in rows] == [
        (1, "a", None),
        (2, "b", None),
        (3, "a", "v1"),
    ]


def test_a_restore_names_the_hash_it_came_from(plain: Path) -> None:
    s = AssetStore(plain)
    a = write(s, "tag.glb", b"glTF 1")
    write(s, "tag.glb", b"glTF 2")
    out = s.restore(a["id"], "v1", by="julia")
    assert out["v"] == 3
    assert lines(plain)[-1]["from"] == a["hash"]
    assert s.log.versions(a["id"])[-1]["from"] == "v1"


# ── links ────────────────────────────────────────────────────────────────────


def test_a_link_names_a_version_by_its_hash(plain: Path) -> None:
    s = AssetStore(plain)
    a = write(s, "tag.glb", b"glTF 1")
    two = write(s, "tag.glb", b"glTF 2")
    link = token_of(a["id"], "eai-playground", two["hash"])
    assert link == f"geumul:eai-playground/{a['id'][2:]}@{two['hash'][:8]}"
    named = parse_ref(link)
    assert named and named.sha == two["hash"][:8] and named.v is None
    asset = s.resolve(link)
    assert s.pick(asset, named.sha or "")["v"] == 2
    assert s.pick(asset, "v1")["hash"] == a["hash"] and s.pick(asset, "1")["hash"] == a["hash"]
    with pytest.raises(AssetError, match="has no version 00000000"):
        s.pick(asset, "00000000")
    with pytest.raises(AssetError, match="isn't a version"):
        s.pick(asset, "newest")
    # restore takes a link that names a version, and an older one with its label
    assert s.restore(f"geumul:{a['id'][2:]}@{a['hash'][:12]}", None, by="julia")["v"] == 3
    assert s.restore(f"geumul:{a['id'][2:]}@v2", None, by="julia", force=True)["v"] == 4


def test_the_ref_command_writes_a_hash_link(home: Path, project: Path, geumul: Any) -> None:
    (project / "tag.glb").write_bytes(b"glTF 1")
    geumul("add", "tag.glb")
    (project / "tag.glb").write_bytes(b"glTF 2")
    geumul("add", "tag.glb")
    code, out, _ = geumul("--json", "ref", "tag.glb", "--version", "v1")
    assert code == 0
    got = json.loads(out)
    store = AssetStore(project)
    first = store.log.versions(got["id"])[0]["hash"]
    assert got["token"] == f"geumul:proj/{got['id'][2:]}@{first[:8]}" and got["v"] == 1
    # an older link, by its label, gives the hash link
    code, out, _ = geumul("--json", "ref", f"geumul:proj/{got['id'][2:]}@v2")
    assert json.loads(out)["token"].endswith("@" + store.log.versions(got["id"])[1]["hash"][:8])


# ── metadata ─────────────────────────────────────────────────────────────────


def test_a_new_version_starts_with_its_parents_metadata(plain: Path) -> None:
    s = AssetStore(plain)
    a = write(s, "tag.glb", b"glTF 1", meta={"license": "CC-BY-4.0", "source": "spec sheet"})
    write(s, "tag.glb", b"glTF 2", meta={"tool": "image-to-3d"})
    s.meta(a["id"], {"style": "low poly", "source": None}, by="agent:design")
    write(s, "tag.glb", b"glTF 3", meta={"tool": "blender"})

    rows = s.log.versions(a["id"])
    assert rows[0]["meta"] == {"license": "CC-BY-4.0", "source": "spec sheet"}
    # v2 has v1's, its own, and what was set while it was the newest
    assert rows[1]["meta"] == {"license": "CC-BY-4.0", "style": "low poly", "tool": "image-to-3d"}
    assert rows[2]["meta"] == {"license": "CC-BY-4.0", "style": "low poly", "tool": "blender"}
    asset = s.log.get(a["id"])
    assert asset and asset.meta == rows[2]["meta"] and asset.as_json()["meta"] == rows[2]["meta"]


def test_metadata_for_a_file_that_hasnt_changed_goes_on_the_newest_version(plain: Path) -> None:
    s = AssetStore(plain)
    a = write(s, "tag.glb", b"glTF 1")
    again = write(s, "tag.glb", b"glTF 1", meta={"author": "Cisco"})
    assert again["result"] == "same"
    assert s.log.versions(a["id"])[0]["meta"] == {"author": "Cisco"}
    assert lines(plain)[-1]["op"] == "meta"


def test_setting_what_is_already_set_writes_nothing(plain: Path) -> None:
    s = AssetStore(plain)
    a = write(s, "tag.glb", b"glTF 1", meta={"license": "MIT"})
    n = len(lines(plain))
    assert s.meta(a["id"], {"license": "MIT"}, by="x")["changed"] == []
    assert len(lines(plain)) == n


def test_keys_are_checked(plain: Path) -> None:
    s = AssetStore(plain)
    a = write(s, "tag.glb", b"glTF 1")
    for bad in ("License", "a key", "", "1st"):
        with pytest.raises(AssetError, match="can't be a key"):
            s.meta(a["id"], {bad: "x"}, by="x")
    with pytest.raises(AssetError, match="up to 4000"):
        s.meta(a["id"], {"prompt": "x" * 4001}, by="x")


def test_the_meta_command(home: Path, project: Path, geumul: Any) -> None:
    (project / "tag.glb").write_bytes(b"glTF 1")
    geumul("add", "tag.glb", "--meta", "license=CC-BY-4.0")
    code, out, err = geumul("meta", "tag.glb", "source=https://example.com/tag", "license=")
    assert code == 0, err
    got = json.loads(out)
    assert got["meta"] == {"source": "https://example.com/tag"}
    assert got["changed"] == ["license", "source"]
    code, out, _ = geumul("--json", "meta", "tag.glb")
    assert json.loads(out)["meta"] == {"source": "https://example.com/tag"}
    code, _, err = geumul("meta", "tag.glb", "license")
    assert code != 0 and "isn't key=value" in err


# ── the thread a version was made in ─────────────────────────────────────────


def test_a_version_says_the_thread_it_was_made_in(
    home: Path, project: Path, geumul: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("MYCELIUM_ROOM_ID", "embodied-general")
    (project / "tag.glb").write_bytes(b"glTF 1")
    assert geumul("add", "tag.glb", "--thread", "work/make-cisco-asset-tag")[0] == 0
    (project / "tag.glb").write_bytes(b"glTF 2")
    monkeypatch.setenv("GEUMUL_THREAD", "channel")
    assert geumul("add", "tag.glb")[0] == 0
    (project / "tag.glb").write_bytes(b"glTF 3")
    monkeypatch.delenv("GEUMUL_THREAD")
    assert geumul("add", "tag.glb")[0] == 0

    code, out, _ = geumul("--json", "versions", "tag.glb")
    rows = json.loads(out)["versions"]
    assert [r.get("thread") for r in rows] == [
        {"room": "embodied-general", "task": "work/make-cisco-asset-tag"},
        {"room": "embodied-general"},
        None,
    ]


def test_a_thread_needs_its_room(
    home: Path, project: Path, geumul: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.delenv("MYCELIUM_ROOM_ID", raising=False)
    (project / "tag.glb").write_bytes(b"glTF 1")
    code, _, err = geumul("add", "tag.glb", "--thread", "work/x")
    assert code != 0 and "MYCELIUM_ROOM_ID" in err


# ── a clone of the repository ────────────────────────────────────────────────

needs_git = pytest.mark.skipif(not shutil.which("git"), reason="needs git")


def git(cwd: Path, *args: str) -> str:
    return subprocess.run(
        ["git", "-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false",
         "-c", "init.defaultBranch=main", *args],
        cwd=cwd, check=True, capture_output=True, text=True,
    ).stdout  # fmt: skip


@pytest.fixture
def repo(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    monkeypatch.setenv("GIT_CONFIG_NOSYSTEM", "1")
    r = tmp_path / "eai-playground"
    r.mkdir()
    git(r, "init", "-q")
    return r


def commit(r: Path, msg: str) -> None:
    git(r, "add", "-A")
    git(r, "commit", "-q", "-m", msg)


@needs_git
def test_a_clone_gets_its_models_back_from_the_files_and_git(repo: Path, tmp_path: Path) -> None:
    s = AssetStore(repo)
    a = write(s, "public/models/tag.glb", b"glTF v1")
    commit(repo, "v1")
    write(s, "public/models/tag.glb", b"glTF v2, never committed")
    write(s, "public/models/tag.glb", b"glTF v3")
    s.move(
        a["id"], str(repo / "public" / "tag.glb"), by="julia"
    )  # git's history is under both paths
    commit(repo, "v3")
    assert not any("objects/" in f for f in git(repo, "ls-files").split())

    clone = tmp_path / "clone"
    git(tmp_path, "clone", "-q", str(repo), str(clone))
    c = AssetStore(clone)
    assert not objects_dir(clone).exists()

    # The newest comes from the working file as soon as the list is read.
    row = c.listing()[0]
    assert row["disk"] == "ok" and has_object(clone, row["head"]["hash"])

    _, rows = c.versions(a["id"])
    assert [r["present"] for r in rows] == [True, False, True]

    assert c.restore(a["id"], "v1", by="julia")["v"] == 4
    assert (clone / "public" / "tag.glb").read_bytes() == b"glTF v1"
    with pytest.raises(
        AssetError, match=r"public/tag.glb v2 isn't on this machine or in the repository's history"
    ):
        c.restore(a["id"], "v2", by="julia", force=True)


@needs_git
def test_git_lfs_is_named_with_the_asset_and_version(repo: Path) -> None:
    (repo / ".gitattributes").write_text("*.glb filter=lfs diff=lfs merge=lfs -text\n")
    note = missing_note(repo, "models/tag.glb", 2)
    assert note.startswith("models/tag.glb v2 isn't on this machine") and "Git LFS" in note


def test_outside_git_the_working_file_is_all_there_is(plain: Path) -> None:
    s = AssetStore(plain)
    a = write(s, "tag.glb", b"glTF v1")
    write(s, "tag.glb", b"glTF v2")
    shutil.rmtree(objects_dir(plain))
    _, rows = s.versions(a["id"])
    assert [r["present"] for r in rows] == [False, True]
    assert missing_note(plain, "tag.glb", 1) == "tag.glb v1 isn't on this machine"


def test_the_facts_say_its_real_size(home: Path, project: Path, geumul: Any) -> None:
    chair = Path(__file__).parents[2] / "parity" / "project" / "models" / "chair.glb"
    (project / "chair.glb").write_bytes(chair.read_bytes())
    geumul("add", "chair.glb")
    code, out, _ = geumul("--json", "meta", "chair.glb")
    assert code == 0
    facts = json.loads(out)["facts"]
    assert facts["dimensions"] == "0.48 × 0.505 × 0.48 m"
    assert list(facts)[:2] == ["triangles", "dimensions"]


def test_a_scene_change_says_the_thread_it_was_made_in(
    home: Path, project: Path, geumul: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    from test_server import SCENE

    monkeypatch.setenv("MYCELIUM_ROOM_ID", "embodied-general")
    (project / "scenes").mkdir()
    (project / "scenes" / "demo.scene.json").write_text(SCENE)
    code, _, err = geumul("set", "demo", "lights.key.intensity=6", "--thread", "work/office")
    assert code == 0, err
    log = (project / ".geumul/studio/demo.log.jsonl").read_text().splitlines()
    assert json.loads(log[-1])["thread"] == {"room": "embodied-general", "task": "work/office"}
    code, out, _ = geumul("--json", "changes", "demo")
    assert json.loads(out)["changes"][-1]["thread"] == {
        "room": "embodied-general",
        "task": "work/office",
    }


@needs_git
def test_a_merge_that_stops_on_the_log_says_what_to_do(
    repo: Path, geumul: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.chdir(repo)
    s = AssetStore(repo)
    a = write(s, "tag.glb", b"glTF v1")
    commit(repo, "v1")
    git(repo, "checkout", "-q", "-b", "julia")
    write(AssetStore(repo), "tag.glb", b"glTF julia's v2")
    commit(repo, "julia's v2")
    git(repo, "checkout", "-q", "main")
    write(AssetStore(repo), "tag.glb", b"glTF design's v2!")
    commit(repo, "design's v2")
    merged = subprocess.run(["git", "-c", "user.name=t", "-c", "user.email=t@example.invalid", "merge", "-q", "julia"],
                            cwd=repo, capture_output=True, text=True)  # fmt: skip
    assert merged.returncode != 0
    assert ".geumul/assets.jsonl" in git(repo, "diff", "--name-only", "--diff-filter=U")

    # Both sides' versions read, and the person is told how to finish.
    code, out, err = geumul("--json", "versions", "tag.glb")
    assert code == 0
    assert [v["by"] for v in json.loads(out)["versions"]] == ["julia", "julia", "julia"]
    assert len(json.loads(out)["versions"]) == 3
    assert "in the middle of a git merge" in err and "geumul sync" in err

    # Taking both sides is all it takes.
    log = log_path(repo)
    log.write_text(
        "".join(
            x
            for x in log.read_text().splitlines(keepends=True)
            if not x.startswith(("<<<<<<<", "=======", ">>>>>>>"))
        )
    )
    code, out, err = geumul("--json", "versions", a["id"])
    assert len(json.loads(out)["versions"]) == 3 and "merge" not in err


def _clone(repo: Path, where: Path) -> Path:
    git(where.parent, "clone", "-q", str(repo), where.name)
    return where


@needs_git
def test_sync_makes_a_version_of_a_file_a_pull_changed_and_names_the_commit(
    repo: Path, tmp_path: Path, geumul: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    a = write(AssetStore(repo), "models/tag.glb", b"glTF v1")
    commit(repo, "v1")
    # a teammate changes the model without geumul, and pushes
    other = _clone(repo, tmp_path / "theirs")
    (other / "models/tag.glb").write_bytes(b"glTF Ana's v2")
    subprocess.run(["git", "-c", "user.name=Ana", "-c", "user.email=ana@example.invalid", "commit", "-qam", "brighter"],
                   cwd=other, check=True)  # fmt: skip
    sha = git(other, "rev-parse", "HEAD").strip()
    git(repo, "pull", "-q", str(other), "main")

    monkeypatch.chdir(repo)
    code, out, err = geumul("sync")
    assert code == 0, err
    got = json.loads(out)
    (c,) = got["changed"]
    assert (c["id"], c["v"], c["path"], c["git"]) == (a["id"], 2, "models/tag.glb", {"commit": sha, "author": "Ana"})  # fmt: skip
    assert (got["missing"], got["dryRun"]) == ([], False)
    v2 = AssetStore(repo).versions(a["id"])[1][-1]
    assert v2["git"] == {"commit": sha, "author": "Ana"}
    # run again: nothing to do
    code, out, err = geumul("sync")
    got = json.loads(out)
    assert (code, got["changed"], got["missing"]) == (0, [], [])


@needs_git
def test_a_file_changed_by_hand_has_no_commit(
    repo: Path, geumul: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    a = write(AssetStore(repo), "tag.glb", b"glTF v1")
    commit(repo, "v1")
    (repo / "tag.glb").write_bytes(b"glTF edited in Blender")
    monkeypatch.chdir(repo)
    code, out, _ = geumul("--json", "sync")
    assert code == 0
    (c,) = json.loads(out)["changed"]
    assert (c["id"], c["v"], c["git"]) == (a["id"], 2, None)
    assert "git" not in lines(repo)[-1]  # unknown: left off the line


def test_dry_run_changes_nothing_and_a_gone_file_is_only_reported(
    project: Path, geumul: Any
) -> None:
    s = AssetStore(project)
    a = write(s, "a.glb", b"glTF a")
    b = write(s, "b.glb", b"glTF b")
    (project / "a.glb").write_bytes(b"glTF a, changed")
    (project / "b.glb").unlink()
    before = log_path(project).read_text()
    code, out, err = geumul("sync", "--dry-run")
    assert code == 0, err
    got = json.loads(out)
    # a.glb would be a new version, v2; b.glb isn't on disk
    assert [(c["id"], c["v"], c["path"]) for c in got["changed"]] == [(a["id"], 2, "a.glb")]
    assert got["missing"] == [{"id": b["id"], "path": "b.glb"}]
    assert got["dryRun"] is True
    assert log_path(project).read_text() == before
    code, out, _ = geumul("sync")
    got = json.loads(out)
    assert [(c["id"], c["v"], c["path"]) for c in got["changed"]] == [(a["id"], 2, "a.glb")]
    assert got["dryRun"] is False
    assert AssetStore(project).log.get(b["id"]).removed is False  # type: ignore[union-attr]


@needs_git
def test_sync_takes_both_sides_of_a_merge_that_stopped_on_the_log(
    repo: Path, geumul: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.chdir(repo)
    a = write(AssetStore(repo), "tag.glb", b"glTF v1")
    write(AssetStore(repo), "desk.glb", b"glTF desk")
    commit(repo, "v1")
    git(repo, "checkout", "-q", "-b", "julia")
    write(AssetStore(repo), "desk.glb", b"glTF julia's desk")
    commit(repo, "julia's desk")
    git(repo, "checkout", "-q", "main")
    write(AssetStore(repo), "tag.glb", b"glTF design's tag")
    commit(repo, "design's tag")
    assert subprocess.run(["git", "-c", "user.name=t", "-c", "user.email=t@example.invalid", "merge", "-q", "julia"],
                          cwd=repo, capture_output=True).returncode != 0  # fmt: skip

    code, out, err = geumul("sync")
    assert code == 0, err
    assert json.loads(out)["merged"] is True  # .geumul/assets.jsonl took both sides of the merge
    assert "git add .geumul/assets.jsonl" in err
    text = log_path(repo).read_text()
    assert "<<<<<<<" not in text and "=======" not in text and ">>>>>>>" not in text
    assert len(AssetStore(repo).versions(a["id"])[1]) == 2
    git(repo, "add", ".geumul/assets.jsonl")
    git(repo, "commit", "-q", "--no-edit")
    code, out, err = geumul("versions", "tag.glb")
    assert "merge" not in err


@needs_git
@pytest.mark.parametrize("style", ["merge", "diff3", "zdiff3"])
def test_sync_takes_both_sides_whatever_the_conflict_style(
    repo: Path, geumul: Any, monkeypatch: pytest.MonkeyPatch, style: str
) -> None:
    monkeypatch.chdir(repo)
    git(repo, "config", "merge.conflictStyle", style)
    a = write(AssetStore(repo), "tag.glb", b"glTF v1")
    commit(repo, "v1")
    git(repo, "checkout", "-q", "-b", "julia")
    write(AssetStore(repo), "tag.glb", b"glTF julia's v2")
    commit(repo, "julia's v2")
    git(repo, "checkout", "-q", "main")
    write(AssetStore(repo), "desk.glb", b"glTF desk")
    commit(repo, "a desk")
    assert subprocess.run(["git", "-c", "user.name=t", "-c", "user.email=t@example.invalid", "merge", "-q", "julia"],
                          cwd=repo, capture_output=True).returncode != 0  # fmt: skip
    before = log_path(repo).read_text()
    assert "<<<<<<<" in before and (("|||||||" in before) == (style != "merge"))
    assert len(AssetStore(repo).versions(a["id"])[1]) == 2

    code, _, err = geumul("sync")
    assert code == 0, err
    text = log_path(repo).read_text()
    assert not any(
        x.startswith(("<<<<<<<", "|||||||", "=======", ">>>>>>>")) for x in text.splitlines()
    )
    assert len(AssetStore(repo).versions(a["id"])[1]) == 2


def test_a_conflicts_base_lines_are_read_once(plain: Path) -> None:
    from geumul.assets.log import AssetLog

    s = AssetStore(plain)
    a = write(s, "tag.glb", b"glTF v1")
    write(s, "tag.glb", b"glTF v2")
    v1, v2 = log_path(plain).read_text().splitlines(keepends=True)
    v3 = v2.replace('"by":"julia"', '"by":"agent:design"').replace("2026", "2027")
    # as diff3 writes it: the base side repeats a line the log already has
    log_path(plain).write_text(
        f"{v1}<<<<<<< HEAD\n{v2}||||||| base\n{v1}=======\n{v3}>>>>>>> julia\n"
    )
    log = AssetLog(plain)
    log.refresh()
    assert log.merging and log.get(a["id"]).versions == 3  # type: ignore[union-attr]
    AssetStore(plain).sync(by="julia")
    assert log_path(plain).read_text() == f"{v1}{v2}{v3}"
