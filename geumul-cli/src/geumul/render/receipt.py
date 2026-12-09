# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""The receipt a render's PNG carries (#215): what it shows, at which commit, from
where, how it was made and the command that made it, in one text chunk named
``geumul`` that image viewers don't draw. `geumul inspect <png>` reads it back.

A receipt holds no absolute path and no user or machine name, so a picture can be
posted anywhere: paths are from the project's folder, the home folder is ``~``, and
git already says who made a commit."""

from __future__ import annotations

import json
import os
import shlex
import struct
import subprocess
import zlib
from pathlib import Path
from typing import Any

#: The text chunk's keyword.
KEY = "geumul"
_SIGNATURE = b"\x89PNG\r\n\x1a\n"


def _git(root: Path, *args: str) -> str | None:
    try:
        r = subprocess.run(
            ["git", "-C", str(root), *args],
            capture_output=True,
            text=True,
            timeout=5,
            check=False,
        )
    except (OSError, subprocess.TimeoutExpired):
        return None
    return r.stdout.strip() if r.returncode == 0 else None


def git_state(root: Path, files: list[Path]) -> dict[str, Any] | None:
    """``{ commit, branch, dirty }`` for the repository ``root`` is in; None outside git
    or before its first commit. ``dirty`` is whether any of ``files`` (the scene and
    every file it loads) differs from the commit or isn't in it, not the whole tree."""
    commit = _git(root, "rev-parse", "--short=7", "HEAD")
    if not commit:
        return None
    branch = _git(root, "symbolic-ref", "--short", "-q", "HEAD") or None
    inside = [str(f) for f in files if f.exists()]
    status = (
        _git(root, "status", "--porcelain", "--untracked-files=all", "--", *inside)
        if inside
        else ""
    )
    return {"commit": commit, "branch": branch, "dirty": bool(status)}


def command_text(argv: list[str], cwd: Path, root: Path) -> str:
    """The command as typed, as one line, with no absolute path in it: a path under the
    project's folder is written from it, one under the home folder from ``~``, and any
    other as ``…/`` and its name. A ``--flag=value``'s value is a word like any other.
    ``argv`` is without the program."""
    home = str(Path.home())

    def path(a: str) -> str:
        p = a if os.path.isabs(a) else None
        if p is None and (os.sep in a or "/" in a or a.startswith(".")) and (cwd / a).exists():
            p = str(cwd / a)
        if p is None:
            return a
        full = os.path.abspath(p)
        try:
            rel = os.path.relpath(full, root)
            if not rel.startswith(".."):
                return rel.replace(os.sep, "/")
        except ValueError:  # another drive
            pass
        if full.startswith(home + os.sep):
            return "~" + full[len(home) :].replace(os.sep, "/")
        return "…/" + os.path.basename(full.rstrip(os.sep))

    def word(a: str) -> str:
        if a.startswith("-") and "=" in a:
            flag, value = a.split("=", 1)
            return f"{flag}={path(value)}"
        return path(a)

    return shlex.join(["geumul", *(word(a) for a in argv)])


def _chunk(kind: bytes, data: bytes) -> bytes:
    return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))


def embed(png: bytes, receipt: dict[str, Any]) -> bytes:
    """``png`` with ``receipt`` in an iTXt chunk before its end; a ``png`` that isn't
    one comes back as it is. One receipt: an earlier one is replaced."""
    if not png.startswith(_SIGNATURE):
        return png
    text = json.dumps(receipt, ensure_ascii=False, separators=(",", ":")).encode()
    # keyword, then: not compressed, method 0, no language tag, no translated keyword
    chunk = _chunk(b"iTXt", KEY.encode("latin-1") + b"\0\0\0\0\0" + text)
    kept = [c for c in _chunks(png) if not (c[0] == b"iTXt" and _keyword(c[1]) == KEY)]
    body = b"".join(_chunk(k, d) for k, d in kept if k != b"IEND")
    return _SIGNATURE + body + chunk + _chunk(b"IEND", b"")


def _keyword(data: bytes) -> str:
    return data.split(b"\0", 1)[0].decode("latin-1")


