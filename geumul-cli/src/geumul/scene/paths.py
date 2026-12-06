# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""Paths into a scene file, as an error, a log line or ``geumul set`` names them:
``lights.key.intensity``, ``objects.seat.at.1``, or ``objects["key light"].at``
for a name that isn't a plain identifier. A port of web/src/scene/paths.ts.

A segment is a ``str`` (an object key) or an ``int`` (a list index). Where the
TypeScript gives ``undefined`` (nothing there), ``get_at`` gives ``MISSING``,
since ``None`` is JSON's null.
"""

from __future__ import annotations

import json
import re
from typing import Any

Path = list[str | int]


class _Missing:
    """JavaScript's undefined: no value at all, as opposed to null (None)."""

    def __repr__(self) -> str:
        return "MISSING"

    def __bool__(self) -> bool:
        return False


MISSING: Any = _Missing()

# JavaScript's \w is ASCII only.
_PLAIN = re.compile(r"[A-Za-z_$][\w$-]*", re.ASCII)
_INDEX = re.compile(r"0|[1-9][0-9]*")
_SURROGATE = re.compile("[\ud800-\udfff]")


def _json_string(s: str) -> str:
    """JSON.stringify(s): as json.dumps, but a lone surrogate written as \\uXXXX."""
    out = json.dumps(s, ensure_ascii=False)
    return _SURROGATE.sub(lambda m: f"\\u{ord(m.group()):04x}", out)


def format_path(path: Path) -> str:
    out = ""
    for seg in path:
        if not isinstance(seg, str):
            out += f".{seg}" if out else str(seg)
        elif _PLAIN.fullmatch(seg):
            out += f".{seg}" if out else seg
        else:
            out += f"[{_json_string(seg)}]"
    return out


def parse_path(text: str) -> Path:
    """The inverse of format_path. Raises ValueError on a malformed path."""
    path: Path = []
    i = 0
    while i < len(text):
        if text[i] == "[":
            end = _find_quote_end(text, i + 1)
            if end < 0 or text[end + 1 : end + 2] != "]":
                raise ValueError(f'can\'t read the path "{text}"')
            path.append(json.loads(text[i + 1 : end + 1]))
            i = end + 2
            if text[i : i + 1] == ".":
                i += 1
            continue
        j = i
        while j < len(text) and text[j] != "." and text[j] != "[":
            j += 1
        seg = text[i:j]
        if not seg:
            raise ValueError(f'can\'t read the path "{text}"')
        path.append(int(seg) if re.fullmatch(r"[0-9]+", seg) else seg)
        i = j + 1 if text[j : j + 1] == "." else j
    if not path:
        raise ValueError("the path is empty")
    return path


def _find_quote_end(text: str, start: int) -> int:
    if text[start : start + 1] != '"':
        return -1
    i = start + 1
    while i < len(text):
        if text[i] == "\\":
            i += 1
        elif text[i] == '"':
            return i
        i += 1
    return -1


def _index(seg: str | int) -> int | None:
    """The list index a segment names, as JavaScript reads ``list[seg]``."""
    if isinstance(seg, int):
        return seg if seg >= 0 else None
    return int(seg) if _INDEX.fullmatch(seg) and int(seg) < 2**32 - 1 else None


def _key(seg: str | int) -> str:
    """The object key a segment names: ``obj[0]`` is ``obj["0"]``."""
    return seg if isinstance(seg, str) else str(seg)


def get_at(root: Any, path: Path) -> Any:
    node = root
    for seg in path:
        if isinstance(node, dict):
            node = node.get(_key(seg), MISSING)
        elif isinstance(node, list):
            if seg == "length":
                node = len(node)
                continue
            i = _index(seg)
            node = node[i] if i is not None and i < len(node) else MISSING
        else:
            return MISSING
    return node


def set_at(root: Any, path: Path, value: Any) -> Any:
    """A copy of ``root`` with ``value`` at ``path``, making objects on the way as needed."""
    if not path:
        return value
    head, rest = path[0], path[1:]
    if isinstance(root, dict | list):
        base: Any = root
    else:
        base = [] if isinstance(head, int) else {}
    if isinstance(base, list):
        copy = list(base)
        i = _index(head)
        if i is None:  # a property on the array that JSON doesn't see
            return copy
        inner = copy[i] if i < len(copy) else MISSING
        while len(copy) <= i:  # JavaScript leaves holes, which JSON writes as null
            copy.append(None)
        copy[i] = set_at(inner, rest, value)
        return copy
    key = _key(head)
    copy = dict(base)
    copy[key] = set_at(base.get(key, MISSING), rest, value)
    if key not in base and _index(key) is not None:
        return js_ordered(copy)  # JavaScript keeps array-index keys first
    return copy


def js_keys(d: dict[str, Any]) -> list[str]:
    """A JavaScript object's keys in its order: array-index keys ("0", "10")
    first, ascending, then the others in insertion order."""
    index = sorted((k for k in d if _index(k) is not None), key=int)
    return index + [k for k in d if _index(k) is None]


def js_ordered(d: dict[str, Any]) -> dict[str, Any]:
    """A copy of ``d`` with its keys in JavaScript's order (one level)."""
    return {k: d[k] for k in js_keys(d)}
