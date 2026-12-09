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
from collections.abc import Awaitable, Callable
from pathlib import Path
from typing import Any

from geumul.scene import sizes
from geumul.scene.inspect import length
from geumul.scene.measure import own_size
from geumul.scene.units import LENGTH_UNITS, is_length_unit

#: Raise with any change to what a check finds or says: saved results from before are then not read.
CHECKS_VERSION = 1

#: The always-on checks, in the order a result lists them.
ALWAYS_ON = ("sizes", "floating", "overlapping")

#: What the render page's runChecks returns: { floating, overlapping, shapeless, tolerance }.
PageFound = dict[str, Any]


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
    root: Path, scene: dict[str, Any], files: list[dict[str, Any]]
) -> tuple[dict[str, Any], list[str]]:
    """The sizes check, and the shown objects that hang on purpose (for floating)."""
    unit = scene["units"]
    known = 0
    hangs: list[str] = []
    failing: list[dict[str, Any]] = []
    for name, o in scene["objects"].items():
        if not o.get("visible", True):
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
            "at": _point(p["at"], unit),
            "says": f"{p['a']} and {p['b']} pass {_len(p['depth'], unit)} into each other",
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
    page: Callable[[list[str]], Awaitable[PageFound]],
    *,
    only: str | None = None,
    fresh: bool = False,
) -> dict[str, Any]:
    """Every check on ``scene``, as one result. ``page(hangs)`` runs the render page's checks.
    ``only`` names one check; ``fresh`` skips the saved result."""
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
        size_check, hangs = check_sizes(root, scene, files)
        found = await page(hangs)
        checks = [size_check, *word_page(found, unit)]
        result = {
            "checks": checks,
            "shapeless": found.get("shapeless", []),
            "units": unit,
            "cached": False,
        }
        _save(saved, result)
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
        "shapeless": result["shapeless"],
        "units": result["units"],
        "cached": result["cached"],
        "key": key,
    }
