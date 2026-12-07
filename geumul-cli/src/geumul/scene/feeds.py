# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""A scene driven from a feed (#111): poses over time from a running process,
laid over the scene in the studio and in renders, never written to its file.

A frame is one JSON line, as `geumul feed <scene> --stdin` reads it:

    {"t": 12.5, "objects": {"robot": {"at": [1.2, 0, 0.4], "rot": [0, 90, 0]}}}

- ``t``: seconds on the feed's own clock (a simulation's time is fine), never going down.
- ``at``: three numbers in the scene's units, as the scene's ``at``.
- ``rot``: three numbers are degrees XYZ, as the scene's ``rotate``; four are a quaternion
  ``[x, y, z, w]``, made unit length here.
- Both are in the scene's own frame, Y-up, with no conversion. A frame may name only some
  objects; the rest stay where they last were.

Each run is recorded in the project, out of git:

    .geumul/feeds/<scene>/<run>.jsonl   its frames, one a line, as they were checked
    .geumul/feeds/<scene>/<run>.json    {started, ended, by, frames, t: [first, last]}

``<run>`` is when it started, ``2026-12-07T04-31-05Z``, with ``-2``, ``-3``… for a second run
in the same second. Runs are removed by hand only (`geumul runs <scene> --rm`).

web/src/scene/feed.ts works out a pose at a time from the same frames, for the studio and the
render page.
"""

from __future__ import annotations

import json
import math
import re
import shutil
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from geumul.assets.derived import write_derived
from geumul.assets.objects import geumul_dir
from geumul.exceptions import UsageError
from geumul.scene.robot import Robot, joint_value
from geumul.scene.units import LENGTH_UNITS

#: A run's id: when it started, in UTC, with a count for a second run in the same second.
RUN_ID = re.compile(r"^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}Z(-\d+)?$")
#: What a frame may say of an object: its place, its turn, and a robot's joints.
PLACE_KEYS = ("at", "rot", "joints")


@dataclass
class FeedRobot:
    """A robot object in the scene, for checking a frame's joints: its URDF and the
    source as the scene writes it (for messages)."""

    robot: Robot
    source: str


class FeedError(UsageError):
    """A frame that can't be used, said as the line's own problem."""


def feeds_dir(root: Path, scene: str) -> Path:
    return geumul_dir(root) / "feeds" / scene


def _finite(v: Any) -> bool:
    return isinstance(v, int | float) and not isinstance(v, bool) and math.isfinite(v)


def _numbers(v: Any, n: tuple[int, ...]) -> list[float] | None:
    if isinstance(v, list) and len(v) in n and all(_finite(x) for x in v):
        return [float(x) for x in v]
    return None


def check_frame(
    frame: Any,
    objects: set[str] | list[str],
    after: float | None = None,
    robots: dict[str, FeedRobot] | None = None,
    units: str = "m",
) -> dict[str, Any]:
    """``frame`` checked against the scene's object names, as it will be recorded: ``t`` a
    number not before ``after``, each named object in the scene, ``at`` three numbers, ``rot``
    three (degrees) or four (a quaternion, made unit length), and ``joints`` a robot's, each
    within its limits as the scene's own are (``robots``, by object name). A joint is recorded
    as a number: degrees for one that turns, ``units`` for one that slides. Raises FeedError
    saying what's wrong."""
    if not isinstance(frame, dict):
        raise FeedError('a frame is an object, such as {"t": 0, "objects": {…}}')
    extra = [k for k in frame if k not in ("t", "objects")]
    if extra:
        raise FeedError(f'a frame has t and objects, not "{extra[0]}"')
    t = frame.get("t")
    if not _finite(t):
        raise FeedError("t must be a number of seconds")
    if after is not None and t < after:
        raise FeedError(
            f"t {_num(t)} is before the frame before it ({_num(after)}); t never goes down"
        )
    places = frame.get("objects")
    if not isinstance(places, dict):
        raise FeedError('objects must be an object, such as {"robot": {"at": [0, 0, 0]}}')
    out: dict[str, Any] = {}
    for name, place in places.items():
        if name not in objects:
            have = ", ".join(sorted(objects)[:8]) or "none"
            raise FeedError(f'the scene has no object "{name}" (it has {have})')
        if not isinstance(place, dict) or not place:
            raise FeedError(f"objects.{name} must have at, rot or joints")
        bad = [k for k in place if k not in PLACE_KEYS]
        if bad:
            raise FeedError(f'objects.{name} has at, rot and joints, not "{bad[0]}"')
        p: dict[str, Any] = {}
        if "at" in place:
            at = _numbers(place["at"], (3,))
            if at is None:
                raise FeedError(f"objects.{name}.at must be three numbers, in the scene's units")
            p["at"] = at
        if "rot" in place:
            rot = _numbers(place["rot"], (3, 4))
            if rot is None:
                raise FeedError(
                    f"objects.{name}.rot must be three numbers (degrees XYZ) "
                    "or four (a quaternion x, y, z, w)"
                )
            if len(rot) == 4:
                length = math.sqrt(sum(c * c for c in rot))
                if length < 1e-6:
                    raise FeedError(
                        f"objects.{name}.rot is a quaternion [x, y, z, w] of length 0, "
                        "which isn't a rotation"
                    )
                rot = [c / length for c in rot]
            p["rot"] = rot
        if "joints" in place:
            p["joints"] = _joints(name, place["joints"], (robots or {}).get(name), units)
        out[name] = p
    return {"t": float(t) if not float(t).is_integer() else int(t), "objects": out}


