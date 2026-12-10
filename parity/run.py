#!/usr/bin/env -S uv run --script
# /// script
# requires-python = ">=3.12"
# dependencies = ["jsonschema>=4.23", "pillow>=11", "websockets>=14"]
# ///
# SPDX-License-Identifier: Apache-2.0
"""geumul's parity suite: runs a geumul against the fixtures in parity/ and says
where it differs from the goldens, first recorded from the TypeScript geumul
the Python one replaced. See parity/README.md.

    uv run parity/run.py                          check the checkout's (bin/geumul)
    uv run parity/run.py --geumul geumul          check the geumul on PATH
    uv run parity/run.py --record                 record the goldens afresh
    uv run parity/run.py --only cli -k add        compare only CLI cases named like "add"
"""

from __future__ import annotations

import argparse
from typing import Any
import getpass
import hashlib
import http.client
import io
import json
import math
import os
import re
import shlex
import shutil
import signal
import subprocess
import sys
import tempfile
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
REPO = HERE.parent
GOLDEN = HERE / "golden"
SCHEMA = REPO / "schema" / "scene.schema.json"
sys.path.insert(0, str(HERE))
from cases import CASES

PARTS = ["schema", "cli", "render", "api", "ws"]

# Settings only the Python geumul has. TS is being deleted, so its goldens
# won't gain them: `geumul config` may list these on top of the golden's, and
# nothing else. Each needs a reason; keep the list short.
ALLOWED_SETTINGS = {
    "update.channel": "`geumul update`'s channel, stable or nightly (release plan, phase 1)",
    "update.check": "whether commands say once a day that an update is out (release plan, phase 1)",
    "tools.blender": "where Blender is, found or fetched by `geumul install` (release plan, phase 1)",
}
NEW_SETTING = re.compile(r"^stdout\.settings\.(.+): not in the golden ")

# ── images ────────────────────────────────────────────────────────────────
# How far a picture may be from its golden (see README.md, "Pictures"): a pixel
# differs when a channel is more than `pixel` apart (0-255); a picture differs
# when more than `share` of its pixels do, or its mean difference is more than
# `mean`.
#
#   strict  --clean renders: no text, so the same on every Chromium build we
#           tried (bit for bit); a light 10% brighter is 0.05% of pixels
#   lossy   WebP thumbnails and strips: the encoder may change with Chromium
#   text    pictures with labels (a sheet, the caption): glyph edges differ
#           between Chromium builds, up to 0.7% of a sheet's pixels
#
# --pictures loose (the default off Linux, where Chromium draws on the GPU,
# not SwiftShader) compares every picture as text.
TOLERANCE = {
    "strict": {"pixel": 2, "share": 0.0001, "mean": 0.01},
    "lossy": {"pixel": 8, "share": 0.002, "mean": 0.1},
    "text": {"pixel": 24, "share": 0.015, "mean": 1.0},
}
# Every comparison's (share, mean), for the summary -v prints.
IMAGE_STATS: list[tuple[str, float, float]] = []


def image_diff(
    golden: bytes,
    actual: bytes,
    mask_bottom: float = 0.0,
    name: str = "",
    tolerance: str = "strict",
) -> str | None:
    """None when the pictures match within the tolerance, else why not."""
    t = TOLERANCE[tolerance]
    from PIL import Image, ImageChops

    a = Image.open(io.BytesIO(golden)).convert("RGBA")
    b = Image.open(io.BytesIO(actual)).convert("RGBA")
    if a.size != b.size:
        return f"size {b.size[0]}x{b.size[1]}, golden {a.size[0]}x{a.size[1]}"
    if mask_bottom:
        keep = (0, 0, a.size[0], round(a.size[1] * (1 - mask_bottom)))
        a, b = a.crop(keep), b.crop(keep)
    bands = ImageChops.difference(a, b).split()
    d = bands[0]
    for band in bands[1:]:
        d = ImageChops.lighter(d, band)
    hist = d.histogram()
    total = sum(hist)
    over = sum(hist[t["pixel"] + 1 :])
    mean = sum(i * n for i, n in enumerate(hist)) / total
    IMAGE_STATS.append((name, over / total, mean))
    if over / total > t["share"] or mean > t["mean"]:
        return f"{over / total:.3%} of pixels differ by more than {t['pixel']} (allowed {t['share']:.2%}); mean difference {mean:.3f} (allowed {t['mean']}; {tolerance})"
    return None


