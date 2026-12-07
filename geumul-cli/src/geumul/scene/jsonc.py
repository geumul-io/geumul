# SPDX-License-Identifier: MIT AND Apache-2.0
# Copyright (c) Microsoft Corporation (jsonc-parser 3.3.1, MIT)
# Copyright 2026 Julia Valenti
#
# The parts of Microsoft's jsonc-parser (node-jsonc-parser 3.3.1:
# impl/scanner.ts, parser.ts, edit.ts, format.ts) that geumul's scene files
# use, ported line for line, so a scene edited by the Python CLI comes out
# byte for byte as the TypeScript one writes it. See NOTICE.

# ruff: noqa: ARG005 - the visitor's callbacks take every argument jsonc-parser passes

"""JSON with comments: parse it (with errors, never raising), find a value's
place in the text, and change one value while leaving the rest as written.

Offsets index the Python string. (jsonc-parser's are UTF-16 units; they're only
ever used to slice the same text, so the results are the same.)
"""

from __future__ import annotations

import re
from collections.abc import Callable
from dataclasses import dataclass
from typing import Any

from geumul.js import stringify

# ── the scanner ──────────────────────────────────────────────────────────────

OPEN_BRACE, CLOSE_BRACE, OPEN_BRACKET, CLOSE_BRACKET, COMMA, COLON = 1, 2, 3, 4, 5, 6
NULL, TRUE, FALSE, STRING, NUMBER = 7, 8, 9, 10, 11
LINE_COMMENT, BLOCK_COMMENT, LINE_BREAK, TRIVIA, UNKNOWN, EOF = 12, 13, 14, 15, 16, 17

#: Scan errors.
(
    _NONE,
    _END_OF_COMMENT,
    _END_OF_STRING,
    _END_OF_NUMBER,
    _INVALID_UNICODE,
    _INVALID_ESCAPE,
    _INVALID_CHAR,
) = range(7)

#: ParseErrorCode, by number, as printParseErrorCode names them.
PARSE_ERRORS = {
    1: "InvalidSymbol", 2: "InvalidNumberFormat", 3: "PropertyNameExpected", 4: "ValueExpected",
    5: "ColonExpected", 6: "CommaExpected", 7: "CloseBraceExpected", 8: "CloseBracketExpected",
    9: "EndOfFileExpected", 10: "InvalidCommentToken", 11: "UnexpectedEndOfComment",
    12: "UnexpectedEndOfString", 13: "UnexpectedEndOfNumber", 14: "InvalidUnicode",
    15: "InvalidEscapeCharacter", 16: "InvalidCharacter",
}  # fmt: skip


def print_parse_error_code(code: int) -> str:
    return PARSE_ERRORS.get(code, "<unknown ParseErrorCode>")


def _ws(ch: str) -> bool:
    return ch in (" ", "\t")


def _eol(ch: str) -> bool:
    return ch in ("\n", "\r")


def _digit(ch: str) -> bool:
    return "0" <= ch <= "9"


_ESCAPES = {'"': '"', "\\": "\\", "/": "/", "b": "\b", "f": "\f", "n": "\n", "r": "\r", "t": "\t"}


