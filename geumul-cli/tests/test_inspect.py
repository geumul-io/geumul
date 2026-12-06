# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""inspect's pieces without Node (test_mixed.py and the parity suite hold the
whole report to the TypeScript's)."""

from __future__ import annotations

from geumul.scene.inspect import length, num, origin, primitive_triangles, table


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
