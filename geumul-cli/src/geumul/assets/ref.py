# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""Naming an asset, as src/assets/ref.ts does. An id is fixed-length and
opaque: "a_" and 8 lowercase Crockford base32 characters (no i, l, o or u), 40
random bits, never made from a file name. Being one length, no id is a prefix
of another, so a token found in text never matches the wrong asset.

The link Mycelium messages carry is ``geumul:<project>/<8 chars>``, or for one
version, ``geumul:<project>/<8 chars>@3fa9c1d2``: the start of its bytes'
sha256, since a version is its hash (log.py). Messages from before the
project was named say ``geumul:<8 chars>``, and older ones name a version by
its label, ``@v3``, which still reads as the 3rd version by time. Anywhere a
command names an asset, the id, a link in any of these forms or the file's
path will do.
"""

from __future__ import annotations

import re
import secrets
from collections.abc import Callable
from typing import NamedTuple

CROCKFORD = "0123456789abcdefghjkmnpqrstvwxyz"
BODY = "[0-9a-hjkmnp-tv-z]{8}"
#: Matched with fullmatch: `$` in Python also matches before a final newline.
ID = re.compile(f"a_{BODY}")
#: A project's slug, as home.slugify makes it.
SLUG = r"[a-z0-9]+(?:-[a-z0-9]+)*"
#: How much of a version's sha256 a link carries.
PIN = 8
#: A version in a link: its label (``@v3``, older links) or the start of its hash.
VERSION = rf"@(?:v([0-9]+)|([0-9a-f]{{{PIN},64}}))"
_REF = re.compile(f"(?:geumul:(?:{SLUG}/)?|a_)({BODY})(?:{VERSION})?")


class Named(NamedTuple):
    """What a link names: the asset, and the version, by its label or its hash, if any."""

    id: str
    v: int | None = None
    sha: str | None = None


def is_id(text: object) -> bool:
    return isinstance(text, str) and ID.fullmatch(text) is not None


def new_id(taken: Callable[[str], bool] = lambda _id: False) -> str:
    """A new id, not one ``taken`` already has."""
    while True:
        n = secrets.randbits(40)  # 8 characters of 5 bits each
        body = "".join(CROCKFORD[(n >> (5 * (7 - i))) & 31] for i in range(8))
        if not taken(i := f"a_{body}"):
            return i


def parse_ref(text: str) -> Named | None:
    """An id or a link, as what it names; None for anything else, such as a path."""
    m = _REF.fullmatch(text.strip())
    if not m:
        return None
    return Named(f"a_{m.group(1)}", int(m.group(2)) if m.group(2) else None, m.group(3))


def token_of(asset_id: str, project: str | None = None, sha: str | None = None) -> str:
    """The link to an asset, in its project when given; to one version, by its hash, when ``sha`` is given."""
    return f"geumul:{project + '/' if project else ''}{asset_id[2:]}" + (
        f"@{sha[:PIN]}" if sha else ""
    )