class Scanner:
    """createScanner(text, false): every token, trivia included."""

    def __init__(self, text: str) -> None:
        self.text = text
        self.len = len(text)
        self.pos = 0
        self.value = ""
        self.token_offset = 0
        self.token = UNKNOWN
        self.error = _NONE

    def _at(self, i: int) -> str:
        return self.text[i] if 0 <= i < self.len else ""

    def _hex(self, count: int) -> int:
        digits = value = 0
        while digits < count:
            ch = self._at(self.pos)
            if ch and ch in "0123456789abcdefABCDEF":
                value = value * 16 + int(ch, 16)
            else:
                break
            self.pos += 1
            digits += 1
        return value if digits >= count else -1

    def _number(self) -> str:
        t, start = self.text, self.pos
        if self._at(self.pos) == "0":
            self.pos += 1
        else:
            self.pos += 1
            while self.pos < self.len and _digit(t[self.pos]):
                self.pos += 1
        if self.pos < self.len and t[self.pos] == ".":
            self.pos += 1
            if self.pos < self.len and _digit(t[self.pos]):
                self.pos += 1
                while self.pos < self.len and _digit(t[self.pos]):
                    self.pos += 1
            else:
                self.error = _END_OF_NUMBER
                return t[start : self.pos]
        end = self.pos
        if self.pos < self.len and t[self.pos] in "Ee":
            self.pos += 1
            if (self.pos < self.len and t[self.pos] == "+") or self._at(self.pos) == "-":
                self.pos += 1
            if self.pos < self.len and _digit(t[self.pos]):
                self.pos += 1
                while self.pos < self.len and _digit(t[self.pos]):
                    self.pos += 1
                end = self.pos
            else:
                self.error = _END_OF_NUMBER
        return t[start:end]

    def _string(self) -> str:
        t = self.text
        result, start = "", self.pos
        while True:
            if self.pos >= self.len:
                result += t[start : self.pos]
                self.error = _END_OF_STRING
                break
            ch = t[self.pos]
            if ch == '"':
                result += t[start : self.pos]
                self.pos += 1
                break
            if ch == "\\":
                result += t[start : self.pos]
                self.pos += 1
                if self.pos >= self.len:
                    self.error = _END_OF_STRING
                    break
                ch2 = t[self.pos]
                self.pos += 1
                if ch2 in _ESCAPES:
                    result += _ESCAPES[ch2]
                elif ch2 == "u":
                    ch3 = self._hex(4)
                    if ch3 >= 0:
                        result += chr(ch3)
                    else:
                        self.error = _INVALID_UNICODE
                else:
                    self.error = _INVALID_ESCAPE
                start = self.pos
                continue
            if ord(ch) <= 0x1F:
                if _eol(ch):
                    result += t[start : self.pos]
                    self.error = _END_OF_STRING
                    break
                self.error = _INVALID_CHAR  # marked, and the string goes on
            self.pos += 1
        return _join_surrogates(result)

    def scan(self) -> int:
        self.token = self._scan()
        return self.token

    def _scan(self) -> int:
        t = self.text
        self.value = ""
        self.error = _NONE
        self.token_offset = self.pos
        if self.pos >= self.len:
            self.token_offset = self.len
            return EOF
        code = t[self.pos]
        if _ws(code):
            while _ws(self._at(self.pos)):
                self.value += t[self.pos]
                self.pos += 1
            return TRIVIA
        if _eol(code):
            self.pos += 1
            self.value += code
            if code == "\r" and self._at(self.pos) == "\n":
                self.pos += 1
                self.value += "\n"
            return LINE_BREAK
        single = {
            "{": OPEN_BRACE,
            "}": CLOSE_BRACE,
            "[": OPEN_BRACKET,
            "]": CLOSE_BRACKET,
            ":": COLON,
            ",": COMMA,
        }
        if code in single:
            self.pos += 1
            return single[code]
        if code == '"':
            self.pos += 1
            self.value = self._string()
            return STRING
        if code == "/":
            start = self.pos
            if self._at(self.pos + 1) == "/":
                self.pos += 2
                while self.pos < self.len and not _eol(t[self.pos]):
                    self.pos += 1
                self.value = t[start : self.pos]
                return LINE_COMMENT
            if self._at(self.pos + 1) == "*":
                self.pos += 2
                closed = False
                while self.pos < self.len - 1:
                    if t[self.pos] == "*" and t[self.pos + 1] == "/":
                        self.pos += 2
                        closed = True
                        break
                    ch = t[self.pos]
                    self.pos += 1
                    if ch == "\r" and self._at(self.pos) == "\n":
                        self.pos += 1
                if not closed:
                    self.pos += 1
                    self.error = _END_OF_COMMENT
                self.value = t[start : min(self.pos, self.len)]
                return BLOCK_COMMENT
            self.value += code
            self.pos += 1
            return UNKNOWN
        if code == "-":
            self.value += code
            self.pos += 1
            if self.pos == self.len or not _digit(t[self.pos]):
                return UNKNOWN
            self.value += self._number()
            return NUMBER
        if _digit(code):
            self.value += self._number()
            return NUMBER
        while self.pos < self.len and _unknown_content(t[self.pos]):
            self.pos += 1
        if self.token_offset != self.pos:
            self.value = t[self.token_offset : self.pos]
            return {"true": TRUE, "false": FALSE, "null": NULL}.get(self.value, UNKNOWN)
        self.value += code
        self.pos += 1
        return UNKNOWN

    @property
    def token_length(self) -> int:
        return self.pos - self.token_offset


