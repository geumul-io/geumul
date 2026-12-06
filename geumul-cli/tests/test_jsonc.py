# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""scene/jsonc.py against jsonc-parser itself: parse (values, key order,
errors) on the fixture scenes and broken copies of them, and modify() with
formatting at many paths. Skipped where Node can't load jsonc-parser (CI runs it)."""

from __future__ import annotations

import json
import os
import random
import shutil
import subprocess
from pathlib import Path

import pytest

from geumul.js import stringify
from geumul.scene import jsonc

REPO = Path(__file__).resolve().parents[2]
SCENES = sorted((Path(__file__).parent / "fixtures/schema").rglob("*.scene.json"))

NODE = """
const { parse, modify, applyEdits } = require(process.argv[2]);
const c = JSON.parse(require("node:fs").readFileSync(process.argv[3], "utf8"));
const out = { parse: [], mods: [] };
for (const t of c.texts) {
  const errors = [];
  const v = parse(t, errors, { allowTrailingComma: true, disallowComments: false });
  out.parse.push({ v: v === undefined ? null : v, keys: v && typeof v === "object" && !Array.isArray(v) ? Object.keys(v) : null, errors });
}
for (const m of c.mods) {
  try { out.mods.push(applyEdits(m.text, modify(m.text, m.path, m.value, { formattingOptions: { insertSpaces: m.ins, tabSize: m.tab, eol: m.eol } }))); }
  catch (e) { out.mods.push("ERR " + e.message); }
}
console.log(JSON.stringify(out));
"""

EXTRA = [
    '{"a": 1}', "{ \"a\": 1, \"b\": [1,2] }", '{\r\n  "a": 1, // c\r\n  "b": {}\r\n}\r\n', '{\n\t"a": {\n\t\t"x": 1\n\t}\n}\n',
    "{}", "[]", "", "  ", '{"a":}', '{"a" 1}', '{"a":1,}', "[1,,2]", '{"a": "\\u00e9\\ud83d\\ude00", "b": "x\\q"}',
    "/* open", '{"a": 1} x', '{"10": 1, "a": 2, "2": 3}', '{"a": -0.5e3, "b": 1.}', '"str', '{"a": tru}', '{"k": 01}',
]  # fmt: skip
PATHS: list[list[str | int]] = [
    ["lights", "key", "intensity"], ["materials", "m", "roughness"], ["objects", "new"], ["objects", "a", "at"],
    ["camera", "size"], ["newtop"], ["a"], ["b", "c", "d"], ["objects", "a", "at", 1], ["camera", "size", 0], ["x", 0],
]  # fmt: skip
VALUES = [
    4, 0.25, "#fff", [1, 2, 3], {"type": "point", "intensity": 3, "at": [0, 1, 2]}, True, None,
    {"a": {"b": [1, {"c": 2}]}}, "x" * 120,
]  # fmt: skip


def _cases() -> dict:
    rnd = random.Random(7)
    base = [p.read_text() for p in SCENES] + EXTRA
    texts = list(base)
    for t in base[:40]:
        for _ in range(3):
            if t:
                i = rnd.randrange(len(t))
                texts.append(
                    t[:i]
                    + rnd.choice(["", ",", "}", "/*", "//x\n", '"', "\n", "1"])
                    + t[i + rnd.randrange(1, 6) :]
                )
    mods = []
    for t in base:
        for _ in range(6):
            ind = rnd.choice(["  ", "    ", "\t"])
            mods.append({"text": t, "path": rnd.choice(PATHS), "value": rnd.choice(VALUES), "ins": ind != "\t",
                         "tab": len(ind) if ind != "\t" else 1, "eol": "\r\n" if "\r\n" in t else "\n"})  # fmt: skip
    return {"texts": texts, "mods": mods}


def test_parse_and_modify_match_jsonc_parser(tmp_path: Path) -> None:
    lib = REPO / "node_modules/jsonc-parser"
    if not os.environ.get("CI") and (not shutil.which("node") or not lib.exists()):
        pytest.skip("node or jsonc-parser isn't here")
    cases = _cases()
    (tmp_path / "cases.json").write_text(json.dumps(cases))
    (tmp_path / "run.cjs").write_text(NODE)
    r = subprocess.run(["node", str(tmp_path / "run.cjs"), str(lib), str(tmp_path / "cases.json")],
                       capture_output=True, text=True, timeout=120, check=True)  # fmt: skip
    want = json.loads(r.stdout)
    for t, w in zip(cases["texts"], want["parse"], strict=True):
        errs: list[jsonc.ParseError] = []
        v = jsonc.parse(t, errs, allow_trailing_comma=True)
        got = {"v": v, "keys": list(v) if isinstance(v, dict) else None,
               "errors": [{"error": e.error, "offset": e.offset, "length": e.length} for e in errs]}  # fmt: skip
        assert json.loads(stringify(got)) == w, t
    for m, w in zip(cases["mods"], want["mods"], strict=True):
        try:
            got = jsonc.apply_edits(
                m["text"],
                jsonc.modify(
                    m["text"], m["path"], m["value"], jsonc.Formatting(m["ins"], m["tab"], m["eol"])
                ),
            )
        except ValueError as e:
            got = f"ERR {e}"
        assert got == w, (m["path"], m["value"], m["text"][:200])


def test_parse_keeps_javascript_key_order_and_reports_errors() -> None:
    errs: list[jsonc.ParseError] = []
    assert list(jsonc.parse('{"b": 1, "10": 2, "a": 3, "2": 4} // c', errs)) == [
        "2",
        "10",
        "b",
        "a",
    ]
    assert errs == []
    jsonc.parse('{"a": 1,, }', errs)
    assert [jsonc.print_parse_error_code(e.error) for e in errs] == [
        "PropertyNameExpected",
        "ValueExpected",
        "PropertyNameExpected",
        "ValueExpected",
    ]


def test_modify_makes_objects_on_the_way() -> None:
    text = '{\n  "a": { "x": 1 }\n}\n'
    out = jsonc.apply_edits(
        text, jsonc.modify(text, ["b", "c"], [1, 2], jsonc.Formatting(tab_size=2))
    )
    # (jsonc-parser re-flows the neighbour too; edit.py inserts by hand where it can)
    assert (
        out
        == '{\n  "a": {\n    "x": 1\n  },\n  "b": {\n    "c": [\n      1,\n      2\n    ]\n  }\n}\n'
    )