def _chunks(png: bytes) -> list[tuple[bytes, bytes]]:
    out: list[tuple[bytes, bytes]] = []
    i = len(_SIGNATURE)
    while i + 8 <= len(png):
        (n,) = struct.unpack(">I", png[i : i + 4])
        kind = png[i + 4 : i + 8]
        out.append((kind, png[i + 8 : i + 8 + n]))
        i += 12 + n
        if kind == b"IEND":
            break
    return out


def read(png: bytes) -> dict[str, Any] | None:
    """The receipt in ``png``; None when it has none, or isn't a PNG."""
    if not png.startswith(_SIGNATURE):
        return None
    for kind, data in _chunks(png):
        if kind != b"iTXt" or _keyword(data) != KEY:
            continue
        rest = data[len(KEY) + 1 :]
        compressed = rest[:1] == b"\1"
        rest = rest[2:]  # the compression flag and method
        rest = rest.split(b"\0", 2)[2]  # past the language tag and the translated keyword
        try:
            got = json.loads(zlib.decompress(rest) if compressed else rest)
        except (ValueError, zlib.error):
            return None
        return got if isinstance(got, dict) else None
    return None


def read_file(path: Path) -> dict[str, Any] | None:
    try:
        return read(path.read_bytes())
    except OSError:
        return None


def _n(x: Any) -> str:
    return f"{round(x, 3):g}" if isinstance(x, (int, float)) and not isinstance(x, bool) else "?"


def receipt_text(r: dict[str, Any]) -> str:
    """A receipt for a person: one fact a line, what it is first."""
    lines: list[tuple[str, str]] = []
    what = r.get("file", "?")
    if r.get("variant"):
        what += f", variant {r['variant']}"
    if r.get("shot"):
        at = f" at {_n(r['at'])} s" if r.get("at") is not None else ""
        what += f", shot {r['shot']}{at}"
    lines.append((r.get("kind", "file"), f"{what} in {r.get('project', '?')}"))
    git = r.get("git")
    if isinstance(git, dict):
        on = f" on {git['branch']}" if git.get("branch") else ""
        dirty = ", with uncommitted changes" if git.get("dirty") else ""
        lines.append(("commit", f"{git.get('commit', '?')}{on}{dirty}"))
    else:
        lines.append(("commit", "none: not in a git repository"))
    cam = r.get("camera")
    if isinstance(cam, dict):
        pos = ", ".join(_n(x) for x in cam.get("position") or [])
        tgt = ", ".join(_n(x) for x in cam.get("target") or [])
        lines.append(("camera", f"from ({pos}) to ({tgt}) m, {_n(cam.get('fov'))}° field of view"))
    size = r.get("size") or []
    picture = [
        f"{size[0]} × {size[1]}" if len(size) == 2 else "",
        r.get("quality", ""),
        f"{r.get('theme', '')} theme",
    ]
    if r.get("background") not in (None, "theme"):
        picture.append(f"background {r['background']}")
    if r.get("lighting"):
        picture.append(f"lighting {r['lighting']}")
    lines.append(("picture", ", ".join(p for p in picture if p)))
    facts = r.get("facts")
    if isinstance(facts, dict):
        dims = " × ".join(_n(x) for x in facts.get("size") or [])
        lines.append(
            (
                "measured",
                f"{dims} {facts.get('units', 'm')}, {facts.get('triangles', 0):,} triangles",
            )
        )
    checks = r.get("checks")
    if isinstance(checks, dict):
        total = checks.get("total", 0)
        said = f"{checks.get('passed', 0)} of {total} passed"
        if checks.get("failed"):
            said += f", {checks['failed']} failed"
        if checks.get("skipped"):
            said += f", {checks['skipped']} couldn't run"
        lines.append(("checks", said))
        lines.extend(("", s) for s in checks.get("says") or [])
    if r.get("command"):
        lines.append(("command", r["command"]))
    if r.get("link"):
        lines.append(("link", r["link"]))
    lines.append(("made by", f"geumul {r.get('geumul', '?')}"))
    width = max(len(k) for k, _ in lines)
    return "\n".join(f"{k.ljust(width)}  {v}" for k, v in lines)