# ── JSONC (the scene format allows comments and trailing commas) ─────────────
def jsonc(text: str):
    out, i, n = [], 0, len(text)
    while i < n:
        c = text[i]
        if c == '"':
            j = i + 1
            while j < n and text[j] != '"':
                j += 2 if text[j] == "\\" else 1
            out.append(text[i : j + 1])
            i = j + 1
        elif text.startswith("//", i):
            i = text.find("\n", i) if "\n" in text[i:] else n
        elif text.startswith("/*", i):
            end = text.find("*/", i + 2)
            if end == -1:
                raise ValueError("a comment isn't closed")
            i = end + 2
        else:
            out.append(c)
            i += 1
    stripped = re.sub(r",(\s*[}\]])", r"\1", "".join(out))
    return json.loads(stripped)


# ── normalising: what changes from run to run ───────────────────────────────
VOLATILE_KEYS = {
    "ms",
    "startMs",
    "cold",
    "serverStarted",
    "browser",
    "stamp",
    "home",
    "reused",
    "mtime",
    "addedAt",
}
VOLATILE = "<volatile>"
ISO_TIME = re.compile(r"\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z")
ID_BODY = "[0-9a-hjkmnp-tv-z]{8}"
ASSET_ID = re.compile(rf"(?<![\w])a_({ID_BODY})(?![\w])")
#: A token, with its project (geumul:parity-project/<id>) or in the older form: the project stays.
TOKEN = re.compile(rf"geumul:((?:[a-z0-9-]+/)?)({ID_BODY})(?![0-9a-z])")
#: A move's id (geumul mv): random, so numbered as ids are, in their own count.
MOVE_ID = re.compile(r"(?<![\w])m_([0-9a-f]{10})(?![\w])")
DURATION = re.compile(r"(?<![\w.])\d+ms\b")


class Normaliser:
    """Turns one run's output into what any run would print: paths, ports,
    times, ids and durations become placeholders. Ids keep their identity:
    the first id seen is a_<1>, the next a_<2>, in every run."""

    def __init__(self) -> None:
        self.paths: list[tuple[str, str]] = []
        self.ids: dict[str, int] = {}
        self.moves: dict[str, int] = {}
        self.port: int | None = None
        self.version: str | None = None
        self.login = getpass.getuser().lower()

    def add_path(self, path: Path, name: str) -> None:
        for p in {str(path), os.path.realpath(path)}:
            self.paths.append((p, name))
        self.paths.sort(key=lambda x: -len(x[0]))

    def _id(self, body: str) -> str:
        if body not in self.ids:
            self.ids[body] = len(self.ids) + 1
        return f"<{self.ids[body]}>"

    def text(self, s: str) -> str:
        for p, name in self.paths:
            s = s.replace(p, name)
        if self.port:
            s = s.replace(f"127.0.0.1:{self.port}", "127.0.0.1:<port>").replace(
                f"localhost:{self.port}", "localhost:<port>"
            )
        s = ISO_TIME.sub("<time>", s)
        s = ASSET_ID.sub(lambda m: "a_" + self._id(m.group(1)), s)
        s = TOKEN.sub(lambda m: "geumul:" + m.group(1) + self._id(m.group(2)), s)
        s = MOVE_ID.sub(lambda m: f"m_<{self.moves.setdefault(m.group(1), len(self.moves) + 1)}>", s)
        if self.version and s == self.version:
            s = "<version>"
        if s == self.login:
            s = "<login>"
        return s

    def stderr(self, line: str) -> str:
        return DURATION.sub("<n>ms", self.text(line))

    def value(self, v, key: str | None = None):
        if key in VOLATILE_KEYS:
            return VOLATILE
        if isinstance(v, dict):
            return {self.text(k): self.value(x, k) for k, x in v.items()}
        if isinstance(v, list):
            return [self.value(x) for x in v]
        if isinstance(v, str):
            return self.text(v)
        if key == "port" and isinstance(v, int) and v == self.port:
            return "<port>"
        return v


