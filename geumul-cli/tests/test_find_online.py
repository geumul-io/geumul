# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""geumul find --online: Poly Haven's models beside the project's (sources/polyhaven.py).
The list is a made-up one, in Poly Haven's form; nothing here reaches the network."""

from __future__ import annotations

import json
import os
import time
import urllib.error

import pytest

from geumul.sources import polyhaven

LIST = {
    "GreenChair_01": {
        "name": "Green Chair 01", "categories": ["furniture", "seating"],
        "tags": ["chair", "green", "fabric"], "authors": {"Kirill Sannikov": "All"},
        "dimensions": [673.09, 664.39, 1058.51], "polycount": 9000, "download_count": 500,
        "thumbnail_url": "https://cdn.polyhaven.com/asset_img/thumbs/GreenChair_01.png",
    },
    "wooden_stool_01": {
        "name": "Wooden Stool 01", "categories": ["furniture", "seating"],
        "tags": ["wood", "stool"], "authors": {"A. Maker": "All", "B. Maker": "Textures"},
        "dimensions": [400, 400, 650], "download_count": 900,
    },
    "Rockingchair_01": {
        "name": "Rocking Chair 01", "categories": ["furniture"],
        "tags": ["chair", "wood", "vintage"], "authors": {"Jorge Camacho": "All"},
        "dimensions": [708.13, 833.48, 994.93], "download_count": 100,
    },
    "decorative_book_set_01": {
        "name": "Decorative Book Set 01", "categories": ["decorative"],
        "tags": ["books", "bookshelf"], "authors": {}, "download_count": 50,
    },
    "boulder_01": {"name": "Boulder 01", "categories": ["rocks"], "tags": ["rock"], "authors": {}},
}  # fmt: skip


@pytest.fixture
def online(monkeypatch: pytest.MonkeyPatch) -> list[str]:
    asked: list[str] = []

    def get(url: str) -> bytes:
        asked.append(url)
        return json.dumps(LIST).encode()

    monkeypatch.setattr(polyhaven, "_get", get)
    return asked


def test_poly_havens_models_are_found_by_what_they_are(online: list[str]) -> None:
    everything, old = polyhaven.models()
    assert old is None
    ids = lambda *words: [m["id"] for m in polyhaven.search(list(words), everything)]  # noqa: E731
    # "seat" is a chair's word in the size table; most downloaded first
    assert ids("seat") == ["GreenChair_01", "Rockingchair_01"]
    assert ids("wood") == ["wooden_stool_01", "Rockingchair_01"]
    assert ids("wood", "chair") == ["Rockingchair_01"]
    assert ids("seating") == ["wooden_stool_01", "GreenChair_01"]  # a category
    assert ids("spaceship") == []
    # what it is comes from its name: a set of books tagged "bookshelf" isn't one
    books = polyhaven.search(["books"], everything)[0]
    assert books["id"] == "decorative_book_set_01" and books["category"] is None
    green = polyhaven.search(["green"], everything)[0]
    # Poly Haven's dimensions are millimeters, Z up: width, depth, height
    # Poly Haven's dimensions are millimeters, in no one order: its box, largest first
    assert green["box"] == pytest.approx([1.05851, 0.67309, 0.66439])
    assert "size" not in green
    assert green["category"] == "chair" and green["license"] == "CC0"
    assert green["page"] == "https://polyhaven.com/a/GreenChair_01"


def test_the_list_is_read_once_a_day(online: list[str], monkeypatch: pytest.MonkeyPatch) -> None:
    polyhaven.models()
    polyhaven.models()
    assert online == [polyhaven.LIST_URL]
    # a day on, and Poly Haven can't be reached: the old list, said so
    cache = polyhaven._cache()
    day_ago = time.time() - polyhaven.FRESH_S - 60
    os.utime(cache, (day_ago, day_ago))

    def down(url: str) -> bytes:
        raise urllib.error.URLError("no network")

    monkeypatch.setattr(polyhaven, "_get", down)
    everything, old = polyhaven.models()
    assert "GreenChair_01" in everything and old is not None
    assert old.startswith("Poly Haven couldn't be reached (no network); its list from ")
    cache.unlink()
    with pytest.raises(polyhaven.SourceError, match="couldn't be reached: no network"):
        polyhaven.models()


def test_find_online_lists_them_after_the_projects(project, geumul, online: list[str]) -> None:
    code, out, err = geumul("find", "seat", "--online")
    assert code == 0, err
    got = json.loads(out)
    assert got["matches"] == []
    assert [
        (o["source"], o["id"], o["page"], o["category"], o["license"], o["authors"])
        for o in got["online"]
    ] == [
        (
            "polyhaven",
            "GreenChair_01",
            "https://polyhaven.com/a/GreenChair_01",
            "chair",
            "CC0",
            ["Kirill Sannikov"],
        ),
        (
            "polyhaven",
            "Rockingchair_01",
            "https://polyhaven.com/a/Rockingchair_01",
            "chair",
            "CC0",
            ["Jorge Camacho"],
        ),
    ]
    assert got["online"][0]["box"] == pytest.approx([1.0585, 0.673, 0.6644], abs=1e-3)
    code, out, _ = geumul("--json", "find", "stool", "--online")
    got = json.loads(out)
    assert got["matches"] == [] and [o["id"] for o in got["online"]] == ["wooden_stool_01"]
    assert got["online"][0]["authors"] == ["A. Maker", "B. Maker"]
    # without --online, nothing is asked
    online.clear()
    code, out, _ = geumul("--json", "find", "stool")
    assert "online" not in json.loads(out) and online == []


def test_find_online_without_a_network_still_finds_the_projects(
    project, geumul, monkeypatch: pytest.MonkeyPatch
) -> None:
    def down(url: str) -> bytes:
        raise urllib.error.URLError("no network")

    monkeypatch.setattr(polyhaven, "_get", down)
    code, out, err = geumul("find", "seat", "--online")
    assert code == 0
    assert "Poly Haven couldn't be reached: no network" in err