def count_comments(text: str) -> int:
    """How many // and /* */ comments the text has (not counting any inside strings)."""
    sc, n = Scanner(text), 0
    while (token := sc.scan()) != EOF:
        n += token in (LINE_COMMENT, BLOCK_COMMENT)
    return n


def _unknown_content(ch: str) -> bool:
    return not (_ws(ch) or _eol(ch) or ch in '}]{[":,/')


def _join_surrogates(s: str) -> str:
    """\\ud83d\\ude00 as one character, as a JavaScript string holds it."""
    if not re.search("[\ud800-\udfff]", s):
        return s
    return s.encode("utf-16", "surrogatepass").decode("utf-16", "replace")


# ── the parser ───────────────────────────────────────────────────────────────


@dataclass
class ParseError:
    error: int
    offset: int
    length: int


@dataclass(eq=False)
class Node:
    type: str
    offset: int
    length: int = -1
    parent: Node | None = None
    children: list[Node] | None = None
    value: Any = None
    colon_offset: int | None = None


@dataclass
class _Visitor:
    on_object_begin: Callable[[int, int], None] = lambda o, n: None
    on_object_property: Callable[[str, int, int], None] = lambda v, o, n: None
    on_object_end: Callable[[int, int], None] = lambda o, n: None
    on_array_begin: Callable[[int, int], None] = lambda o, n: None
    on_array_end: Callable[[int, int], None] = lambda o, n: None
    on_literal_value: Callable[[Any, int, int], None] = lambda v, o, n: None
    on_separator: Callable[[str, int, int], None] = lambda s, o, n: None
    on_error: Callable[[int, int, int], None] = lambda e, o, n: None


def _number_value(text: str) -> int | float:
    """Number(text) for a JSON number token: an int when it is one exactly, as JSON.parse's doubles print."""
    try:
        if re.fullmatch(r"-?\d+", text):
            n = int(text)
            return n if abs(n) <= 2**53 else float(n)
        return float(text)
    except ValueError:
        return float("nan")