def _joints(name: str, given: Any, robot: FeedRobot | None, units: str) -> dict[str, float]:
    """A frame's joints for a robot object, checked as the scene's own are, as numbers."""
    if robot is None:
        raise FeedError(f"objects.{name} isn't a robot: only an object from a .urdf has joints")
    if not isinstance(given, dict):
        raise FeedError(f'objects.{name}.joints must be an object, such as {{"shoulder": 40}}')
    out: dict[str, float] = {}
    for joint, raw in given.items():
        if not (_finite(raw) or isinstance(raw, str)):
            raise FeedError(
                f'objects.{name}.joints.{joint} must be a number, or a string such as "0.4rad" or "5cm"'
            )
        got = joint_value(robot.robot, robot.source, joint, raw, units)
        if isinstance(got, str):
            where = (
                f"objects.{name}.joints"
                if got.startswith("no joint")
                else f"objects.{name}.joints.{joint}"
            )
            raise FeedError(f"{where}: {got}")
        j = robot.robot.joints[joint]
        v = math.degrees(got) if j.angular else got / LENGTH_UNITS.get(units, 1)
        out[joint] = round(v, 9)
    return out


def _num(n: float) -> str:
    return f"{n:g}"


def new_run_id(root: Path, scene: str, now: datetime | None = None) -> str:
    """When the run starts, with -2, -3… when one started in the same second."""
    base = (now or datetime.now(UTC)).strftime("%Y-%m-%dT%H-%M-%SZ")
    d = feeds_dir(root, scene)
    run, n = base, 1
    while (d / f"{run}.jsonl").exists() or (d / f"{run}.json").exists():
        n += 1
        run = f"{base}-{n}"
    return run


def _ignore(root: Path) -> None:
    """The feeds folder is out of git, even where .geumul/.gitignore predates it."""
    ignore = geumul_dir(root) / "feeds" / ".gitignore"
    if not ignore.exists():
        write_derived(ignore, "# Written by geumul: recorded feeds, on this machine only.\n*\n")


class RunFile:
    """A run being recorded: frames appended as they come, its summary written as it goes."""

    def __init__(self, root: Path, scene: str, by: str) -> None:
        self.root, self.scene, self.by = root, scene, by
        d = feeds_dir(root, scene)
        d.mkdir(parents=True, exist_ok=True)
        _ignore(root)
        self.id = new_run_id(root, scene)
        self.frames = 0
        self.first: float | None = None
        self.last: float | None = None
        self.started = datetime.now(UTC).isoformat().replace("+00:00", "Z")
        # claimed at once, so a second run started this second takes the next id
        self._file = (d / f"{self.id}.jsonl").open("a", encoding="utf-8")
        self.write_summary()

    def add(self, frames: list[dict[str, Any]]) -> None:
        for f in frames:
            self._file.write(json.dumps(f, separators=(",", ":")) + "\n")
            if self.first is None:
                self.first = f["t"]
            self.last = f["t"]
        self.frames += len(frames)
        self._file.flush()

    def summary(self, ended: bool = False) -> dict[str, Any]:
        s: dict[str, Any] = {
            "run": self.id,
            "started": self.started,
            "by": self.by,
            "frames": self.frames,
            "t": [self.first, self.last] if self.first is not None else None,
        }
        if ended:
            s["ended"] = datetime.now(UTC).isoformat().replace("+00:00", "Z")
        return s

    def write_summary(self, ended: bool = False) -> None:
        write_derived(
            feeds_dir(self.root, self.scene) / f"{self.id}.json",
            json.dumps(self.summary(ended), indent=2) + "\n",
        )

    def close(self) -> None:
        self.write_summary(ended=True)
        self._file.close()


