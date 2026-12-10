# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""Poly Haven's models, for ``geumul find --online``: CC0, no account, a small and clean
set (https://polyhaven.com/models). Its list of models is read once a day and kept in
geumul's folder, so a search after the first needs no network.

A model matches a word by its name, its tags or its categories, or by what it is: the
size table's word for it (scene/sizes.py), so ``seat`` finds Poly Haven's chairs."""

from __future__ import annotations

import json
import os
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any

from geumul.home import geumul_home
from geumul.scene.sizes import _guess

LIST_URL = "https://api.polyhaven.com/assets?type=models"
USER_AGENT = "geumul-cli"
TIMEOUT_S = float(os.environ.get("GEUMUL_DOWNLOAD_TIMEOUT_S", "30"))
#: How long the list read is good for.
FRESH_S = 24 * 3600


class SourceError(Exception):
    pass


def _get(url: str) -> bytes:
    request = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    with urllib.request.urlopen(request, timeout=TIMEOUT_S) as res:
        return res.read()


def _cache() -> Any:
    return geumul_home() / "cache" / "polyhaven-models.json"


def models() -> tuple[dict[str, Any], str | None]:
    """Poly Haven's models by id, and a note when they're from an old copy (it couldn't
    be reached)."""
    cache = _cache()
    if cache.is_file() and time.time() - cache.stat().st_mtime < FRESH_S:
        try:
            return json.loads(cache.read_text()), None
        except ValueError:
            pass
    try:
        data = _get(LIST_URL)
        got = json.loads(data)
        if not isinstance(got, dict):
            raise ValueError("not a list of models")
    except (urllib.error.URLError, OSError, ValueError) as e:
        reason = getattr(e, "reason", None) or e
        if cache.is_file():
            try:
                old = json.loads(cache.read_text())
            except ValueError:
                old = None
            if isinstance(old, dict):
                day = time.strftime("%Y-%m-%d", time.localtime(cache.stat().st_mtime))
                return old, f"Poly Haven couldn't be reached ({reason}); its list from {day}"
        raise SourceError(f"Poly Haven couldn't be reached: {reason}") from None
    cache.parent.mkdir(parents=True, exist_ok=True)
    tmp = cache.with_name(f".{cache.name}.{os.getpid()}.tmp")
    tmp.write_bytes(data)
    tmp.replace(cache)
    return got, None


def _kind(name: str, tags: list[str]) -> str | None:
    """What it is, in the size table's words, by its name. Not by its tags: they say what
    goes with it as well ("bookshelf" on a set of books, "table" on a coffee cart), and
    they still match a search word."""
    del tags
    return _guess(name)


def _hit(word: str, m: dict[str, Any], kind: str | None) -> bool:
    if word in str(m.get("name", "")).casefold():
        return True
    labels = [str(t).casefold() for t in (m.get("tags") or []) + (m.get("categories") or [])]
    if any(word == t or word in t.split() for t in labels):
        return True
    return kind is not None and (word in kind.split() or _guess(word) == kind)


def search(words: list[str], everything: dict[str, Any]) -> list[dict[str, Any]]:
    """The models every word matches, most downloaded first, as find lists them."""
    found = []
    for id_, m in everything.items():
        if not isinstance(m, dict):
            continue
        tags = [str(t) for t in m.get("tags") or []]
        kind = _kind(str(m.get("name", "")), tags)
        if not all(_hit(w, m, kind) for w in words):
            continue
        dims = m.get("dimensions")
        # millimeters, but in no one order: most models give the height last (Blender's
        # Z up), some second. So its box, largest side first, and no claim which is up;
        # find --get measures the file itself
        box = (
            sorted((round(float(v) / 1000, 6) for v in dims), reverse=True)
            if isinstance(dims, list) and len(dims) == 3
            else None
        )
        found.append(
            {
                "source": "polyhaven",
                "id": id_,
                "name": m.get("name") or id_,
                "category": kind,
                "box": box,
                "polygons": m.get("polycount"),
                "license": "CC0",
                "authors": list((m.get("authors") or {}).keys()),
                "page": f"https://polyhaven.com/a/{id_}",
                "picture": m.get("thumbnail_url"),
                "downloads": m.get("download_count") or 0,
            }
        )
    return sorted(found, key=lambda f: -f["downloads"])


FILES_URL = "https://api.polyhaven.com/files/{id}"
#: The resolutions Poly Haven gives a model's textures in.
RESOLUTIONS = ("1k", "2k", "4k")


def download(id_: str, res: str, into: Path) -> Path:
    """A model's glTF and the files it names, at the textures' resolution ``res``, into
    the folder ``into``, each checked against Poly Haven's MD5. The .gltf's path."""
    import hashlib

    try:
        files = json.loads(_get(FILES_URL.format(id=urllib.parse.quote(id_))))
    except urllib.error.HTTPError as e:
        if e.code == 404:
            raise SourceError(f"Poly Haven has no model {id_}") from None
        raise SourceError(f"Poly Haven couldn't be reached: {e}") from None
    except (urllib.error.URLError, OSError, ValueError) as e:
        raise SourceError(f"Poly Haven couldn't be reached: {getattr(e, 'reason', e)}") from None
    gltf = ((files.get("gltf") or {}).get(res) or {}).get("gltf")
    if not gltf:
        have = ", ".join(sorted((files.get("gltf") or {}).keys())) or "none"
        raise SourceError(f"Poly Haven has no glTF of {id_} at {res}; it has {have}")
    wanted = {Path(gltf["url"]).name: gltf, **(gltf.get("include") or {})}
    home = into.resolve()
    for rel, f in wanted.items():
        dest = (home / rel).resolve()
        if not dest.is_relative_to(home):
            raise SourceError(f"Poly Haven named {rel} for {id_}, outside its folder")
        try:
            data = _get(f["url"])
        except (urllib.error.URLError, OSError) as e:
            raise SourceError(f"{rel} didn't download: {getattr(e, 'reason', e)}") from None
        if f.get("md5") and hashlib.md5(data).hexdigest() != f["md5"]:  # noqa: S324  Poly Haven's check
            raise SourceError(f"{rel} didn't download whole: its MD5 isn't Poly Haven's")
        dest.parent.mkdir(parents=True, exist_ok=True)
        dest.write_bytes(data)
    return home / Path(gltf["url"]).name