def visit(
    text: str, v: _Visitor, *, allow_trailing_comma: bool = False, disallow_comments: bool = False
) -> None:
    sc = Scanner(text)

    def err(code: int) -> None:
        v.on_error(code, sc.token_offset, sc.token_length)

    def scan_next() -> int:
        while True:
            token = sc.scan()
            e = sc.error
            if e == _INVALID_UNICODE:
                handle_error(14)
            elif e == _INVALID_ESCAPE:
                handle_error(15)
            elif e == _END_OF_NUMBER:
                handle_error(13)
            elif e == _END_OF_COMMENT:
                if not disallow_comments:
                    handle_error(11)
            elif e == _END_OF_STRING:
                handle_error(12)
            elif e == _INVALID_CHAR:
                handle_error(16)
            if token in (LINE_COMMENT, BLOCK_COMMENT):
                if disallow_comments:
                    handle_error(10)
            elif token == UNKNOWN:
                handle_error(1)
            elif token in (TRIVIA, LINE_BREAK):
                pass
            else:
                return token

    def handle_error(
        code: int, skip_until_after: tuple[int, ...] = (), skip_until: tuple[int, ...] = ()
    ) -> None:
        err(code)
        if skip_until_after or skip_until:
            token = sc.token
            while token != EOF:
                if token in skip_until_after:
                    scan_next()
                    break
                if token in skip_until:
                    break
                token = scan_next()

    def parse_string(is_value: bool) -> bool:
        if is_value:
            v.on_literal_value(sc.value, sc.token_offset, sc.token_length)
        else:
            v.on_object_property(sc.value, sc.token_offset, sc.token_length)
        scan_next()
        return True

    def parse_literal() -> bool:
        token = sc.token
        if token == NUMBER:
            value = _number_value(sc.value)
            if value != value:  # NaN
                handle_error(2)
                value = 0
            v.on_literal_value(value, sc.token_offset, sc.token_length)
        elif token in (NULL, TRUE, FALSE):
            v.on_literal_value(
                {NULL: None, TRUE: True, FALSE: False}[token], sc.token_offset, sc.token_length
            )
        else:
            return False
        scan_next()
        return True

    def parse_property() -> bool:
        if sc.token != STRING:
            handle_error(3, (), (CLOSE_BRACE, COMMA))
            return False
        parse_string(False)
        if sc.token == COLON:
            v.on_separator(":", sc.token_offset, sc.token_length)
            scan_next()
            if not parse_value():
                handle_error(4, (), (CLOSE_BRACE, COMMA))
        else:
            handle_error(5, (), (CLOSE_BRACE, COMMA))
        return True

    def parse_object() -> bool:
        v.on_object_begin(sc.token_offset, sc.token_length)
        scan_next()
        needs_comma = False
        while sc.token not in (CLOSE_BRACE, EOF):
            if sc.token == COMMA:
                if not needs_comma:
                    handle_error(4)
                v.on_separator(",", sc.token_offset, sc.token_length)
                scan_next()
                if sc.token == CLOSE_BRACE and allow_trailing_comma:
                    break
            elif needs_comma:
                handle_error(6)
            if not parse_property():
                handle_error(4, (), (CLOSE_BRACE, COMMA))
            needs_comma = True
        v.on_object_end(sc.token_offset, sc.token_length)
        if sc.token != CLOSE_BRACE:
            handle_error(7, (CLOSE_BRACE,), ())
        else:
            scan_next()
        return True

    def parse_array() -> bool:
        v.on_array_begin(sc.token_offset, sc.token_length)
        scan_next()
        needs_comma = False
        while sc.token not in (CLOSE_BRACKET, EOF):
            if sc.token == COMMA:
                if not needs_comma:
                    handle_error(4)
                v.on_separator(",", sc.token_offset, sc.token_length)
                scan_next()
                if sc.token == CLOSE_BRACKET and allow_trailing_comma:
                    break
            elif needs_comma:
                handle_error(6)
            if not parse_value():
                handle_error(4, (), (CLOSE_BRACKET, COMMA))
            needs_comma = True
        v.on_array_end(sc.token_offset, sc.token_length)
        if sc.token != CLOSE_BRACKET:
            handle_error(8, (CLOSE_BRACKET,), ())
        else:
            scan_next()
        return True

    def parse_value() -> bool:
        if sc.token == OPEN_BRACKET:
            return parse_array()
        if sc.token == OPEN_BRACE:
            return parse_object()
        if sc.token == STRING:
            return parse_string(True)
        return parse_literal()

    scan_next()
    if sc.token == EOF:
        handle_error(4)
        return
    if not parse_value():
        handle_error(4)
        return
    if sc.token != EOF:
        handle_error(9)


_INDEX = re.compile(r"0|[1-9]\d*")


def js_ordered(d: dict[str, Any]) -> dict[str, Any]:
    """The dict in a JavaScript object's key order: array-index keys ("0",
    "10") first, ascending, then the others as they were added."""
    index = [k for k in d if _INDEX.fullmatch(k) and int(k) < 2**32 - 1]
    if not index:
        return d
    rest = [k for k in d if k not in set(index)]
    return {k: d[k] for k in [*sorted(index, key=int), *rest]}


def parse(
    text: str, errors: list[ParseError] | None = None, *, allow_trailing_comma: bool = False
) -> Any:
    """jsonc-parser's parse: the value, as far as it reads; problems go in ``errors``.
    Objects come back in JavaScript's key order. None for a document with no value."""
    errors = [] if errors is None else errors
    stack: list[Any] = []
    current: Any = []
    prop: list[str | None] = [None]

    def on_value(value: Any) -> None:
        if isinstance(current, list):
            current.append(value)
        elif prop[0] is not None:
            current[prop[0]] = value

    def begin(value: Any) -> None:
        nonlocal current
        on_value(value)
        stack.append((current, prop[0]))
        current = value
        prop[0] = None

    def end() -> None:
        nonlocal current
        done = current
        current, prop[0] = stack.pop()
        if isinstance(done, dict):
            ordered = js_ordered(done)
            if ordered is not done:
                done.clear()
                done.update(ordered)

    def on_property(name: str, _o: int, _n: int) -> None:
        prop[0] = name

    visit(
        text,
        _Visitor(
            on_object_begin=lambda o, n: begin({}),
            on_object_property=on_property,
            on_object_end=lambda o, n: end(),
            on_array_begin=lambda o, n: begin([]),
            on_array_end=lambda o, n: end(),
            on_literal_value=lambda value, o, n: on_value(value),
            on_error=lambda e, o, n: errors.append(ParseError(e, o, n)),
        ),
        allow_trailing_comma=allow_trailing_comma,
    )
    return current[0] if current else None


