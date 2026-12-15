# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""A model's size, as `geumul make`, inspect and meta read it from a GLB: a part turned
other than by quarter turns is measured by its points, not by its box's corners, which
stick out past it (the sword: 1.67 m for 1.58 m)."""

from __future__ import annotations

import json
import math
import struct
from pathlib import Path
from typing import Any

import pytest

from geumul.scene.gltf import read_gltf

#: A long thin triangle along x: 1 m by 10 cm.
SLIVER = [(0.0, 0.0, 0.0), (1.0, 0.0, 0.0), (0.0, 0.1, 0.0)]


def glb(points: list[tuple[float, float, float]], node: dict[str, Any], stride: int = 12) -> bytes:
    """A GLB of one mesh, ``points`` as one triangle list, on a node with ``node``'s transform;
    ``stride`` spaces the points apart in the buffer, as an interleaved one does."""
    data = b"".join(struct.pack("<3f", *p) + b"\0" * (stride - 12) for p in points)
    doc = {
        "asset": {"version": "2.0"},
        "scenes": [{"nodes": [0]}],
        "nodes": [{"name": "part", "mesh": 0, **node}],
        "meshes": [{"name": "part", "primitives": [{"attributes": {"POSITION": 0}}]}],
        "accessors": [
            {
                "bufferView": 0,
                "componentType": 5126,
                "count": len(points),
                "type": "VEC3",
                "min": [min(p[i] for p in points) for i in range(3)],
                "max": [max(p[i] for p in points) for i in range(3)],
            }
        ],
        "bufferViews": [
            {
                "buffer": 0,
                "byteLength": len(data),
                **({"byteStride": stride} if stride != 12 else {}),
            }
        ],
        "buffers": [{"byteLength": len(data)}],
    }
    text = json.dumps(doc).encode()
    text += b" " * (-len(text) % 4)
    body = struct.pack("<II", len(text), 0x4E4F534A) + text
    body += struct.pack("<II", len(data), 0x004E4942) + data
    return b"glTF" + struct.pack("<II", 2, 12 + len(body)) + body


def size_of(tmp_path: Path, data: bytes) -> list[float]:
    f = tmp_path / "part.glb"
    f.write_bytes(data)
    d = read_gltf(f)
    return [round(h - lo, 4) for lo, h in zip(d["min"], d["max"], strict=True)]


#: 45° about z, as a quaternion (x, y, z, w).
TURNED = {"rotation": [0, 0, math.sin(math.pi / 8), math.cos(math.pi / 8)]}


@pytest.mark.parametrize("stride", [12, 16])
def test_a_turned_part_is_as_big_as_its_points_reach(tmp_path: Path, stride: int) -> None:
    # turned 45°: its points reach 0.778 m across and 0.707 m up; its box's corners, 0.778 up
    r = math.sqrt(0.5)
    assert size_of(tmp_path, glb(SLIVER, TURNED, stride)) == [
        round(r + 0.1 * r, 4),
        round(r, 4),
        0,
    ]


def test_a_part_turned_by_quarter_turns_and_scaled_is_its_box(tmp_path: Path) -> None:
    quarter = {"rotation": [0, 0, math.sqrt(0.5), math.sqrt(0.5)], "scale": [2, 1, 1], "translation": [5, 0, 0]}  # fmt: skip
    assert size_of(tmp_path, glb(SLIVER, quarter)) == [0.1, 2.0, 0]


def test_points_that_cant_be_read_fall_back_to_the_box(tmp_path: Path) -> None:
    # quantized (not plain floats): measured by its box's corners, as before
    data = bytearray(glb(SLIVER, TURNED))
    text_len = struct.unpack_from("<I", data, 12)[0]
    doc = json.loads(data[20 : 20 + text_len])
    doc["accessors"][0]["componentType"] = 5123
    text = json.dumps(doc).encode()
    text += b" " * (text_len - len(text))
    data[20 : 20 + text_len] = text
    r = math.sqrt(0.5)
    assert size_of(tmp_path, bytes(data))[1] == round(r + 0.1 * r, 4)
