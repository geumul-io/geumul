# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""What the CLI and the server share, light enough for every command to import
(no aiohttp): where the server listens, how to ask whether one runs, which
build it is, and decodeURIComponent/encodeURIComponent."""

from __future__ import annotations

import contextlib
import http.client
import json
import os
import re
from pathlib import Path
from typing import Any
from urllib.parse import quote

from geumul.js import js_round
from geumul.setup.layout import web_dir

HOST = "127.0.0.1"
DEFAULT_PORT = 5180


class URIError(ValueError):
    """decodeURIComponent's URIError: a broken escape, or bytes that aren't UTF-8."""


def decode_uri_component(s: str) -> str:
    out: list[str] = []
    i = 0
    while i < len(s):
        if s[i] != "%":
            out.append(s[i])
            i += 1
            continue
        raw = bytearray()
        while i < len(s) and s[i] == "%":
            h = s[i + 1 : i + 3]
            if len(h) != 2 or not re.fullmatch(r"[0-9a-fA-F]{2}", h):
                raise URIError("URI malformed")
            raw.append(int(h, 16))
            i += 3
        try:
            out.append(raw.decode("utf-8"))
        except UnicodeDecodeError:
            raise URIError("URI malformed") from None
    return "".join(out)


def encode_uri_component(s: str) -> str:
    return quote(s, safe="-_.!~*'()")


def mycelium_theme_path() -> Path:
    """Mycelium's theme file, which geumul follows so the two apps match."""
    env = os.environ.get("GEUMUL_MYCELIUM_THEME")
    return Path(env) if env else Path.home() / ".mycelium" / "theme.json"


def source_stamp(root: Path | None = None) -> str:
    """Which build this server runs: the newest change to geumul's code or the
    web app's pages, in base 36. The CLI compares it with a running server's."""
    newest = 0.0
    for f in Path(__file__).resolve().parents[1].rglob("*.py"):
        with contextlib.suppress(OSError):
            newest = max(newest, f.stat().st_mtime * 1000)
    for name in ("index.html", "render.html"):
        with contextlib.suppress(OSError):
            newest = max(newest, ((root or web_dir()) / name).stat().st_mtime * 1000)
    return _base36(int(js_round(newest)))


def _base36(n: int) -> str:
    digits = "0123456789abcdefghijklmnopqrstuvwxyz"
    out = ""
    while True:
        n, r = divmod(n, 36)
        out = digits[r] + out
        if not n:
            return out


def find_running_server(
    port: int, timeout_s: float = 0.8, *, any_home: bool = False
) -> dict[str, Any] | None:
    """Whether this machine's geumul server answers on ``port``: its health reply,
    or None. Another machine's geumul there (an SSH forward brings someone's geumul
    to 127.0.0.1) is None too: it's reached with ``--remote``, never by mistake."""
    try:
        c = http.client.HTTPConnection(HOST, port, timeout=timeout_s)
        c.request("GET", "/api/health")
        r = c.getresponse()
        body = json.loads(r.read() or b"{}")
        c.close()
    except (OSError, ValueError):
        return None
    if r.status != 200 or not isinstance(body, dict) or body.get("name") != "geumul":
        return None
    from geumul.home import home_id

    if not any_home and isinstance(body.get("home"), str) and body["home"] != home_id():
        return None
    return {
        "version": body.get("version"),
        "stamp": body.get("stamp"),
        "background": bool(body.get("background")),
    }