def _node_type(value: Any) -> str:
    if value is None:
        return "null"
    if isinstance(value, bool):
        return "boolean"
    if isinstance(value, int | float):
        return "number"
    if isinstance(value, str):
        return "string"
    return "array" if isinstance(value, list) else "object"


def parse_tree(
    text: str, errors: list[ParseError] | None = None, *, allow_trailing_comma: bool = False
) -> Node | None:
    errors = [] if errors is None else errors
    root = Node("array", -1, -1, None, [])
    cur: list[Any] = [root]

    def complete(end: int) -> None:
        if cur[0].type == "property":
            cur[0].length = end - cur[0].offset
            cur[0] = cur[0].parent

    def add(node: Node) -> Node:
        cur[0].children.append(node)
        return node

    def obj_begin(o: int, n: int) -> None:
        cur[0] = add(Node("object", o, -1, cur[0], []))

    def obj_prop(name: str, o: int, n: int) -> None:
        prop = add(Node("property", o, -1, cur[0], []))
        prop.children = [Node("string", o, n, prop, value=name)]
        cur[0] = prop

    def obj_end(o: int, n: int) -> None:
        complete(o + n)
        cur[0].length = o + n - cur[0].offset
        cur[0] = cur[0].parent
        complete(o + n)

    def arr_begin(o: int, n: int) -> None:
        cur[0] = add(Node("array", o, -1, cur[0], []))

    def arr_end(o: int, n: int) -> None:
        cur[0].length = o + n - cur[0].offset
        cur[0] = cur[0].parent
        complete(o + n)

    def literal(value: Any, o: int, n: int) -> None:
        add(Node(_node_type(value), o, n, cur[0], value=value))
        complete(o + n)

    def separator(sep: str, o: int, n: int) -> None:
        if cur[0].type == "property":
            if sep == ":":
                cur[0].colon_offset = o
            elif sep == ",":
                complete(o)

    visit(
        text,
        _Visitor(obj_begin, obj_prop, obj_end, arr_begin, arr_end, literal, separator,
                 lambda e, o, n: errors.append(ParseError(e, o, n))),
        allow_trailing_comma=allow_trailing_comma,
    )  # fmt: skip
    result = root.children[0] if root.children else None
    if result:
        result.parent = None
    return result


def find_node(root: Node | None, path: list[str | int]) -> Node | None:
    """findNodeAtLocation."""
    if root is None:
        return None
    node = root
    for seg in path:
        if isinstance(seg, str):
            if node.type != "object" or node.children is None:
                return None
            for p in node.children:
                if p.children is not None and len(p.children) == 2 and p.children[0].value == seg:
                    node = p.children[1]
                    break
            else:
                return None
        else:
            if (
                node.type != "array"
                or seg < 0
                or node.children is None
                or seg >= len(node.children)
            ):
                return None
            node = node.children[seg]
    return node


# ── edits ────────────────────────────────────────────────────────────────────


@dataclass
class TextEdit:
    offset: int
    length: int
    content: str


@dataclass
class Formatting:
    insert_spaces: bool = True
    tab_size: int = 4
    eol: str = "\n"
    insert_final_newline: bool = False
    keep_lines: bool = False


_MISSING: Any = object()


