# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""Naming an asset, as src/assets/ref.ts does. An id is fixed-length and
opaque: "a_" and 8 lowercase Crockford base32 characters (no i, l, o or u), 40
random bits, never made from a file name. Being one length, no id is a prefix
of another, so a token found in text never matches the wrong asset.

The token Mycelium messages carry is ``geumul:<project>/<8 chars>``, or with a
version, ``geumul:<project>/<8 chars>@v3``; messages from before the project
was named say ``geumul:<8 chars>``. Anywhere a command names an asset, the id,
a token in either form or the file's path will do.
"""

from __future__ import annotations

import re
import secrets
from collections.abc import Callable

CROCKFORD = "0123456789abcdefghjkmnpqrstvwxyz"
BODY = "[0-9a-hjkmnp-tv-z]{8}"
#: Matched with fullmatch: `$` in Python also matches before a final newline.
ID = re.compile(f"a_{BODY}")
#: A project's slug, as home.slugify makes it.
SLUG = r"[a-z0-9]+(?:-[a-z0-9]+)*"
_REF = re.compile(f"(?:geumul:(?:{SLUG}/)?|a_)({BODY})(?:@v([0-9]+))?")


def is_id(text: object) -> bool:
    return isinstance(text, str) and ID.fullmatch(text) is not None


def new_id(taken: Callable[[str], bool] = lambda _id: False) -> str:
    """A new id, not one ``taken`` already has."""
    while True:
        n = secrets.randbits(40)  # 8 characters of 5 bits each
        body = "".join(CROCKFORD[(n >> (5 * (7 - i))) & 31] for i in range(8))
        if not taken(i := f"a_{body}"):
            return i


def parse_ref(text: str) -> tuple[str, int | None] | None:
    """An id or a token, as (the id, the version it names or None); None for anything else, such as a path."""
    m = _REF.fullmatch(text.strip())
    if not m:
        return None
    return f"a_{m.group(1)}", int(m.group(2)) if m.group(2) else None


def token_of(asset_id: str, v: int | None = None, project: str | None = None) -> str:
    """The token for an asset, or one version of it; in its project, when given."""
    return f"geumul:{project + '/' if project else ''}{asset_id[2:]}" + (
        "" if v is None else f"@v{v}"
    )
