# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""The Python store against the TypeScript one, while both exist (until phase
4): the TypeScript lock waits on ours, and the TypeScript object store finds
our objects where it looks. Runs the .ts sources with Node's own type
stripping; skipped where Node can't (CI's python job has no Node of its own)."""

from __future__ import annotations

import shutil
import subprocess
from pathlib import Path

import pytest

from geumul.assets.objects import store_object
from geumul.lock import assets_lock, locked

REPO = Path(__file__).resolve().parents[2]


def _node_runs_ts(tmp: Path) -> bool:
    node = shutil.which("node")
    if not node or not (REPO / "src/lock.ts").exists():
        return False
    probe = tmp / "probe.mts"
    probe.write_text("const x: number = 1; console.log(x);\n")
    try:
        return (
            subprocess.run([node, str(probe)], capture_output=True, text=True, timeout=30).stdout
            == "1\n"
        )
    except (OSError, subprocess.TimeoutExpired):
        return False


def test_the_typescript_store_and_ours_agree(tmp_path: Path) -> None:
    if not _node_runs_ts(tmp_path):
        pytest.skip("node can't run the TypeScript sources here")
    script = tmp_path / "ts.mts"
    script.write_text(
        f'import {{ withLockSync, LockedError }} from "{REPO}/src/lock.ts";\n'
        f'import {{ storeObject }} from "{REPO}/src/assets/objects.ts";\n'
        "const [lock, root, file] = process.argv.slice(2);\n"
        "try { withLockSync(lock, () => console.log('took'), 300); }\n"
        "catch (e) { console.log(e instanceof LockedError ? 'waited' : String(e)); }\n"
        "const s = await storeObject(root, file);\n"
        "console.log(s.hash, s.created);\n"
    )
    root = tmp_path / "proj"
    data = tmp_path / "data.bin"
    data.write_bytes(b"same bytes\n")
    ours = store_object(root, data)
    lock = assets_lock(root)

    def ts() -> list[str]:
        r = subprocess.run(
            ["node", str(script), str(lock), str(root), str(data)],
            capture_output=True,
            text=True,
            timeout=60,
        )
        return r.stdout.split("\n")[:2]

    with locked(lock):
        assert ts() == ["waited", f"{ours.hash} false"]
    assert ts() == ["took", f"{ours.hash} false"]


TS_LOG = """
import {{ AssetLog }} from "{repo}/src/assets/log.ts";
const [mode, root] = process.argv.slice(2);
const log = new AssetLog(root);
log.refresh();
if (mode === "write") {{
  const at = "2026-12-06T00:00:00.000Z";
  log.append([
    {{ id: "a_7k2p9qxm", op: "add", at, by: "agent:coder", path: "models/chäir.glb", hash: "1".repeat(64), size: 10, v: 1, note: "first \\u2028 \\"q\\"" }},
    {{ id: "a_7k2p9qxm", op: "tag", at, by: "julia", tag: "Zed" }},
    {{ id: "a_7k2p9qxm", op: "tag", at, by: "julia", tag: "\\u{{1F600}}" }},
    {{ id: "a_7k2p9qxm", op: "tag", at, by: "julia", tag: "\\uFFFD" }},
    {{ id: "a_0000abcd", op: "add", at, by: "julia", path: "b.glb", hash: "2".repeat(64), size: 0, v: 1 }},
    {{ id: "a_0000abcd", op: "move", at, by: "julia", path: "c.glb", was: "b.glb" }},
  ]);
}} else {{
  console.log(JSON.stringify({{ all: log.all(), skipped: log.skipped, refs: [...log.referenced()].sort(), versions: log.all().map((a) => log.versions(a.id)) }}));
}}
"""


def test_the_typescript_log_and_ours_fold_the_same(tmp_path: Path) -> None:
    import json

    from geumul.assets.log import AssetLog, event_line, parse_line

    if not _node_runs_ts(tmp_path):
        pytest.skip("node can't run the TypeScript sources here")
    script = tmp_path / "log.mts"
    script.write_text(TS_LOG.format(repo=REPO))
    root = tmp_path / "proj"
    (root / ".geumul").mkdir(parents=True)
    subprocess.run(["node", str(script), "write", str(root)], check=True, timeout=60)

    log = AssetLog(root)
    log.refresh()
    # Each line TypeScript wrote, written again by us: the same bytes.
    for raw in log.file.read_bytes().splitlines(keepends=True):
        assert event_line(parse_line(raw)).encode() == raw
    log.append(
        [
            {"id": "a_0000abcd", "op": "version", "at": "2026-12-06T00:00:01.000Z", "by": "agent:coder",
             "hash": "3" * 64, "size": 5, "v": 2, "from": "disk", "note": "py ü"},
            {"id": "a_7k2p9qxm", "op": "untag", "at": "2026-12-06T00:00:02.000Z", "by": "julia", "tag": "Zed"},
        ]
    )  # fmt: skip
    with open(log.file, "ab") as f:
        f.write(b'{"bad\xff line\n{"id":"a_7k2p9qxm","op":"tag","tag":"x","size":NaN}\n')
    log.refresh()
    ours = {
        "all": [a.as_json() for a in log.all()],
        "skipped": log.skipped,
        "refs": sorted(log.referenced()),
        "versions": [log.versions(a.id) for a in log.all()],
    }
    theirs = subprocess.run(
        ["node", str(script), "read", str(root)], capture_output=True, text=True, timeout=60
    ).stdout
    assert json.dumps(ours, ensure_ascii=False, separators=(",", ":")) == theirs.strip()