def modify(
    text: str, path: list[str | int], value: Any, formatting: Formatting | None = None
) -> list[TextEdit]:
    """jsonc-parser's modify (setProperty): the edits that put ``value`` at
    ``path``, making objects on the way, then formatting what changed."""
    path = list(path)
    root = parse_tree(text)
    parent: Node | None = None
    last: str | int | None = None
    while path:
        last = path.pop()
        parent = find_node(root, path)
        if parent is None:
            value = {last: value} if isinstance(last, str) else [value]
        else:
            break
    if parent is None:
        return _with_formatting(
            text,
            TextEdit(root.offset if root else 0, root.length if root else 0, stringify(value)),
            formatting,
        )
    if parent.type == "object" and isinstance(last, str) and parent.children is not None:
        existing = find_node(parent, [last])
        if existing is not None:
            return _with_formatting(
                text, TextEdit(existing.offset, existing.length, stringify(value)), formatting
            )
        new_property = f"{stringify(last)}: {stringify(value)}"
        kids = parent.children
        if kids:
            prev = kids[-1]
            edit = TextEdit(prev.offset + prev.length, 0, "," + new_property)
        else:
            edit = TextEdit(parent.offset + 1, 0, new_property)
        return _with_formatting(text, edit, formatting)
    if parent.type == "array" and isinstance(last, int) and parent.children is not None:
        kids = parent.children
        new_value = stringify(value)
        if last == -1:
            if not kids:
                edit = TextEdit(parent.offset + 1, 0, new_value)
            else:
                edit = TextEdit(kids[-1].offset + kids[-1].length, 0, "," + new_value)
        elif len(kids) > last:
            edit = TextEdit(kids[last].offset, kids[last].length, new_value)
        elif not kids or last == 0:
            edit = TextEdit(parent.offset + 1, 0, new_value if not kids else new_value + ",")
        else:
            prev = kids[min(last, len(kids)) - 1]
            edit = TextEdit(prev.offset + prev.length, 0, "," + new_value)
        return _with_formatting(text, edit, formatting)
    kind = "index" if not isinstance(last, int) else "property"
    raise ValueError(f"Can not add {kind} to parent of type {parent.type}")


def _apply(text: str, e: TextEdit) -> str:
    return text[: e.offset] + e.content + text[e.offset + e.length :]


def _is_eol(text: str, offset: int) -> bool:
    return 0 <= offset < len(text) and text[offset] in "\r\n"


def _with_formatting(text: str, edit: TextEdit, options: Formatting | None) -> list[TextEdit]:
    if options is None:
        return [edit]
    new_text = _apply(text, edit)
    begin = edit.offset
    end = edit.offset + len(edit.content)
    if edit.length == 0 or not edit.content:
        while begin > 0 and not _is_eol(new_text, begin - 1):
            begin -= 1
        while end < len(new_text) and not _is_eol(new_text, end):
            end += 1
    edits = format_edits(new_text, (begin, end - begin), Formatting(
        options.insert_spaces, options.tab_size, options.eol, options.insert_final_newline, keep_lines=False))  # fmt: skip
    for e in reversed(edits):
        new_text = _apply(new_text, e)
        begin = min(begin, e.offset)
        end = max(end, e.offset + e.length)
        end += len(e.content) - e.length
    return [TextEdit(begin, len(text) - (len(new_text) - end) - begin, new_text[begin:end])]


def apply_edits(text: str, edits: list[TextEdit]) -> str:
    last = len(text)
    for e in sorted(edits, key=lambda e: (e.offset, e.length), reverse=True):
        if e.offset + e.length <= last:
            text = _apply(text, e)
        else:
            raise ValueError("Overlapping edit")
        last = e.offset
    return text


# ── the formatter ────────────────────────────────────────────────────────────


