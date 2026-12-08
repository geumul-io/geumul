# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""What a message from the app says it's about: the reference, and the line
under the person's text. docs/mycelium-wakes.md says why it's text, and the
cases both readers are held to are schema/context-line.json.

A reference names a model or a scene in a project:

  geumul:furniture-studio/7k2p9qxm@3fa9c1d2   a model, one version of it (its hash)
  geumul:furniture-studio/scene/kitchen       a scene

and, as messages before the project was named say it, ``geumul:7k2p9qxm@v3``
and ``geumul:scene/kitchen``. ``@v3``, in older messages, is the 3rd version by
time. ``geumul:scene/<x>`` is always that older scene
form, never a project called "scene".

The line is the reference, then parts joined by " · ", people's words first
and the numbers last:

  ↳ geumul:furniture-studio/scene/kitchen · change 12 · selected: chair · pins: ① top rail
    · clip Wave at 0.5 s · shot push-in at 2.5 s · view from 1.2,0.9,2 to 0,0.4,0 at 50° · point 0.1,0.7,0 · pinned ① 0.4,0.8,0

(one line). A reader takes the parts it knows and passes over the rest, so a
line from a newer geumul still reads. It never says where the person's geumul
is: agents reach it the way they reach the hub (lead, a8ab9dfb).

Under it goes HELPERS, the same in every message: an agent woken by the
message sees it there and learns the two commands that read the line. Readers
pass it by, and the thread panel hides it from people.

The app now sends the same facts as Mycelium's ``mycelium-context`` block
(mycelium#1765; its contracts/message-context.json), one ``key: value`` a line:

  ```mycelium-context
  ref: geumul:furniture-studio/scene/kitchen@v12
  label: kitchen
  url: http://127.0.0.1:5180/a/furniture-studio/scene/kitchen
  selected: chair
  view: from 1.2,0.9,2 to 0,0.4,0 at 50°
  agents: run geumul ref on this ref, or on this message's id, to open the same view
  ```

``ref``, ``label``, ``url`` and ``agents`` are Mycelium's; each other key is one
of the line's parts, written as the line writes it (``change 12`` is
``change: 12``). A scene's ref names the version on screen (``@v12``, server/mycelium.py);
a block from before versions says ``change: 12`` instead. Readers take the block first
and the line in messages from before it, so all keep working.
"""

from __future__ import annotations

import math
import re
from dataclasses import dataclass
from typing import Any

from geumul.assets.ref import BODY, PIN, SLUG

SCENE = r"[A-Za-z0-9][A-Za-z0-9_-]*"
TOKEN = re.compile(
    rf"geumul:(?:scene/(?P<old_scene>{SCENE})"
    rf"|(?:(?P<project>{SLUG})/)?(?:(?P<asset>{BODY})|scene/(?P<scene>{SCENE})))"
    rf"(?:@(?:v(?P<v>\d+)|(?P<sha>[0-9a-f]{{{PIN},64}})))?"
)
SEP = " · "
LEAD = "↳ "
#: The line under the ↳ line, for agents (schema/context-line.json "helpers").
HELPERS = "(agents: run geumul ref or geumul render on the line above)"
#: Mycelium's context block: its fence's name, and the keys that are Mycelium's.
FENCE = "mycelium-context"
RESERVED = ("ref", "label", "url", "agents")
#: The block's hint for agents (schema/context-line.json "agents").
AGENTS = "run geumul ref on this ref, or on this message's id, to open the same view"
#: The line's parts that read "<key>: <value>"; the others read "<key> <value>".
_COLON = ("selected", "pins")


@dataclass(frozen=True)
class Ref:
    """A parsed reference. ``project`` is None in the older forms."""

    project: str | None
    asset: str | None  # "a_7k2p9qxm"
    scene: str | None
    v: int | None
    #: The start of the version's hash: how a link names a version now.
    sha: str | None = None

    @property
    def base(self) -> str:
        """The reference without its version: every version's messages are about it."""
        return token(self.project, asset=self.asset, scene=self.scene)

    @property
    def older(self) -> str:
        """The same thing as messages before the project was named say it."""
        return token(None, asset=self.asset, scene=self.scene)


