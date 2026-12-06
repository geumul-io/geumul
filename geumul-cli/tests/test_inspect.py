# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""inspect's pieces (the parity suite holds the whole report to its goldens)."""

from __future__ import annotations

from geumul.scene.inspect import group_rows, length, num, origin, primitive_triangles, table


def test_numbers_read_as_the_typescript_writes_them() -> None:
    assert [num(n) for n in (5, 19196, 1234567)] == ["5", "19,196", "1,234,567"]
    assert [length(m, "cm") for m in (0.44, 0.0194, 1.234567, 1e-12, -0.05)] == [
        "44",
        "1.94",
        "123.5",
        "0",
        "-5",
    ]
    assert length(0.3048, "ft") == "1"


def test_origin_and_columns() -> None:
    assert origin({"min": [-0.2, 0, -0.2], "max": [0.2, 0.5, 0.2]}, "cm") == "floor, centred"
    assert (
        origin({"min": [0, -0.25, 0], "max": [0.4, 0.25, 0.4]}, "cm")
        == "middle, off centre by 20, 20 cm (x, z)"
    )
    assert table([["a", "bb", ""], ["ccc", "d", "e"]]) == ["  a     bb", "  ccc   d    e"]
    assert primitive_triangles({"primitive": "sphere"}) == 2208


def test_grouped_objects_print_as_a_tree() -> None:
    """A group counts its objects, and the triangles of its visible ones (the lamp is hidden)."""
    rows = [
        [n, "box", f"{t} tris", "", "", "", ""]
        for n, t in (("slab", 12), ("desk", 12), ("lamp", 192), ("cart", 12))
    ]
    counted = [
        (None, 12, True),
        ("Floor 1 / Office", 12, True),
        ("Floor 1", 192, False),
        (" Lobby ", 12, True),
    ]
    assert table(group_rows(rows, counted)) == [
        "  slab        box         12 tris",
        "  Floor 1/    2 objects   12 tris",
        "    Office/   1 object    12 tris",
        "      desk    box         12 tris",
        "    lamp      box         192 tris",
        "  Lobby/      1 object    12 tris",
        "    cart      box         12 tris",
    ]
