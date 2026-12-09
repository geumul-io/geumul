# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""``geumul test``: a scene's checks, as one result that ``geumul test --json`` prints and a
render's strip reads (issue #215, Phase 3).

The always-on checks come first, in this order: ``sizes`` (here: each thing against the
usual size of things like it, scene/sizes.py), then ``floating`` and ``overlapping`` (in the
render page, on the studio's own shapes: web/src/checks/). The page returns what it found in
meters; this words it, in the scene's units, so the CLI and the strip say the same.

A result is saved in ``.geumul/checks/<key>.json``, keyed by the scene, every file it loads,
the size table's version and this code's, so a render doesn't run the slow checks again
when nothing changed. The folder can be deleted."""

from __future__ import annotations

import hashlib
import json
import os
import time
from collections.abc import Awaitable, Callable
from pathlib import Path
from typing import Any

from geumul.scene import sizes
from geumul.scene.inspect import length
from geumul.scene.measure import own_size
from geumul.scene.select import select
from geumul.scene.units import LENGTH_UNITS, is_length_unit, to_metres

#: Raise with any change to what a check finds or says: saved results from before are then not read.
CHECKS_VERSION = 2

#: The always-on checks, in the order a result lists them.
ALWAYS_ON = ("sizes", "floating", "overlapping")

#: What the render page's runChecks returns: { floating, overlapping, declared, shapeless, tolerance }.
PageFound = dict[str, Any]

#: The checks a scene declares, each under its own name in ``checks``: one of these keys says which.
KINDS = ("count", "gap", "faces", "sees", "allow")

#: A front a model may face, as ``meta.front`` says it; +z is glTF's.
FRONTS = ("+x", "-x", "+y", "-y", "+z", "-z")

#: Where a seated person's eyes are, over the floor their seat stands on.
SEATED_EYE = "120cm"


def _len(metres: float, unit: str) -> str:
    u = unit if is_length_unit(unit) else "m"
    return f"{length(metres, u)} {u}"


def _span(lo: float, hi: float, unit: str) -> str:
    u = unit if is_length_unit(unit) else "m"
    return f"{length(lo, u)}–{length(hi, u)} {u}"


def _point(p: list[float], unit: str) -> list[float]:
    """A point in meters as the scene writes it: in its units, rounded to a tenth of a millimeter."""
    k = LENGTH_UNITS[unit] if is_length_unit(unit) else 1
    return [round(x / k, 6) + 0.0 for x in p]


def _and_more(n: int) -> str:
    return f" (and {n} more)" if n > 0 else ""


def check_sizes(
    root: Path,
    scene: dict[str, Any],
    files: list[dict[str, Any]],
    allowed: frozenset[str] = frozenset(),
) -> tuple[dict[str, Any], list[str]]:
    """The sizes check, and the shown objects that hang on purpose (for floating)."""
    unit = scene["units"]
    known = 0
    hangs: list[str] = []
    failing: list[dict[str, Any]] = []
    for name, o in scene["objects"].items():
        if not o.get("visible", True) or name in allowed:
            continue
        category, how = sizes.category_of(name, o)
        if category is None:
            continue
        u = sizes.usual(category)
        if u is not None and u.hangs:
            hangs.append(name)
        size = own_size(root, files, o, unit)
        if size is None or u is None:
            continue
        known += 1
        v = sizes.judge(category, size)
        if v is None or v.ok:
            continue
        entry: dict[str, Any] = {
            "id": name,
            "category": category,
            "from": how,
            "size": [round(x / (LENGTH_UNITS.get(unit, 1)), 6) for x in size],
            "what": v.what,
            "usual": [round(x / (LENGTH_UNITS.get(unit, 1)), 6) for x in v.usual],
            "at": _point(o["at"], unit),
        }
        if v.scale is not None:
            entry |= {"looksMadeIn": v.units, "scale": v.scale}
        entry["says"] = (
            f"{name} is {_len(v.size, unit)} {v.what}; a {category} is usually {_span(*v.usual, unit)}"
            + (f" (made in {v.units}? scale {v.scale:g})" if v.scale is not None else "")
        )
        failing.append(entry)
    # the worst first: furthest outside its range
    failing.sort(
        key=lambda e: (
            -max(e["size"][1] / max(e["usual"][1], 1e-9), e["usual"][0] / max(e["size"][1], 1e-9))
        )
    )
    found = failing
    if found:
        says = found[0]["says"] + _and_more(len(found) - 1)
    elif known:
        says = f"{known} thing{'' if known == 1 else 's'} look{'s' if known == 1 else ''} their real size"
    else:
        says = "no thing here it knows the usual size of"
    return (
        {
            "name": "sizes",
            "kind": "sizes",
            "ok": not found,
            "says": says,
            "objects": [e["id"] for e in found],
            "at": [e["at"] for e in found],
            "found": found,
            "checked": known,
        },
        hangs,
    )


def word_page(found: PageFound, unit: str) -> list[dict[str, Any]]:
    """The render page's floating and overlapping, worded in the scene's units."""
    floating: list[dict[str, Any]] = [
        {
            "id": f["id"],
            "height": _point([f["height"]], unit)[0],
            "at": _point(f["at"], unit),
            "says": f"{f['id']} is {_len(f['height'], unit)} up and touches nothing",
        }
        for f in found["floating"]["found"]
    ]
    overlaps: list[dict[str, Any]] = [
        {
            "a": p["a"],
            "b": p["b"],
            "depth": _point([p["depth"]], unit)[0],
            "push": {"axis": p["push"]["axis"], "by": _point([p["push"]["by"]], unit)[0]},
            "at": _point(p["at"], unit),
            # the move that clears them, not how deep they are: an agent acts on the number
            "says": f"{p['a']} and {p['b']} overlap: moving {_len(p['push']['by'], unit)} apart along {p['push']['axis']} clears them",
        }
        for p in found["overlapping"]["found"]
    ]
    objects_overlapping: list[str] = []
    for p in overlaps:
        for x in (p["a"], p["b"]):
            if x not in objects_overlapping:
                objects_overlapping.append(x)
    return [
        {
            "name": "floating",
            "kind": "floating",
            "ok": not floating,
            "says": floating[0]["says"] + _and_more(len(floating) - 1)
            if floating
            else "nothing floating",
            "objects": [f["id"] for f in floating],
            "at": [f["at"] for f in floating],
            "found": floating,
            "ms": found["floating"]["ms"],
        },
        {
            "name": "overlapping",
            "kind": "overlapping",
            "ok": not overlaps,
            "says": overlaps[0]["says"] + _and_more(len(overlaps) - 1)
            if overlaps
            else "nothing overlaps",
            "objects": objects_overlapping,
            "at": [p["at"] for p in overlaps],
            "found": overlaps,
            "ms": found["overlapping"]["ms"],
        },
    ]


def result_key(scene: dict[str, Any], files: list[dict[str, Any]]) -> str:
    """What a saved result is keyed by: the scene as read, each file it loads (by its time and
    size, and a USD's or a robot's own stamp), the size table's version and this code's."""
    h = hashlib.sha256()
    h.update(json.dumps(scene, sort_keys=True, default=str).encode())
    for f in sorted(files, key=lambda f: f["ref"]):
        file = Path(f["file"]) if f.get("file") else None
        try:
            st = file.stat() if file else None
        except OSError:
            st = None
        h.update(
            json.dumps(
                [f["ref"], f.get("mtime"), st.st_size if st else None, f.get("stamp")]
            ).encode()
        )
    h.update(f"sizes {sizes.version()} checks {CHECKS_VERSION}".encode())
    return h.hexdigest()[:24]


def _saved(root: Path, key: str) -> Path:
    return root / ".geumul" / "checks" / f"{key}.json"


def _save(path: Path, result: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    part = path.with_name(f".{path.name}.{os.getpid()}.tmp")
    part.write_text(json.dumps(result))
    part.replace(path)


async def run_checks(
    root: Path,
    scene: dict[str, Any],
    files: list[dict[str, Any]],
    page: Callable[[list[str], list[dict[str, Any]]], Awaitable[PageFound]],
    *,
    only: str | None = None,
    fresh: bool = False,
) -> dict[str, Any]:
    """Every check on ``scene``, as one result: the always-on ones, then the scene's own in the
    order it declares them. ``page(hangs, jobs)`` runs the render page's checks. ``only`` names
    one check; ``fresh`` skips the saved result."""
    key = result_key(scene, files)
    saved = _saved(root, key)
    result: dict[str, Any] | None = None
    if not fresh and saved.is_file():
        try:
            result = {**json.loads(saved.read_text()), "cached": True}
        except (OSError, ValueError):
            result = None
    if result is None:
        unit = scene["units"]
        declared, jobs, allowed = plan_declared(scene)
        t0 = time.perf_counter()
        size_check, hangs = check_sizes(root, scene, files, allowed["sizes"])
        size_check["ms"] = round((time.perf_counter() - t0) * 1000)
        found = await page(sorted({*hangs, *allowed["floating"]}), jobs)
        let_pass = allowed["overlapping"]
        found["overlapping"]["found"] = [
            p
            for p in found["overlapping"]["found"]
            if p["a"] not in let_pass and p["b"] not in let_pass
        ]
        ran = found.get("declared") or {}
        specs = scene.get("checks") or {}
        by_name = {j["name"]: j for j in jobs}
        own = [
            word_declared(by_name[c["name"]], ran.get(c["name"]) or {}, specs[c["name"]], unit)
            if c.get("page")
            else c
            for c in declared
        ]
        checks = [size_check, *word_page(found, unit), *own]
        result = {
            "checks": checks,
            "shapeless": found.get("shapeless", []),
            "units": unit,
            "cached": False,
        }
        _save(saved, result)
    names = [c["name"] for c in result["checks"]]
    checks = result["checks"]
    if only is not None:
        checks = [c for c in checks if c["name"] == only]
    passed = sum(1 for c in checks if c["ok"] is True)
    failed = sum(1 for c in checks if c["ok"] is False)
    skipped = sum(1 for c in checks if c["ok"] is None)
    return {
        "passed": passed,
        "failed": failed,
        "skipped": skipped,
        "total": len(checks),
        "checks": checks,
        "names": names,
        "shapeless": result["shapeless"],
        "units": result["units"],
        "cached": result["cached"],
        "key": key,
    }


# ── the checks a scene declares ───────────────────────────────────────────────


def _skipped(name: str, kind: str, says: str) -> dict[str, Any]:
    """A check that couldn't run: never counted as passed."""
    return {
        "name": name,
        "kind": kind,
        "ok": None,
        "says": says,
        "objects": [],
        "at": [],
        "found": [],
    }


def _degrees(v: Any) -> float | None:
    if isinstance(v, int | float) and not isinstance(v, bool):
        return float(v)
    if isinstance(v, str):
        s = v.strip().removesuffix("°").removesuffix("deg").strip()
        try:
            return float(s)
        except ValueError:
            return None
    return None


def _share(v: Any) -> float | None:
    """0–1, from 0.5 or "50%"."""
    if isinstance(v, int | float) and not isinstance(v, bool):
        return float(v) if 0 <= v <= 1 else None
    if isinstance(v, str) and v.strip().endswith("%"):
        try:
            n = float(v.strip()[:-1]) / 100
        except ValueError:
            return None
        return n if 0 <= n <= 1 else None
    return None


def _count(name: str, spec: dict[str, Any], scene: dict[str, Any]) -> dict[str, Any]:
    ids, _err = select(spec["count"], scene)  # nothing matching is a count of 0
    bounds = {k: spec[k] for k in ("equals", "min", "max") if k in spec}
    if not bounds or not all(
        isinstance(v, int) and not isinstance(v, bool) for v in bounds.values()
    ):
        return _skipped(name, "count", f"{name}: count needs equals, min or max, a whole number")
    n = len(ids)
    ok = all(
        (k == "equals" and n == v) or (k == "min" and n >= v) or (k == "max" and n <= v)
        for k, v in bounds.items()
    )
    need = ", ".join(
        {"equals": f"{v} needed", "min": f"at least {v} needed", "max": f"at most {v} allowed"}[k]
        for k, v in bounds.items()
    )
    return {
        "name": name,
        "kind": "count",
        "ok": ok,
        "says": f"{n}" if ok else f"{n} match {spec['count']} ({need})",
        "objects": [] if ok else ids,
        "at": [],
        "found": [],
        "count": n,
    }


def plan_declared(
    scene: dict[str, Any],
) -> tuple[list[dict[str, Any]], list[dict[str, Any]], dict[str, frozenset[str]]]:
    """The scene's own checks, read: their results in the order declared (each finished, or a
    placeholder ``{"name", "kind", "page": True}`` the page's answer fills), the page's jobs
    (ids picked, lengths in meters), and what ``allow`` lets each always-on check pass over."""
    unit = scene["units"]
    order: list[dict[str, Any]] = []
    jobs: list[dict[str, Any]] = []
    allowed: dict[str, set[str]] = {k: set() for k in ALWAYS_ON}
    for name, spec in (scene.get("checks") or {}).items():
        if not isinstance(spec, dict):
            order.append(_skipped(name, "?", f'{name} isn\'t a check: write one such as {{"count": "chair-*", "equals": 120}}'))  # fmt: skip
            continue
        kinds = [k for k in KINDS if k in spec]
        if len(kinds) != 1:
            which = "no kind of check" if not kinds else "more than one kind"
            order.append(
                _skipped(name, "?", f"{name} names {which}: give one of {', '.join(KINDS)}")
            )
            continue
        kind = kinds[0]
        picked: dict[str, list[str]] = {}
        problem: str | None = None
        for key in {"allow": ("for",), "count": (), "gap": ("gap", "to"), "faces": ("faces", "toward"), "sees": ("sees", "from")}[kind]:  # fmt: skip
            if key not in spec and key == "to":
                continue
            ids, err = select(spec.get(key), scene)
            if err is not None:
                problem = f"{name}: {key} {err}"
                break
            picked[key] = ids
        if problem is not None:
            order.append(_skipped(name, kind, problem))
            continue
        if kind == "allow":
            if spec["allow"] not in ALWAYS_ON:
                order.append(_skipped(name, kind, f"{name}: allow is {', '.join(ALWAYS_ON)}, not {spec['allow']}"))  # fmt: skip
            else:
                allowed[spec["allow"]].update(picked["for"])
            continue  # not a check of its own: it changes one
        if kind == "count":
            order.append(_count(name, spec, scene))
            continue
        if kind == "gap":
            least = (
                to_metres(spec["min"], unit)
                if "min" in spec
                else 'is missing: say how much space, such as "1m"'
            )
            if isinstance(least, str):
                order.append(_skipped(name, kind, f"{name}: min {least}"))
                continue
            jobs.append({"name": name, "kind": kind, "a": picked["gap"], "b": picked.get("to", picked["gap"]), "min": least})  # fmt: skip
        elif kind == "faces":
            within = _degrees(spec.get("within", 15))
            if within is None or not 0 <= within <= 180:
                order.append(
                    _skipped(name, kind, f'{name}: within is an angle, such as 15 or "15°"')
                )
                continue
            fronts: dict[str, str] = {}
            for i in picked["faces"]:
                meta = scene["objects"][i].get("meta") or {}
                front = meta.get("front", "+z") if isinstance(meta, dict) else "+z"
                fronts[i] = front if front in FRONTS else "+z"
            jobs.append({"name": name, "kind": kind, "ids": picked["faces"], "toward": picked["toward"], "within": within, "fronts": fronts})  # fmt: skip
        else:  # sees
            eye = to_metres(spec.get("eye", SEATED_EYE), unit)
            share = _share(spec.get("min", 0.5))
            if isinstance(eye, str):
                order.append(_skipped(name, kind, f"{name}: eye {eye}"))
                continue
            if share is None:
                order.append(
                    _skipped(
                        name, kind, f'{name}: min is how much of it must be seen, 0–1 or "50%"'
                    )
                )
                continue
            jobs.append({"name": name, "kind": kind, "target": picked["sees"], "from": picked["from"], "eye": eye, "min": share})  # fmt: skip
        order.append({"name": name, "kind": kind, "page": True})
    return order, jobs, {k: frozenset(v) for k, v in allowed.items()}


def _names(ids: list[str], most: int = 3) -> str:
    return ", ".join(ids[:most]) + (f" and {len(ids) - most} more" if len(ids) > most else "")


def word_declared(
    job: dict[str, Any], raw: dict[str, Any], spec: dict[str, Any], unit: str
) -> dict[str, Any]:
    """A declared check the page ran, worded in the scene's units."""
    name, kind = job["name"], job["kind"]
    ms = raw.get("ms", 0)
    if not raw:
        return _skipped(name, kind, f"{name}: the render page didn't run it")
    if kind == "gap":
        if raw.get("narrowest") is None:
            return {**_skipped(name, kind, f"{name}: no two things to measure between"), "ms": ms}
        narrow = raw["narrowest"]
        need = _len(job["min"], unit)
        ok = narrow >= job["min"] - 1e-9
        found = (
            []
            if ok
            else [
                {
                    "a": raw["a"],
                    "b": raw["b"],
                    "gap": _point([narrow], unit)[0],
                    "at": _point(raw["at"], unit),
                    "says": f"{raw['a']} and {raw['b']} are {_len(narrow, unit)} apart ({need} needed)",
                }
            ]  # fmt: skip
        )
        between = "" if ok else f", between {raw['a']} and {raw['b']}"
        return {
            "name": name,
            "kind": kind,
            "ok": ok,
            "says": f"{_len(narrow, unit)} at its narrowest{between} ({need} needed)",
            "objects": [] if ok else [raw["a"], raw["b"]],
            "at": [f["at"] for f in found],
            "found": found,
            "narrowest": _point([narrow], unit)[0],
            "ms": ms,
        }
    if kind == "faces":
        off = sorted(
            (f for f in raw["found"] if f["off"] > job["within"] + 1e-6), key=lambda f: -f["off"]
        )
        found = [
            {
                "id": f["id"],
                "off": round(f["off"], 1),
                "at": _point(f["at"], unit),
                "says": f"{f['id']} is {round(f['off'])}° off ({job['within']:g}° allowed)",
            }  # fmt: skip
            for f in off
        ]
        n = len(raw["found"])
        says = (
            f"{found[0]['says']}{_and_more(len(found) - 1)}"
            if found
            else f"all {n} face {spec['toward']} (within {job['within']:g}°)"
        )
        return {"name": name, "kind": kind, "ok": not found, "says": says, "objects": [f["id"] for f in found], "at": [f["at"] for f in found], "found": found, "ms": ms}  # fmt: skip
    # sees
    found: list[dict[str, Any]] = []
    blockers: list[str] = []
    for f in raw["found"]:
        if f["seen"] >= job["min"] - 1e-9:
            continue
        why = f" ({_names(f['blockedBy'], 2)} in the way)" if f["blockedBy"] else ""
        found.append({"id": f["id"], "seen": round(f["seen"], 3), "blockedBy": f["blockedBy"], "at": _point(f["at"], unit), "says": f"{f['id']} sees {round(f['seen'] * 100)}% of {spec['sees']}{why}"})  # fmt: skip
        blockers += [b for b in f["blockedBy"] if b not in blockers]
    n = len(raw["found"])
    if found:
        why = (
            f" ({_names(blockers, 2)} {'is' if len(blockers) == 1 else 'are'} in the way)"
            if blockers
            else ""
        )
        says = (
            f"{len(found)} of {n} can't see {spec['sees']}: {_names([f['id'] for f in found])}{why}"
        )
    else:
        says = f"all {n} see {spec['sees']}"
    return {"name": name, "kind": kind, "ok": not found, "says": says, "objects": [f["id"] for f in found], "at": [f["at"] for f in found], "found": found, "ms": ms}  # fmt: skip