def parse_token(text: str) -> Ref | None:
    m = TOKEN.fullmatch(text.strip())
    if not m:
        return None
    scene = m["old_scene"] or m["scene"]
    return Ref(
        m["project"],
        f"a_{m['asset']}" if m["asset"] else None,
        scene,
        int(m["v"]) if m["v"] else None,
        m["sha"],
    )


def token(
    project: str | None,
    *,
    asset: str | None = None,
    scene: str | None = None,
    v: int | None = None,
    sha: str | None = None,
) -> str:
    """``geumul:<project>/<id>`` or ``geumul:<project>/scene/<name>``; without a project, the older forms.
    A version by its hash (``sha``), or by its label (``v``) as older links named it."""
    what = asset[2:] if asset else f"scene/{scene}"
    at = f"@{sha[:PIN]}" if sha else ("" if v is None else f"@v{v}")
    return f"geumul:{project + '/' if project else ''}{what}{at}"


def _num(v: Any) -> str:
    if isinstance(v, bool) or not isinstance(v, (int, float)) or not math.isfinite(v):
        return "?"
    return f"{round(v, 3):g}"


def _vec(v: Any) -> str:
    return ",".join(_num(x) for x in v) if isinstance(v, list) and v else "?"


def _words(text: Any) -> str:
    """A name or a label as it can sit in the line: on one line, with none of the line's separators."""
    return re.sub(r"\s+", " ", re.sub(r"[·,]", " ", str(text))).strip()


def pin_mark(i: int) -> str:
    """①…⑳, then (21) and on."""
    return chr(0x2460 + i) if i < 20 else f"({i + 1})"


def _parts(context: dict[str, Any], change: int | None) -> list[tuple[str, str]]:
    """What was on screen, as (key, value): the line's parts, and the block's own keys."""
    bits: list[tuple[str, str]] = []
    if change is not None:
        bits.append(("change", str(change)))
    sel = context.get("selection")
    if isinstance(sel, list) and sel:
        bits.append(("selected", ", ".join(_words(s) for s in sel)))
    pins = [p for p in context.get("pins") or [] if isinstance(p, dict)]
    if pins:
        bits.append(
            (
                "pins",
                ", ".join(f"{pin_mark(i)} {_words(p.get('label'))}" for i, p in enumerate(pins)),
            )
        )
    clip = context.get("clip")
    if isinstance(clip, dict):
        bits.append(("clip", f"{_words(clip.get('name'))} at {_num(clip.get('time'))} s"))
    shot = context.get("shot")
    if isinstance(shot, dict):
        bits.append(("shot", f"{_words(shot.get('name'))} at {_num(shot.get('time'))} s"))
    cam = context.get("camera")
    if isinstance(cam, dict):
        bits.append(
            (
                "view",
                f"from {_vec(cam.get('position'))} to {_vec(cam.get('target'))} at {_num(cam.get('fov'))}°",
            )
        )
    if isinstance(context.get("point"), list):
        bits.append(("point", _vec(context["point"])))
    placed = [(i, p) for i, p in enumerate(pins) if isinstance(p.get("point"), list)]
    if placed:
        bits.append(("pinned", " ".join(f"{pin_mark(i)} {_vec(p['point'])}" for i, p in placed)))
    return bits


def _part(key: str, value: str) -> str:
    return f"{key}{':' if key in _COLON else ''} {value}"


def context_line(context: dict[str, Any], change: int | None = None) -> str:
    """What was on screen, as the line under the text. ``change`` is how many
    changes the scene's log had then, when the message is about a scene."""
    bits = [str(context["token"]), *(_part(k, v) for k, v in _parts(context, change))]
    return LEAD + SEP.join(bits)


