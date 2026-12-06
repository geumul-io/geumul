# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""The one writer for scene files, as web/src/scene/edit.ts is: an edit changes only
the text of the value it names, so comments, key order and formatting
everywhere else stay as they were. A value that isn't in the file yet is
inserted, indented as the file is. Byte for byte what the TypeScript writes
(scene/jsonc.py is jsonc-parser, ported)."""

from __future__ import annotations

import json
import re
from dataclasses import dataclass
from typing import Any

from geumul.js import stringify
from geumul.scene import jsonc
from geumul.scene.paths import Path, format_path, get_at, parse_path


@dataclass
class Edit:
    path: Path
    value: Any
    #: Take the key out of the file instead (the studio's undo of a value that wasn't written before).
    remove: bool = False


class EditError(ValueError):
    pass


def apply_scene_edits(text: str, edits: list[Edit]) -> str:
    """The text with every edit applied, in order. Raises if the text isn't JSON."""
    for e in edits:
        text = _apply_one(text, e)
    return text


_REST = re.compile(r"\s*(//[^\n\r  ]*)?")


def _apply_one(text: str, edit: Edit) -> str:
    path, value = edit.path, edit.value
    root = jsonc.parse_tree(text)
    if root is None:
        raise EditError("the scene file isn't JSON")
    node = jsonc.find_node(root, path)
    if edit.remove:
        return _remove_key(text, node, path)
    if node is not None and _is_inline(value):
        return text[: node.offset] + _inline(value) + text[node.offset + node.length :]
    # A new key goes in by hand, so nothing else in the object moves.
    parent = jsonc.find_node(root, path[:-1]) if len(path) > 1 else None
    key = path[-1]
    written = None if node is not None else _one_line(value)
    if (
        node is None
        and parent is not None
        and parent.type == "object"
        and isinstance(key, str)
        and written
    ):
        own = text[parent.offset : parent.offset + parent.length]
        member = f"{stringify(key)}: {written}"
        last = parent.children[-1] if parent.children else None
        if "\n" not in own:
            close = parent.offset + parent.length - 1
            if last is not None:
                end = last.offset + last.length
                return text[:end] + f", {member}" + text[end:]
            return text[: parent.offset] + f"{{ {member} }}" + text[close + 1 :]
        if last is not None:
            end = last.offset + last.length
            line_start = text.rfind("\n", 0, last.offset + 1) + 1
            indent = text[line_start : last.offset]
            line_end = text.find("\n", end)
            cr = line_end > 0 and text[line_end - 1] == "\r"
            rest = "" if line_end < 0 else text[end : line_end - 1 if cr else line_end]
            if re.fullmatch(r"\s*", indent) and line_end >= 0 and _REST.fullmatch(rest):
                nl = "\r\n" if cr else "\n"
                line_break = line_end - 1 if cr else line_end
                return text[:end] + "," + rest + nl + indent + member + text[line_break:]
    # modify() makes missing objects on the way, but it can't make a list.
    for i in range(1, len(path)):
        if isinstance(path[i], int) and jsonc.find_node(root, path[:i]) is None:
            raise EditError(
                f"there's no {format_path(path[:i])} in the file to put {format_path(path)} in"
            )
    return jsonc.apply_edits(text, jsonc.modify(text, path, value, _formatting(text)))


def _remove_key(text: str, node: jsonc.Node | None, path: Path) -> str:
    """The text without the key ``path`` names, cut out by hand so nothing else
    moves: with the comma and space before it, or, for the first key, up to the
    next one; an object left empty is ``{}``. Not there already: the text as it is."""
    if node is None:
        return text
    prop = node.parent
    obj = prop.parent if prop is not None else None
    if (
        prop is None
        or prop.type != "property"
        or obj is None
        or obj.type != "object"
        or not obj.children
    ):
        raise EditError(f"{format_path(path)} isn't a key of an object, so it can't be taken out")
    kids = obj.children
    i = next(n for n, k in enumerate(kids) if k is prop)
    if i > 0:
        prev = kids[i - 1]
        return text[: prev.offset + prev.length] + text[prop.offset + prop.length :]
    if len(kids) > 1:
        return text[: prop.offset] + text[kids[1].offset :]
    return text[: obj.offset] + "{}" + text[obj.offset + obj.length :]


def _is_inline(value: Any) -> bool:
    if not isinstance(value, dict | list):
        return True
    return isinstance(value, list) and all(not isinstance(v, dict | list) for v in value)


def _one_line(value: Any) -> str | None:
    def write(v: Any) -> str:
        if isinstance(v, list):
            return "[" + ", ".join(write(x) for x in v) + "]"
        if isinstance(v, dict):
            if not v:
                return "{}"
            return "{ " + ", ".join(f"{stringify(k)}: {write(x)}" for k, x in v.items()) + " }"
        return stringify(v)

    out = write(value)
    return out if len(out) <= 100 else None


def _inline(value: Any) -> str:
    return (
        "[" + ", ".join(stringify(v) for v in value) + "]"
        if isinstance(value, list)
        else stringify(value)
    )


def _formatting(text: str) -> jsonc.Formatting:
    m = re.search(r"^([ \t]+)\S", text, re.M)
    indent = m.group(1) if m else "  "
    eol = "\r\n" if "\r\n" in text else "\n"
    if indent.startswith("\t"):
        return jsonc.Formatting(insert_spaces=False, tab_size=1, eol=eol)
    return jsonc.Formatting(insert_spaces=True, tab_size=len(indent), eol=eol)


def _reject(c: str) -> Any:
    raise ValueError(c)


def json_parse(text: str) -> Any:
    """JSON.parse: strict JSON (no NaN), objects in JavaScript's key order, numbers as doubles."""
    return json.loads(
        text,
        object_pairs_hook=lambda pairs: jsonc.js_ordered(dict(pairs)),
        parse_constant=_reject,
        parse_int=lambda s: int(s) if abs(int(s)) <= 2**53 else float(s),
    )


def parse_assignment(arg: str) -> Edit:
    """``path=value`` as ``geumul set`` takes it: the value is JSON when it parses
    as JSON, and a plain string otherwise (``#fff4e8``, ``44cm``)."""
    eq = arg.find("=")
    if eq <= 0:
        raise EditError(f'"{arg}" should be path=value, such as materials.wire.roughness=0.2')
    path = parse_path(arg[:eq])
    text = arg[eq + 1 :]
    try:
        value = json_parse(text)
    except ValueError:
        value = text
    return Edit(path, value)


value_at = get_at