def list_runs(root: Path, scene: str) -> list[dict[str, Any]]:
    """A scene's runs, newest first: each summary, or one read from its frames when the summary is
    missing (a run stopped by a crash)."""
    d = feeds_dir(root, scene)
    if not d.is_dir():
        return []
    runs = []
    for f in d.glob("*.jsonl"):
        if not RUN_ID.match(f.stem):
            continue
        try:
            s = json.loads((d / f"{f.stem}.json").read_text(encoding="utf-8"))
        except (OSError, ValueError):
            frames = read_run(root, scene, f.stem)
            s = {
                "run": f.stem,
                "started": None,
                "by": None,
                "frames": len(frames),
                "t": [frames[0]["t"], frames[-1]["t"]] if frames else None,
            }
        runs.append(s)
    return sorted(runs, key=lambda r: r["run"], reverse=True)


def read_run(root: Path, scene: str, run: str) -> list[dict[str, Any]]:
    """A run's frames, in the order recorded. Raises UsageError for no such run."""
    if not RUN_ID.match(run):
        raise UsageError(f'"{run}" isn\'t a run id, such as 2026-12-07T04-31-05Z')
    f = feeds_dir(root, scene) / f"{run}.jsonl"
    try:
        lines = f.read_text(encoding="utf-8").splitlines()
    except OSError:
        raise UsageError(f'{scene} has no run "{run}"; `geumul runs {scene}` lists them') from None
    frames = []
    for line in lines:
        try:
            frames.append(json.loads(line))
        except ValueError:
            continue  # a last line cut short by a crash
    return frames


def remove_runs(root: Path, scene: str, runs: list[str]) -> list[str]:
    """Removes runs (both their files), returning their ids. Raises UsageError for one that isn't there."""
    d = feeds_dir(root, scene)
    for run in runs:
        if not RUN_ID.match(run) or not (d / f"{run}.jsonl").exists():
            raise UsageError(f'{scene} has no run "{run}"; `geumul runs {scene}` lists them')
    for run in runs:
        for ext in (".jsonl", ".json"):
            (d / f"{run}{ext}").unlink(missing_ok=True)
    if d.is_dir() and not any(d.iterdir()):
        shutil.rmtree(d, ignore_errors=True)
    return runs


def frames_at(frames: list[dict[str, Any]], t: float) -> list[dict[str, Any]]:
    """The few frames feed.ts's poseAt needs for time t: for each object's ``at``, ``rot`` and
    each of its joints, the sample at or before t and the one after (or its first, when t is
    before them). poseAt over these gives what it gives over the whole run."""
    by_track: dict[tuple[str, str, str | None], list[tuple[float, Any]]] = {}
    for f in frames:
        for name, place in f["objects"].items():
            for key in ("at", "rot"):
                if key in place:
                    by_track.setdefault((name, key, None), []).append((f["t"], place[key]))
            for joint, v in (place.get("joints") or {}).items():
                by_track.setdefault((name, "joints", joint), []).append((f["t"], v))
    picked: dict[float, dict[str, dict[str, Any]]] = {}
    for (name, key, joint), samples in by_track.items():
        samples.sort(key=lambda s: s[0])
        i = max((j for j, s in enumerate(samples) if s[0] <= t), default=-1)
        for j in {max(i, 0), min(i + 1, len(samples) - 1)}:
            st, value = samples[j]
            place = picked.setdefault(st, {}).setdefault(name, {})
            if joint is None:
                place[key] = value
            else:
                place.setdefault("joints", {})[joint] = value
    return [{"t": st, "objects": objs} for st, objs in sorted(picked.items())]
