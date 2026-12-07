#!/usr/bin/env python3
# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""Writes the built-in `studio` environment as an image other tools read:
web/public/hdri/studio.exr, 512 × 256, linear half floats.

The studio draws it live, from three.js's RoomEnvironment (web/src/scene/light-rig.ts),
so there's no file of it to hand a .usdz (scene/usd_export.py). This draws it with
geumul's own render page (web/src/render/main.ts's studioEnvironment) and writes it.
Run it again when three.js changes RoomEnvironment:

    npm run build && uv run --project geumul-cli scripts/studio_hdri.py
"""

import asyncio
import base64
import struct
import sys
from pathlib import Path

from geumul.render.engine import RenderEngine
from geumul.scene.usd_export import write_exr
from geumul.server.client import choose_server, port_from

REPO = Path(__file__).resolve().parents[1]
OUT = REPO / "web" / "public" / "hdri" / "studio.exr"
WIDTH = 512


async def draw(port: int) -> str:
    engine = RenderEngine(f"http://127.0.0.1:{port}")
    try:
        data, _cold, _ms = await engine.run(lambda page: page.studio_environment(WIDTH))
        return data
    finally:
        await engine.close()


def main() -> int:
    server = choose_server(port_from(None))
    raw = base64.b64decode(asyncio.run(draw(server.port)))
    height = WIDTH // 2
    rgb = list(struct.unpack(f"<{WIDTH * height * 3}f", raw))
    write_exr(OUT, WIDTH, height, rgb)
    print(
        f"{OUT.relative_to(REPO)}: {WIDTH}x{height}, brightest {max(rgb):.2f}, {OUT.stat().st_size} bytes"
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