# ── comparing ─────────────────────────────────────────────────────────────
def compare(golden, actual, where: str = "") -> list[str]:
    """Every difference between two normalised JSON values. Numbers compare
    as numbers (1 == 1.0), within a hair for floats; "<volatile>" in the golden
    matches anything present."""
    here = where or "(top)"
    if golden == VOLATILE:
        return []
    if isinstance(golden, dict) and isinstance(actual, dict):
        out = []
        for k in golden.keys() - actual.keys():
            out.append(f"{where}.{k}: missing")
        for k in actual.keys() - golden.keys():
            out.append(f"{where}.{k}: not in the golden ({json.dumps(actual[k])[:80]})")
        for k in golden.keys() & actual.keys():
            out += compare(golden[k], actual[k], f"{where}.{k}")
        return out
    if isinstance(golden, list) and isinstance(actual, list):
        if len(golden) != len(actual):
            return [
                f"{here}: {len(actual)} items, golden {len(golden)}: {json.dumps(actual)[:160]}"
            ]
        out = []
        for i, (g, a) in enumerate(zip(golden, actual)):
            out += compare(g, a, f"{where}[{i}]")
        return out
    if isinstance(golden, bool) or isinstance(actual, bool):
        return (
            []
            if golden is actual
            else [f"{here}: {json.dumps(actual)}, golden {json.dumps(golden)}"]
        )
    if isinstance(golden, (int, float)) and isinstance(actual, (int, float)):
        if golden == actual or math.isclose(
            golden, actual, rel_tol=1e-9, abs_tol=1e-12
        ):
            return []
    elif golden == actual:
        return []
    return [f"{here}: {json.dumps(actual)[:160]}, golden {json.dumps(golden)[:160]}"]


def shape(v):
    """A value's shape: its keys and their types, not their values. A list's
    shape is its first item's."""
    if isinstance(v, dict):
        return {k: shape(x) for k, x in v.items()}
    if isinstance(v, list):
        return [shape(v[0])] if v else []
    return (
        type(v).__name__
        if not isinstance(v, (int, float)) or isinstance(v, bool)
        else "number"
    )


def line_kind(line: str) -> str:
    """The shape of a stderr line: its kind, and for a timing line its command."""
    m = re.match(r"\[geumul\] (error|warn|note):", line)
    if m:
        return m.group(1)
    m = re.match(r"\[geumul\] ([a-z][a-z ]*?) · <n>ms", line)
    if m:
        return f"timing:{m.group(1)}"
    return "other" if not line.startswith("[geumul] ") else "info"


# ── the run ───────────────────────────────────────────────────────────────
class Fail(Exception):
    pass