def format_edits(doc: str, rng: tuple[int, int] | None, options: Formatting) -> list[TextEdit]:
    """jsonc-parser's format: the edits that lay out ``rng`` of ``doc``."""
    if rng is not None:
        range_start, range_end = rng[0], rng[0] + rng[1]
        start = range_start
        while start > 0 and not _is_eol(doc, start - 1):
            start -= 1
        end_offset = range_end
        while end_offset < len(doc) and not _is_eol(doc, end_offset):
            end_offset += 1
        text = doc[start:end_offset]
        initial_level = _indent_level(text, options)
    else:
        text, initial_level, start, range_start, range_end = doc, 0, 0, 0, len(doc)
    eol = _doc_eol(options, doc)
    indent_value = " " * (options.tab_size or 4) if options.insert_spaces else "\t"
    sc = Scanner(text)
    state = {"breaks": 0, "error": False, "level": 0}

    def lines_and_indent() -> str:
        if state["breaks"] > 1:
            return eol * state["breaks"] + indent_value * (initial_level + state["level"])
        return eol + indent_value * (initial_level + state["level"])

    def scan_next() -> int:
        token = sc.scan()
        state["breaks"] = 0
        while token in (TRIVIA, LINE_BREAK):
            if token == LINE_BREAK and options.keep_lines:
                state["breaks"] += 1
            elif token == LINE_BREAK:
                state["breaks"] = 1
            token = sc.scan()
        state["error"] = token == UNKNOWN or sc.error != _NONE
        return token

    out: list[TextEdit] = []

    def add(content: str, s: int, e: int) -> None:
        if (
            not state["error"]
            and (rng is None or (s < range_end and e > range_start))
            and doc[s:e] != content
        ):
            out.append(TextEdit(s, e - s, content))

    first = scan_next()
    if options.keep_lines and state["breaks"] > 0:
        add(eol * state["breaks"], 0, 0)
    if first != EOF:
        add(indent_value * initial_level, start, sc.token_offset + start)
    while first != EOF:
        first_end = sc.token_offset + sc.token_length + start
        second = scan_next()
        replace = ""
        needs_break = False
        while state["breaks"] == 0 and second in (LINE_COMMENT, BLOCK_COMMENT):
            add(" ", first_end, sc.token_offset + start)
            first_end = sc.token_offset + sc.token_length + start
            needs_break = second == LINE_COMMENT
            replace = lines_and_indent() if needs_break else ""
            second = scan_next()
        keep = options.keep_lines
        if second == CLOSE_BRACE:
            if first != OPEN_BRACE:
                state["level"] -= 1
            if (keep and state["breaks"] > 0) or (not keep and first != OPEN_BRACE):
                replace = lines_and_indent()
            elif keep:
                replace = " "
        elif second == CLOSE_BRACKET:
            if first != OPEN_BRACKET:
                state["level"] -= 1
            if (keep and state["breaks"] > 0) or (not keep and first != OPEN_BRACKET):
                replace = lines_and_indent()
            elif keep:
                replace = " "
        else:
            if first in (OPEN_BRACKET, OPEN_BRACE):
                state["level"] += 1
                replace = lines_and_indent() if (keep and state["breaks"] > 0) or not keep else " "
            elif first == COMMA:
                replace = lines_and_indent() if (keep and state["breaks"] > 0) or not keep else " "
            elif first == LINE_COMMENT:
                replace = lines_and_indent()
            elif first == BLOCK_COMMENT:
                if state["breaks"] > 0:
                    replace = lines_and_indent()
                elif not needs_break:
                    replace = " "
            elif first == COLON:
                if keep and state["breaks"] > 0:
                    replace = lines_and_indent()
                elif not needs_break:
                    replace = " "
            elif first == STRING:
                if keep and state["breaks"] > 0:
                    replace = lines_and_indent()
                elif second == COLON and not needs_break:
                    replace = ""
            elif first in (NULL, TRUE, FALSE, NUMBER, CLOSE_BRACE, CLOSE_BRACKET):
                if keep and state["breaks"] > 0:
                    replace = lines_and_indent()
                elif second in (LINE_COMMENT, BLOCK_COMMENT) and not needs_break:
                    replace = " "
                elif second not in (COMMA, EOF):
                    state["error"] = True
            elif first == UNKNOWN:
                state["error"] = True
            if state["breaks"] > 0 and second in (LINE_COMMENT, BLOCK_COMMENT):
                replace = lines_and_indent()
        if second == EOF:
            replace = (
                lines_and_indent()
                if keep and state["breaks"] > 0
                else (eol if options.insert_final_newline else "")
            )
        add(replace, first_end, sc.token_offset + start)
        first = second
    return out


def _indent_level(content: str, options: Formatting) -> int:
    n = 0
    tab = options.tab_size or 4
    for ch in content:
        if ch == " ":
            n += 1
        elif ch == "\t":
            n += tab
        else:
            break
    return n // tab


def _doc_eol(options: Formatting, text: str) -> str:
    for i, ch in enumerate(text):
        if ch == "\r":
            return "\r\n" if i + 1 < len(text) and text[i + 1] == "\n" else "\r"
        if ch == "\n":
            return "\n"
    return options.eol or "\n"