def context_block(
    context: dict[str, Any],
    change: int | None = None,
    label: str | None = None,
    url: str | None = None,
) -> str:
    """What was on screen, as Mycelium's context block. ``label`` is the place's
    name (a scene's, or a model's file name); ``url`` the app's address for it."""
    rows = [f"ref: {context['token']}"]
    if label and _words(label):
        rows.append(f"label: {_words(label)}")
    if url:
        rows.append(f"url: {url}")
    rows += [f"{k}: {v}" for k, v in _parts(context, change)]
    rows.append(f"agents: {AGENTS}")
    return "\n".join([f"```{FENCE}", *rows, "```"])


# ── reading it back (web/src/lib/context-line.ts readContextLine) ─────────────

_VEC = r"([-\d.?e]+(?:,[-\d.?e]+)*|\?)"
_MARK = r"(?:[\u2460-\u2473]|\(\d+\))"


def _read_num(s: str) -> float | None:
    """A number as the line writes it; None for "?" or what isn't one. Whole numbers come back as ints."""
    if s == "?":
        return None
    try:
        n = float(s)
    except ValueError:
        return None
    if not math.isfinite(n):
        return None
    return int(n) if n.is_integer() else n


def _read_vec(s: str) -> list[float | None]:
    return [_read_num(x) for x in s.split(",")]


def _mark_index(m: str) -> int:
    return int(m[1:-1]) - 1 if m.startswith("(") else ord(m) - 0x2460


def read_context_line(line: str) -> dict[str, Any] | None:
    """The line under a message's text (from "↳ "), read as the page reads it:
    the same keys, each there only when the line has it; None when it isn't one.
    Parts this reader doesn't know are kept, as written, in ``other``."""
    return _read(re.sub(r"^\s*↳ ", "", line.strip()).split(SEP))


def _read(parts: list[str]) -> dict[str, Any] | None:
    ref = parse_token(parts[0]) if parts else None
    if not ref:
        return None
    out: dict[str, Any] = {
        "ref": {
            "project": ref.project,
            "asset": ref.asset,
            "scene": ref.scene,
            "v": ref.v,
            "sha": ref.sha,
        },
    }
    other: list[str] = []
    for part in parts[1:]:
        if m := re.fullmatch(r"change (\d+)", part):
            out["change"] = int(m[1])
        elif m := re.fullmatch(r"selected: (.+)", part):
            out["selection"] = m[1].split(", ")
        elif m := re.fullmatch(r"pins: (.+)", part):
            pins: list[dict[str, Any]] = [
                {"label": re.sub(rf"^{_MARK} ", "", p)} for p in m[1].split(", ")
            ]
            out["pins"] = pins
        elif m := re.fullmatch(r"clip (.+) at (\S+) s", part):
            out["clip"] = {"name": m[1], "time": _read_num(m[2])}
        elif m := re.fullmatch(r"shot (.+) at (\S+) s", part):
            out["shot"] = {"name": m[1], "time": _read_num(m[2])}
        elif m := re.fullmatch(rf"view from {_VEC} to {_VEC} at (\S+)°", part):
            out["camera"] = {
                "position": _read_vec(m[1]),
                "target": _read_vec(m[2]),
                "fov": _read_num(m[3]),
            }
        elif m := re.fullmatch(rf"point {_VEC}", part):
            out["point"] = _read_vec(m[1])
        elif (m := re.fullmatch(r"pinned (.+)", part)) and "pins" in out:
            for mark, at in re.findall(rf"({_MARK}) {_VEC}", m[1]):
                i = _mark_index(mark)
                if 0 <= i < len(out["pins"]):
                    out["pins"][i]["point"] = _read_vec(at)
        else:
            other.append(part)
    out["other"] = other
    return out


# ── Mycelium's block (from its app/services/message_context.py, Apache-2.0) ───