class Run:
    def __init__(self, args) -> None:
        self.args = args
        self.geumul = shlex.split(args.geumul)
        self.work = Path(tempfile.mkdtemp(prefix="geumul-parity-"))
        self.home = self.work / "home"
        self.project = self.work / "parity-project"
        self.schema_project = self.work / "schema-project"
        self.norm = Normaliser()
        self.norm.add_path(self.project, "<project>")
        self.norm.add_path(self.schema_project, "<schema-project>")
        self.norm.add_path(self.home, "<home>")
        self.norm.add_path(self.work, "<work>")
        self.norm.add_path(REPO, "<geumul>")
        self.server: subprocess.Popen | None = None
        #: The server's stderr, kept in the work folder (CI uploads it when a case fails).
        self.server_log = self.work / "server.stderr.log"
        self._server_err: Any = None
        self._server_death_said = False
        self.port: int | None = None
        self.results: list[
            tuple[str, str, list[str], list[str]]
        ] = []  # (part, name, failures, notes)
        self.env = {
            k: v
            for k, v in os.environ.items()
            if not k.startswith("GEUMUL_") and k not in ("MYCELIUM_AGENT_HANDLE",)
        }
        self.env.update(
            GEUMUL_HOME=str(self.home),
            GEUMUL_MYCELIUM_THEME=str(self.work / "no-theme.json"),
            GEUMUL_AGENT="tester",
            GEUMUL_WRITER="local",
            GEUMUL_ASSETS_POLL_MS="100",
            TZ="UTC",
        )
        if args.chromium:
            self.env["GEUMUL_CHROMIUM"] = args.chromium

    # setting up
    def make_project(self, dest: Path, files: dict[Path, str]) -> None:
        dest.mkdir(parents=True)
        for src, rel in files.items():
            (dest / rel).parent.mkdir(parents=True, exist_ok=True)
            if src.is_dir():
                shutil.copytree(src, dest / rel, dirs_exist_ok=True)
            else:
                shutil.copy2(src, dest / rel)
        r = subprocess.run(
            ["git", "init", "-q"], cwd=dest, capture_output=True, check=False
        )
        if r.returncode != 0:
            (dest / ".git").mkdir()

    def wanted(self, part: str, name: str) -> bool:
        if self.args.only and part not in self.args.only:
            return False
        return not self.args.k or any(k in name for k in self.args.k)

    def report(
        self, part: str, name: str, failures: list[str], notes: list[str] | None = None
    ) -> None:
        self.results.append((part, name, failures, notes or []))
        mark = "FAIL" if failures else "ok  "
        if failures or self.args.verbose or (notes and self.args.verbose):
            print(f"{mark} {part:6} {name}")
            for f in failures[:12]:
                print(f"       {f}")
            if len(failures) > 12:
                print(f"       … {len(failures) - 12} more")
            for n in notes[: (12 if self.args.verbose else 0)] if notes else []:
                print(f"       note: {n}")

    def tolerance(self, wanted: str) -> str:
        return "text" if self.args.pictures == "loose" else wanted

    # the geumul being checked
    def geumul_run(
        self, argv: list[str], cwd: Path, timeout: float = 120, own: dict | None = None
    ) -> subprocess.CompletedProcess:
        env = {**self.env, **(own or {})}
        if self.port:
            env["GEUMUL_PORT"] = str(self.port)
        return subprocess.run(
            [*self.geumul, *argv],
            cwd=cwd,
            env=env,
            capture_output=True,
            text=True,
            timeout=timeout,
            check=False,
        )

    # placeholders in a case: {id:<path>}, {token:<path>}, {hash:<path>}, {abs:<path>}, {slug}, {own}, {port}, {work}
    def assets_by_path(self) -> dict[str, dict]:
        by_id: dict[str, dict] = {}
        log = self.project / ".geumul" / "assets.jsonl"
        for line in log.read_text().splitlines() if log.exists() else []:
            try:
                e = json.loads(line)
            except ValueError:
                continue
            a = by_id.setdefault(e["id"], {"id": e["id"]})
            if e.get("path"):
                a["path"] = e["path"]
            if e.get("hash"):
                a["hash"] = e["hash"]
            a["removed"] = e["op"] == "remove"
        return {
            a["path"]: a for a in by_id.values() if not a.get("removed") and "path" in a
        }

    def fill(self, v):
        if isinstance(v, str):

            def one(m: re.Match) -> str:
                what, arg = m.group(1), m.group(2)
                if what == "slug":
                    return "parity-project"
                if what == "own":
                    return f"http://127.0.0.1:{self.port}"
                if what == "port":
                    return str(self.port)
                if what == "work":
                    return str(self.work)
                if what == "abs":
                    return str(self.project / arg)
                a = self.assets_by_path().get(arg)
                if not a:
                    raise Fail(f"no asset at {arg} in the log to fill {m.group(0)}")
                return {
                    "id": a["id"],
                    "token": "geumul:" + a["id"][2:],
                    "hash": a.get("hash", ""),
                }[what]

            return re.sub(
                r"\{(slug|own|port|work|abs|id|token|hash)(?::([^}]+))?\}", one, v
            )
        if isinstance(v, list):
            return [self.fill(x) for x in v]
        if isinstance(v, dict):
            return {self.fill(k): self.fill(x) for k, x in v.items()}
        return v

    # goldens
    def golden_path(self, part: str, name: str) -> Path:
        return GOLDEN / part / f"{name}.json"

    def save(self, part: str, name: str, data: dict) -> None:
        p = self.golden_path(part, name)
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(json.dumps(data, indent=2, ensure_ascii=False) + "\n")

    def load(self, part: str, name: str) -> dict:
        p = self.golden_path(part, name)
        if not p.exists():
            raise Fail(f"no golden {p.relative_to(REPO)}; record one with --record")
        return json.loads(p.read_text())

    # ── schema ────────────────────────────────────────────────────────────
    def run_schema(self) -> None:
        """Every fixture scene validates against schema/scene.schema.json, and
        for every case in parity/schema-cases the schema agrees with geumul's
        own check (`geumul inspect`), but for the beyond-* cases, which only
        geumul can catch."""
        import jsonschema

        schema = json.loads(SCHEMA.read_text())
        jsonschema.Draft202012Validator.check_schema(schema)
        validator = jsonschema.Draft202012Validator(schema)

        def schema_errors(text: str) -> list[str]:
            try:
                data = jsonc(text)
            except ValueError as e:
                return [f"doesn't parse: {e}"]
            return [
                f"{'/'.join(map(str, e.absolute_path)) or '(top)'}: {e.message[:120]}"
                for e in validator.iter_errors(data)
            ]

        for f in sorted((HERE / "project").rglob("*.scene.json")):
            name = f"fixture-{f.name.removesuffix('.scene.json')}"
            errors = schema_errors(f.read_text())
            if self.wanted("schema", name):
                self.report(
                    "schema",
                    name,
                    (
                        []
                        if errors
                        else ["the schema accepts it, and it has a bad colour"]
                    )
                    if f.name == "broken.scene.json"
                    else errors,
                )

        # On the project list, as the API cases expect: a command run in a folder doesn't add
        # it (#156), so it's added as a person would.
        self.geumul_run(["project", "add", str(self.schema_project)], cwd=self.schema_project)
        for f in sorted((HERE / "schema-cases").glob("*.scene.json")):
            name = f.name.removesuffix(".scene.json")
            errors = schema_errors(f.read_text())
            r = self.geumul_run(
                [
                    "inspect",
                    str(f.relative_to(HERE / "schema-cases")),
                    "--json",
                    "--project",
                    str(self.schema_project),
                ],
                cwd=self.schema_project,
            )
            got = self.cli_result(r, {"stdout": "json"})
            if not self.wanted("schema", name):
                continue
            failures = []
            geumul_ok = r.returncode == 0
            kind = name.split("-")[0]
            want_geumul = kind == "valid"
            want_schema = kind == "valid" or kind == "beyond"
            if geumul_ok != want_geumul:
                failures.append(
                    f"geumul {'accepts' if geumul_ok else 'refuses'} it (exit {r.returncode}); a {kind} case should be {'accepted' if want_geumul else 'refused'}"
                )
            if (not errors) != want_schema:
                failures.append(
                    "the schema accepts it"
                    if not errors
                    else f"the schema refuses it: {'; '.join(errors[:3])}"
                )
            if self.args.record:
                self.save("schema", name, got)
            else:
                failures += self.compare_cli(
                    self.load("schema", name),
                    got,
                    {"stdout": "json", "compare": "exact"},
                )[0]
            self.report("schema", name, failures)

    # ── cli ───────────────────────────────────────────────────────────────
    def cli_result(self, r: subprocess.CompletedProcess, case: dict) -> dict:
        out: dict = {"exit": r.returncode}
        if case["stdout"] == "json":
            try:
                out["stdout"] = (
                    self.norm.value(json.loads(r.stdout)) if r.stdout.strip() else None
                )
            except ValueError:
                out["stdout"] = {"not JSON": self.norm.text(r.stdout)}
        elif case["stdout"] == "text":
            out["stdout"] = [self.norm.text(l) for l in r.stdout.splitlines()]
        else:
            out["stdout"] = None if case.get("stdout") == "none" else r.stdout
        out["stderr"] = [self.norm.stderr(l) for l in r.stderr.splitlines()]
        return out

    def compare_cli(
        self, golden: dict, got: dict, case: dict
    ) -> tuple[list[str], list[str]]:
        failures, notes = [], []
        if golden["exit"] != got["exit"]:
            failures.append(f"exit {got['exit']}, golden {golden['exit']}")
        if case["stdout"] != "none":
            if case.get("compare") == "shape":
                failures += [
                    f"shape {d}"
                    for d in compare(golden["stdout"], shape(got["stdout"]), "stdout")
                ]
            else:
                for d in compare(golden["stdout"], got["stdout"], "stdout"):
                    m = NEW_SETTING.match(d)
                    if m and m.group(1) in ALLOWED_SETTINGS:
                        notes.append(
                            f"{m.group(1)}: allowed, {ALLOWED_SETTINGS[m.group(1)]}"
                        )
                    else:
                        failures.append(d)
        if case.get("compare") != "shape":
            gk, ak = (
                [line_kind(l) for l in golden["stderr"]],
                [line_kind(l) for l in got["stderr"]],
            )
            if gk != ak:
                failures.append(f"stderr lines {ak}, golden {gk}")
            elif golden["stderr"] != got["stderr"]:
                diffs = [
                    f"stderr: {a!r}, golden {g!r}"
                    for g, a in zip(golden["stderr"], got["stderr"])
                    if g != a
                ]
                (failures if self.args.strict else notes).extend(diffs)
        return failures, notes

    def run_cli(self, case: dict) -> None:
        part = "render" if case["images"] or case["argv"][0] == "render" else "cli"
        argv = self.fill(case["argv"])
        # each case's answer as on a first call: a note geumul gives once (home.said_first) is in each golden
        (self.home / "told.json").unlink(missing_ok=True)
        r = self.geumul_run(argv, cwd=self.project / case["cwd"], own=case.get("env"))
        if case["record_only"]:
            if r.returncode != 0:
                print(
                    f"warn  {case['name']} exited {r.returncode}: {r.stderr.strip()[-300:]}"
                )
            return
        if not self.wanted(part, case["name"]):
            return
        got = self.cli_result(r, case)
        if self.args.record:
            if got["exit"] != case["exit"]:
                raise Fail(
                    f"{case['name']}: exit {got['exit']}, the case expects {case['exit']}\n{r.stderr}"
                )
            if (
                case["compare"] == "shape"
            ):  # only its shape is compared, so only its shape is kept
                got = {
                    "exit": got["exit"],
                    "stdout": shape(got["stdout"]),
                    "stderr": [line_kind(l) for l in got["stderr"]],
                }
            self.save(part, case["name"], got)
            if case["images"]:
                self.keep_images(case["name"], json.loads(r.stdout)["result"]["paths"])
            self.report(part, case["name"], [])
            return
        golden = self.load(part, case["name"])
        failures, notes = self.compare_cli(golden, got, case)
        if case["images"] and r.returncode == 0:
            failures += self.check_images(case, json.loads(r.stdout)["result"]["paths"])
        self.report(part, case["name"], failures, notes)

    def keep_images(self, name: str, paths: list[str]) -> None:
        d = GOLDEN / "render" / name
        shutil.rmtree(d, ignore_errors=True)
        d.mkdir(parents=True)
        for p in paths:
            shutil.copy2(p, d / Path(p).name)

    def check_images(self, case: dict, paths: list[str]) -> list[str]:
        d = GOLDEN / "render" / case["name"]
        out = []
        for p in paths:
            g = d / Path(p).name
            if not g.exists():
                out.append(f"{Path(p).name}: no golden picture")
                continue
            why = image_diff(
                g.read_bytes(),
                Path(p).read_bytes(),
                case["mask_bottom"],
                f"{case['name']}/{Path(p).name}",
                self.tolerance(case["tolerance"]),
            )
            if why:
                out.append(f"{Path(p).name}: {why}")
                if self.args.keep:
                    shutil.copy2(p, self.work / f"{case['name']}--{Path(p).name}")
        return out

    # ── do ────────────────────────────────────────────────────────────────
    def run_do(self, step: dict) -> None:
        if step["action"] == "copy":
            src, dest = step["args"]
            shutil.copy2(HERE / src, self.project / dest)
        elif step["action"] == "orphan":
            data = step["args"][0].encode()
            h = hashlib.sha256(data).hexdigest()
            p = self.project / ".geumul" / "objects" / h[:2] / h
            p.parent.mkdir(parents=True, exist_ok=True)
            p.write_bytes(data)
        else:
            raise Fail(f"no action {step['action']}")

    # ── the server ────────────────────────────────────────────────────────
    def run_server(self, step: dict) -> None:
        if step["what"] == "start":
            env = dict(self.env)
            # to a file, not a pipe: nobody reads a pipe while cases run, and a full one
            # would stall the server; the file is there to read when it dies
            stderr = self._server_err = open(self.server_log, "w")
            self.server = subprocess.Popen(
                [*self.geumul, "app", "--port", "0", "--json"],
                cwd=self.project,
                env=env,
                stdout=subprocess.PIPE,
                stderr=stderr,
                text=True,
                start_new_session=True,
            )
            import selectors

            sel = selectors.DefaultSelector()
            sel.register(self.server.stdout, selectors.EVENT_READ)
            if not sel.select(timeout=30):
                raise Fail("`geumul app --port 0 --json` printed nothing in 30 seconds")
            line = self.server.stdout.readline()
            if not line:
                raise Fail(
                    f"`geumul app --port 0 --json` printed nothing: {self._server_said()}"
                )
            reply = json.loads(line)["result"]
            self.port = int(reply["port"])
            self.norm.port = self.port
            if reply.get("url") != f"http://127.0.0.1:{self.port}/":
                raise Fail(
                    f"`geumul app --json` says url {reply.get('url')!r}, port {self.port}"
                )
        else:
            self.stop_server()

    def _server_said(self, n: int = 2000) -> str:
        try:
            return self.server_log.read_text(errors="replace")[-n:]
        except OSError:
            return ""

    def server_died(self) -> list[str]:
        """Once, when the server has exited on its own: its exit code and the end of its stderr."""
        if self._server_death_said or not self.server or self.server.poll() is None:
            return []
        self._server_death_said = True
        code = self.server.returncode
        how = f"signal {-code}" if code < 0 else f"code {code}"
        return [f"the server exited ({how}); the end of its stderr ({self.server_log}):", self._server_said()]

    def stop_server(self) -> None:
        if self.server and self.server.poll() is None:
            os.killpg(self.server.pid, signal.SIGTERM)
            try:
                self.server.wait(10)
            except subprocess.TimeoutExpired:
                os.killpg(self.server.pid, signal.SIGKILL)
        if self._server_err:
            self._server_err.close()
            self._server_err = None
        self.server = None

    # ── http ──────────────────────────────────────────────────────────────
    KEEP_HEADERS = (
        "content-type",
        "content-length",
        "content-range",
        "accept-ranges",
        "cache-control",
        "content-disposition",
        "allow",
    )

    def request(
        self,
        method: str,
        path: str,
        headers: dict,
        body: bytes | None,
        host: str | None,
    ):
        c = http.client.HTTPConnection("127.0.0.1", self.port, timeout=60)
        c.putrequest(method, path, skip_host=True, skip_accept_encoding=True)
        c.putheader("Host", host or f"127.0.0.1:{self.port}")
        for k, v in headers.items():
            c.putheader(k, v)
        if body is not None:
            c.putheader("Content-Length", str(len(body)))
        c.endheaders(body)
        r = c.getresponse()
        data = r.read()
        c.close()
        return r.status, {k.lower(): v for k, v in r.getheaders()}, data

    def http_result(
        self, case: dict, status: int, headers: dict, data: bytes
    ) -> tuple[dict, bytes | None]:
        out: dict = {
            "status": status,
            "headers": {
                k: self.norm.text(headers[k]) for k in self.KEEP_HEADERS if k in headers
            },
        }
        ctype = headers.get("content-type", "")
        image = None
        if case["method"] == "HEAD" or not data:
            out["body"] = None
        elif ctype.startswith("application/json"):
            out["body"] = self.norm.value(json.loads(data))
        elif ctype.startswith("text/plain"):
            out["body"] = self.norm.text(data.decode())
        elif case["bytes_as"] == "none":
            out["body"] = {"bytes": "<not compared>"}
            out["headers"].pop("content-length", None)
        elif case["bytes_as"] == "image":
            out["body"] = {
                "image": f"{case['name']}{Path(case['path'].split('?')[0]).suffix}"
            }
            out["headers"].pop("content-length", None)
            image = data
        else:
            out["body"] = {
                "sha256": hashlib.sha256(data).hexdigest(),
                "bytes": len(data),
            }
        return out, image

    def run_http(self, case: dict) -> None:
        headers = self.fill(case["headers"])
        body = case["raw_body"]
        if case["body"] is not None:
            body = json.dumps(self.fill(case["body"])).encode()
            headers = {"Content-Type": "application/json", **headers}
        host = self.fill(case["host"]) if case["host"] else None
        status, rh, data = self.request(
            case["method"], self.fill(case["path"]), headers, body, host
        )
        if not self.wanted("api", case["name"]):
            return  # sent all the same: later cases see what it changed
        got, image = self.http_result(case, status, rh, data)
        img_file = GOLDEN / "api" / got["body"]["image"] if image is not None else None
        if self.args.record:
            self.save("api", case["name"], got)
            if img_file:
                img_file.write_bytes(image)
            self.report("api", case["name"], [])
            return
        golden = self.load("api", case["name"])
        failures = compare(golden, got)
        if img_file and status == 200:
            why = (
                image_diff(
                    img_file.read_bytes(),
                    image,
                    name=img_file.name,
                    tolerance=self.tolerance("lossy"),
                )
                if img_file.exists()
                else "no golden picture"
            )
            if why:
                failures.append(f"picture: {why}")
                if self.args.keep:
                    (self.work / img_file.name).write_bytes(image)
        self.report("api", case["name"], failures)

    # ── ws ────────────────────────────────────────────────────────────────
    def run_ws(self, case: dict) -> None:
        from websockets.exceptions import InvalidStatus
        from websockets.sync.client import connect

        got: dict = {"messages": []}
        try:
            with connect(
                f"ws://127.0.0.1:{self.port}{case['path']}",
                origin=self.fill(case["origin"]),
                open_timeout=5,
            ) as sock:
                got["open"] = True
                for step in case["script"]:
                    if step[0] == "send":
                        sock.send(json.dumps(self.fill(step[1])))
                    elif step[0] == "post":
                        body = json.dumps(self.fill(step[2])).encode()
                        self.request(
                            "POST",
                            self.fill(step[1]),
                            {"Content-Type": "application/json"},
                            body,
                            None,
                        )
                    elif step[0] == "expect":
                        n, until = step[1], time.monotonic() + step[2]
                        batch = []
                        while len(batch) < n and time.monotonic() < until:
                            try:
                                batch.append(
                                    self.norm.value(
                                        json.loads(
                                            sock.recv(
                                                timeout=max(
                                                    0.01, until - time.monotonic()
                                                )
                                            )
                                        )
                                    )
                                )
                            except TimeoutError:
                                break
                        # Messages that arrive together may come in either order: keep them sorted.
                        got["messages"].append(
                            sorted(batch, key=lambda m: json.dumps(m, sort_keys=True))
                        )
        except InvalidStatus as e:
            got["open"] = False
            got["status"] = e.response.status_code
        if not self.wanted("ws", case["name"]):
            return
        if self.args.record:
            self.save("ws", case["name"], got)
            self.report("ws", case["name"], [])
            return
        self.report("ws", case["name"], compare(self.load("ws", case["name"]), got))

    # ── all of it ─────────────────────────────────────────────────────────
    def main(self) -> int:
        # Everything after the work folder is made is in the try, so the
        # finally removes it (unless --keep) however the run ends.
        try:
            self.make_project(self.project, {HERE / "project": "."})
            cases_files = {HERE / "schema-cases": "."}
            cases_files[HERE / "project" / "textures"] = "textures"
            cases_files[HERE / "project" / "models" / "chair.glb"] = "models/chair.glb"
            # a robot, for the joint cases: the CLI tests' arm
            cases_files[REPO / "geumul-cli" / "tests" / "fixtures" / "robot"] = "."
            self.make_project(self.schema_project, cases_files)
            version = self.geumul_run(["--version"], cwd=self.project)
            self.norm.version = version.stdout.strip()
            print(f"geumul {self.norm.version} ({' '.join(self.geumul)}), in {self.work}")
            self.run_schema()
            for step in CASES:
                try:
                    {
                        "cli": self.run_cli,
                        "do": self.run_do,
                        "server": self.run_server,
                        "http": self.run_http,
                        "ws": self.run_ws,
                    }[step["kind"]](step)
                except Fail as e:
                    if self.args.record:  # a recording must be whole
                        raise
                    self.report(step["kind"], step["name"], [str(e), *self.server_died()])
                    if step["kind"] == "server":  # without one, the rest can't run
                        print("the steps after this need the server; stopping here")
                        break
                except Exception as e:  # noqa: BLE001 (one case broke: say so, and go on)
                    self.report(
                        step["kind"], step["name"], [f"{type(e).__name__}: {e}", *self.server_died()]
                    )
        finally:
            self.stop_server()
            if not self.args.keep:
                shutil.rmtree(self.work, ignore_errors=True)
        failed = [r for r in self.results if r[2]]
        noted = sum(len(r[3]) for r in self.results)
        by_part = {p: sum(1 for r in self.results if r[0] == p) for p in PARTS}
        print(
            f"\n{len(self.results) - len(failed)} of {len(self.results)} passed ({', '.join(f'{p} {n}' for p, n in by_part.items() if n)})"
            + (
                f"; {noted} stderr wording differences (shown with -v; failures with --strict)"
                if noted
                else ""
            )
        )
        if self.args.verbose and IMAGE_STATS:
            print("pictures (share of pixels over the threshold, mean difference):")
            for name, share, mean in IMAGE_STATS:
                print(f"  {share:8.4%}  {mean:6.3f}  {name}")
        if self.args.record:
            print(f"recorded into {GOLDEN.relative_to(REPO)}/")
        return 1 if failed else 0


