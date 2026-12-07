# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""geumul toolkit: extra tools for 3D files, run in Blender.

Blender runs as a separate process, ``blender -b --factory-startup -P in_blender.py -- <job>``,
and is never imported: it is GPL, and a crash there can't take geumul down. The Blender is the
one geumul uses everywhere (``[tools] blender``, else the newest found; geumul/setup/blender.py).
"""

from __future__ import annotations

import json
import subprocess
from pathlib import Path
from typing import Any

from geumul.exceptions import GeumulError, UsageError

SCRIPT = Path(__file__).with_name("in_blender.py")

#: What `toolkit convert` reads, by extension.
CONVERTS = (
    ".fbx",
    ".obj",
    ".stl",
    ".ply",
    ".usd",
    ".usda",
    ".usdc",
    ".usdz",
    ".dae",
    ".abc",
    ".gltf",
)

#: The longest a Blender run may take: a large scene's import, decimate and export.
TIMEOUT_S = 30 * 60


class NoBlender(UsageError):
    """No Blender on this machine."""


def blender() -> str:
    """The Blender to run; NoBlender says how to get one."""
    from geumul.setup.blender import choose_blender

    found, setting, runs = choose_blender()
    if found:
        return found.path
    if setting and runs is False:
        raise NoBlender(
            f"the Blender in [tools] blender ({setting}) doesn't run. "
            "Run `geumul install --blender` to download Blender 4.5 LTS, or fix the setting"
        )
    raise NoBlender(
        "the toolkit needs Blender. Run `geumul install --blender` to download Blender 4.5 LTS"
    )


def run(job: dict[str, Any]) -> dict[str, Any]:
    """One job in Blender: what was done, with triangles and points before and after."""
    cmd = [
        blender(),
        "-b",
        "--factory-startup",
        "-noaudio",
        "-P",
        str(SCRIPT),
        "--",
        json.dumps(job),
    ]
    try:
        r = subprocess.run(cmd, capture_output=True, text=True, timeout=TIMEOUT_S, check=False)
    except subprocess.TimeoutExpired:
        raise GeumulError(
            f"Blender took longer than {TIMEOUT_S // 60} minutes, so it was stopped"
        ) from None
    except OSError as e:
        raise GeumulError(f"couldn't run Blender: {e.strerror or e}") from None
    for line in (r.stdout or "").splitlines():
        if line.startswith("GEUMUL_RESULT "):
            return json.loads(line.removeprefix("GEUMUL_RESULT "))
        if line.startswith("GEUMUL_ERROR "):
            raise UsageError(line.removeprefix("GEUMUL_ERROR "))
    last = [x for x in ((r.stderr or "") + (r.stdout or "")).splitlines() if x.strip()][-3:]
    raise GeumulError(
        f"Blender stopped without an answer (exit {r.returncode})"
        + (": " + " / ".join(last) if last else "")
    )


#: A source format by its usual name, for convert's note.
FORMATS = {
    ".fbx": "FBX",
    ".obj": "OBJ",
    ".stl": "STL",
    ".ply": "PLY",
    ".usd": "USD",
    ".usda": "USD",
    ".usdc": "USD",
    ".usdz": "USD",
    ".dae": "DAE",
    ".abc": "Alembic",
    ".gltf": "glTF",
}


def _sentence(steps: list[str]) -> str:
    """["merged duplicate points", "fixed normals", "applied scale"] → "Merged duplicate points,
    fixed normals and applied scale"."""
    text = steps[0] if len(steps) == 1 else ", ".join(steps[:-1]) + " and " + steps[-1]
    return text[:1].upper() + text[1:]


#: clean's steps, as the note names them, and what each counts when it changed something.
CLEAN_STEPS = (
    ("merged duplicate points", "merge", "points"),
    ("fixed normals", "normals", "flipped"),
    ("removed loose parts", "loose", "points"),
    ("applied scale", "scale", "objects"),
)


def describe(result: dict[str, Any], source: str | None = None) -> str | None:
    """The version's note: only what happened, in plain words (design, 0dc30ef8 and e8ae6942):
    a clean names only the steps that changed something, and None means nothing changed. Who
    did it is shown beside it; the exact settings are in --json, not here."""
    done, op = result.get("done") or {}, result["op"]
    if op == "convert":
        ext = Path(source or "").suffix.lower()
        return f"Converted from {FORMATS.get(ext, ext.lstrip('.').upper() or 'a file')}"
    if op == "decimate":
        was, now = ((result.get(k) or {}).get("triangles") for k in ("before", "after"))
        if was is not None and was == now:
            return None
        if "triangles" in done:
            return f"Decimated to {int(done['triangles']):,} triangles"
        return f"Decimated to {round(float(done['ratio']) * 100):g}%"
    steps = [
        step for step, key, count in CLEAN_STEPS if ((done.get(key) or {}).get(count) or 0) > 0
    ]
    return _sentence(steps) if steps else None
