#!/usr/bin/env python3
# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""Renders a short turntable video with geumul's own render browser, and says
what it was encoded as. CI runs it on Linux and macOS (ci.yml's `video` job):
open-source Chromium builds may have no H.264 encoder, and the render page
then falls back to VP9 or AV1 (web/src/render/main.ts's CODECS).

    uv run --project geumul-cli scripts/video_check.py

Fails if no video comes out, or if it isn't an MP4 holding the frames asked
for. Prints the codec either way, so the log shows each machine's.
"""

import os
import struct
import subprocess
import sys
import tempfile
from pathlib import Path

REPO = Path(__file__).resolve().parents[1]
FRAMES = 12
#: An MP4's sample entry for each codec the render page can write.
CODECS = {b"avc1": "H.264", b"vp09": "VP9", b"av01": "AV1"}


def boxes(data: bytes, start: int = 0, end: int | None = None):
    """(type, body) of each MP4 box in data[start:end], descending into the ones that hold others."""
    end = len(data) if end is None else end
    i = start
    while i + 8 <= end:
        size, kind = struct.unpack(">I4s", data[i : i + 8])
        head = 8
        if size == 1:
            size, head = struct.unpack(">Q", data[i + 8 : i + 16])[0], 16
        elif size == 0:
            size = end - i
        if size < head:
            return
        yield kind, data[i + head : i + size]
        if kind in (b"moov", b"trak", b"mdia", b"minf", b"stbl"):
            yield from boxes(data, i + head, i + size)
        i += size


def read_mp4(data: bytes) -> tuple[str, int]:
    """(codec, frames) of an MP4's first video track."""
    found = dict(boxes(data))
    if b"ftyp" not in found:
        raise SystemExit("not an MP4: no ftyp box")
    codec = next((name for tag, name in CODECS.items() if tag in found.get(b"stsd", b"")), None)
    if not codec:
        raise SystemExit("no H.264, VP9 or AV1 track in the MP4")
    # stsz: version and flags, the sample size, then the count.
    frames = struct.unpack(">I", found[b"stsz"][8:12])[0]
    return codec, frames


def main() -> int:
    with tempfile.TemporaryDirectory() as home:
        env = {**os.environ, "GEUMUL_HOME": home, "GEUMUL_WRITER": "local"}
        r = subprocess.run(
            [str(REPO / "bin" / "geumul"), "render", "parity/project/models/robot-arm.glb",
             "--turntable", str(FRAMES), "--video", "--size", "320x240"],
            cwd=REPO, env=env, capture_output=True, text=True,
        )  # fmt: skip
        sys.stderr.write(r.stderr)
        if r.returncode:
            return r.returncode
        out = Path(r.stdout.strip().splitlines()[-1])
        codec, frames = read_mp4(out.read_bytes())
        out.unlink()
    print(f"encoded as {codec}, {frames} frames")
    if frames != FRAMES:
        raise SystemExit(f"{frames} frames, not {FRAMES}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
