# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""JavaScript's number formatting and string order, as geumul.js gives them;
the expected values are Node 22's own answers."""

from __future__ import annotations

import math

from geumul.js import js_round, js_str, locale_key, stringify, to_fixed, to_precision

XS = [
    0.0194,
    0.05,
    1e-7,
    1e21,
    123456789012345680000,
    0.30000000000000004,
    5e-324,
    -0.0004,
    1.005,
    2.5,
    -2.5,
    0.44,
]


def test_string_of_a_number() -> None:
    assert [js_str(float(x)) for x in XS] == [
        "0.0194", "0.05", "1e-7", "1e+21", "123456789012345680000", "0.30000000000000004",
        "5e-324", "-0.0004", "1.005", "2.5", "-2.5", "0.44",
    ]  # fmt: skip


def test_to_fixed_and_to_precision() -> None:
    assert [to_fixed(float(x), 3) for x in XS] == [
        "0.019", "0.050", "0.000", "1e+21", "123456789012345683968.000", "0.300",
        "0.000", "-0.000", "1.005", "2.500", "-2.500", "0.440",
    ]  # fmt: skip
    assert [to_precision(float(x), 3) for x in XS[:6]] == [
        "0.0194",
        "0.0500",
        "1.00e-7",
        "1.00e+21",
        "1.23e+20",
        "0.300",
    ]


def test_math_round() -> None:
    assert [js_round(x) for x in (2.5, -2.5, 0.49999999999999994, -0.5)] == [3, -2, 0, 0]


def test_stringify() -> None:
    assert stringify({"a": [1, 1.0, 0.0194, -0.0, math.nan, math.inf, None, True], "é\n": "x"}) == (
        '{"a":[1,1,0.0194,0,null,null,null,true],"é\\n":"x"}'
    )


def test_locale_compare_order() -> None:
    words = [
        "b",
        "B",
        "a",
        "A",
        "_x",
        "-x",
        "10",
        "9",
        "Zed",
        "zed",
        "é",
        "e",
        "f",
        "rèsume",
        "résumé",
        "Résumé",
        "resume",
    ]
    assert sorted(words, key=locale_key) == [
        "_x", "-x", "10", "9", "a", "A", "b", "B", "e", "é", "f", "resume", "résumé", "Résumé", "rèsume", "zed", "Zed",
    ]  # fmt: skip