_OPEN = re.compile(r"^(`{3,}|~{3,})(.*)$")
_ROW = re.compile(r"^([A-Za-z][\w-]*)\s*:\s*(.*)$")
_SCHEME_ID = re.compile(r"^([A-Za-z][\w-]*):(\S+)$")


def parse_block(body: str) -> dict[str, Any] | None:
    """A context block's rows, read as Mycelium reads them: ``ref``, ``scheme``,
    ``id``, ``label``, ``url`` (http or https, else None), ``agents`` and the
    tool's own ``fields``; None when it has no ``ref`` that's a ``scheme:id``."""
    values: dict[str, str] = {}
    fields: list[dict[str, str]] = []
    for raw in body.split("\n"):
        m = _ROW.match(raw.strip())
        if not m or not m.group(2).strip():
            continue
        key, value = m.group(1), m.group(2).strip()
        if key.lower() in RESERVED:
            values.setdefault(key.lower(), value)
        else:
            fields.append({"key": key, "value": value})
    ref = values.get("ref")
    r = _SCHEME_ID.match(ref) if ref else None
    if not ref or not r:
        return None
    id_ = r.group(2)
    last = [p for p in id_.split("/") if p]
    url = values.get("url")
    return {
        "ref": ref,
        "scheme": r.group(1),
        "id": id_,
        "label": values.get("label") or (last[-1] if last else id_),
        "url": url if url and re.match(r"^https?://\S+$", url, re.IGNORECASE) else None,
        "agents": values.get("agents"),
        "fields": fields,
    }


def split_block(text: str) -> tuple[str, str | None, dict[str, Any] | None]:
    """``text`` with its first top-level context block taken out: (prose, the
    block as written, the block read). One quoted inside another fence is code,
    and one without a ``scheme:id`` ref isn't context: either way the text comes
    back as it was, with None, None."""
    lines = text.split("\n")
    outer: tuple[str, int] | None = None
    for i, line in enumerate(lines):
        m = _OPEN.match(line)
        if not m:
            continue
        mark, info = m.group(1), m.group(2).strip()
        if outer is not None:
            if mark[0] == outer[0] and len(mark) >= outer[1] and not info:
                outer = None
            continue
        if info != FENCE:
            outer = (mark[0], len(mark))
            continue
        end = next(
            (
                j
                for j in range(i + 1, len(lines))
                if (c := _OPEN.match(lines[j]))
                and c.group(1)[0] == mark[0]
                and len(c.group(1)) >= len(mark)
                and not c.group(2).strip()
            ),
            None,
        )
        if end is None:
            break
        read = parse_block("\n".join(lines[i + 1 : end]))
        if read is None:
            break
        prose = re.sub(r"\n{3,}", "\n\n", "\n".join(lines[:i] + lines[end + 1 :])).strip()
        return prose, "\n".join(lines[i : end + 1]), read
    return text, None, None


def read_block(block: dict[str, Any]) -> dict[str, Any] | None:
    """A block read by ``parse_block``, as the line would read: None when its ref isn't geumul's."""
    if block["scheme"] != "geumul":
        return None
    parts = [block["ref"]]
    for f in block["fields"]:
        key = f["key"].lower()
        parts.append(_part(key, f["value"]) if key in _KEYS else f"{f['key']}: {f['value']}")
    return _read(parts)


#: The block's own keys geumul writes, each one of the line's parts.
_KEYS = ("change", "selected", "pins", "clip", "shot", "view", "point", "pinned")


def context_in(text: str) -> dict[str, Any] | None:
    """What a message's text is about: its context block, read; or its context
    line (from before the block); or a bare link; None when it has none."""
    _, _, block = split_block(text.replace("\r\n", "\n"))
    if block is not None and (read := read_block(block)) is not None:
        return read
    for line in text.splitlines():
        if line.lstrip().startswith(LEAD + "geumul:") or line.strip().startswith("geumul:"):
            return read_context_line(line)
    return None