def main() -> int:
    ap = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    default = str(REPO / "bin" / "geumul")
    ap.add_argument(
        "--geumul",
        default=os.environ.get("GEUMUL_PARITY_BIN", default),
        help=f"the command to check (default: {default})",
    )
    ap.add_argument(
        "--record",
        action="store_true",
        help="record the goldens from this geumul",
    )
    ap.add_argument(
        "--only",
        type=lambda s: s.split(","),
        help=f"only compare these parts: {','.join(PARTS)} (every step still runs)",
    )
    ap.add_argument(
        "-k",
        action="append",
        help="only compare cases whose name contains this (repeatable); every step still runs",
    )
    ap.add_argument(
        "--strict",
        action="store_true",
        help="stderr wording must match too, not just its shape",
    )
    ap.add_argument("--chromium", help="GEUMUL_CHROMIUM for the geumul being checked")
    ap.add_argument(
        "--pictures",
        choices=["strict", "loose"],
        default="strict" if sys.platform == "linux" else "loose",
        help="strict: the tolerances recorded on Linux's SwiftShader; loose: every picture as text (default off Linux)",
    )
    ap.add_argument(
        "--keep",
        action="store_true",
        help="keep the work folder, and the pictures that differ",
    )
    ap.add_argument(
        "-v",
        "--verbose",
        action="store_true",
        help="list every case, and the wording differences",
    )
    args = ap.parse_args()
    if args.record and (args.only or args.k):
        ap.error("--record records every case; leave out --only and -k")
    if args.only and (bad := set(args.only) - set(PARTS)):
        ap.error(f"--only takes {','.join(PARTS)}, not {','.join(bad)}")
    try:
        return Run(args).main()
    except Fail as e:
        print(f"error: {e}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(main())
