# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""HTTP helpers for the server's routes, as src/server/http.ts has them: JSON
and plain replies, files with byte ranges, bodies with a size limit, and the
request target read as Node's URL parser reads it."""

from __future__ import annotations

import os
import re
from pathlib import Path
from typing import Any
from urllib.parse import quote

from aiohttp import web

from geumul.js import stringify

TYPES = {
    ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8",
    ".json": "application/json; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg", ".webp": "image/webp", ".bin": "application/octet-stream", ".mp4": "video/mp4",
    ".webm": "video/webm", ".mov": "video/quicktime", ".m4v": "video/mp4", ".gif": "image/gif", ".avif": "image/avif",
    ".ico": "image/x-icon", ".woff2": "font/woff2", ".woff": "font/woff", ".glb": "model/gltf-binary",
    ".gltf": "model/gltf+json", ".hdr": "image/vnd.radiance", ".txt": "text/plain; charset=utf-8",
}  # fmt: skip

#: The most a request body may be by default: edits are small.
MAX_BODY = 64 * 1024
CHUNK = 256 * 1024


class BadRequest(Exception):
    pass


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


_SINGLE = {".", "%2e"}
_DOUBLE = {"..", ".%2e", "%2e.", "%2e%2e"}


def url_parts(target: str) -> tuple[str, str]:
    """(pathname, search) of ``new URL(target, "http://127.0.0.1")``: dot segments
    (and their %2e spellings) resolved, backslashes read as slashes, characters
    a URL can't hold percent-encoded, as the WHATWG parser does."""
    target = target.strip("\x00 \t\n\r\x0c").replace("\t", "").replace("\n", "").replace("\r", "")
    m = re.match(r"^[a-zA-Z][a-zA-Z0-9+.-]*://[^/\\?#]*", target)
    if m:  # absolute-form: the authority goes
        target = target[m.end() :]
    target = target.split("#", 1)[0]
    path, _, query = target.partition("?")
    segments: list[str] = []
    parts = path.replace("\\", "/").split("/")
    if parts and parts[0] == "":
        parts = parts[1:]
    for i, seg in enumerate(parts):
        last = i == len(parts) - 1
        low = seg.lower()
        if low in _DOUBLE:
            if segments:
                segments.pop()
            if last:
                segments.append("")
        elif low in _SINGLE:
            if last:
                segments.append("")
        else:
            segments.append(quote(seg, safe="!$&'()*+,;=:@%-._~[]|^`{}"))
    return "/" + "/".join(segments), ("?" + quote(query, safe="!$&'()*+,;=:@%-._~/?[]|^`{}") if query else "")


def is_json(req: web.BaseRequest) -> bool:
    """A JSON body, by its Content-Type: a form or text/plain never is."""
    return re.match(r"^application/json\s*(;|$)", req.headers.get("content-type", ""), re.I) is not None


async def read_body(req: web.BaseRequest, limit: int = MAX_BODY) -> str:
    data = bytearray()
    async for chunk in req.content.iter_chunked(64 * 1024):
        data += chunk
        if len(data) > limit:
            raise BadRequest("the request is too large")
    return data.decode("utf-8", "replace")


class Reply:
    """A reply sent as Node's ``res.writeHead(...).end(body)`` sends it: chunked,
    with no Content-Length (and no Content-Type unless one is given)."""

    def __init__(self, status: int, headers: dict[str, str] | None = None, body: bytes = b"") -> None:
        self.status = status
        self.headers = headers or {}
        self.body = body

    async def send(self, req: web.BaseRequest) -> web.StreamResponse:
        out = web.StreamResponse(status=self.status, headers=self.headers)
        if self.status not in (204, 304) and req.method != "HEAD":
            out.enable_chunked_encoding()
        await out.prepare(req)
        if self.body and req.method != "HEAD":
            await out.write(self.body)
        await out.write_eof()
        return out


def json_reply(status: int, body: Any) -> Reply:
    return Reply(status, {"Content-Type": TYPES[".json"], "Cache-Control": "no-store"}, stringify(body).encode("utf-8"))


def send(status: int, text: str | None = None) -> Reply:
    if text is None:
        return Reply(status)
    return Reply(status, {"Content-Type": TYPES[".txt"]}, text.encode("utf-8"))


def parse_range(header: str | None, size: int) -> tuple[int, int] | str | None:
    """``bytes=0-99``, ``bytes=100-`` or ``bytes=-100``: (start, end) inclusive,
    "unsatisfiable", or None for no usable range."""
    if not header:
        return None
    m = re.fullmatch(r"bytes=(\d*)-(\d*)", header.strip())
    if not m or (m.group(1) == "" and m.group(2) == ""):
        return None
    if m.group(1) == "":
        n = int(m.group(2))
        if n == 0 or size == 0:
            return "unsatisfiable"
        return max(0, size - n), size - 1
    start = int(m.group(1))
    end = size - 1 if m.group(2) == "" else min(int(m.group(2)), size - 1)
    if start >= size or start > end:
        return "unsatisfiable"
    return start, end


async def send_file(req: web.BaseRequest, file: Path, headers: dict[str, str]) -> web.StreamResponse:
    """A file the caller has checked may be served, with Range honoured (206,
    416, or the whole file for several ranges or an If-Range). Streamed."""
    try:
        st = file.stat()
        if not file.is_file():
            raise OSError("not a file")
        size = st.st_size
    except OSError:
        return await send(404, "not found\n").send(req)
    base = {
        "Content-Type": TYPES.get(os.path.splitext(file)[1].lower(), "application/octet-stream"),
        "Accept-Ranges": "bytes",
        **headers,
    }
    rng = parse_range(req.headers.get("range"), size) if "if-range" not in req.headers else None
    if rng == "unsatisfiable":
        return await Reply(416, {**base, "Content-Range": f"bytes */{size}"}).send(req)
    start, end = rng if isinstance(rng, tuple) else (0, size - 1)
    length = 0 if size == 0 else end - start + 1
    out = web.StreamResponse(
        status=206 if isinstance(rng, tuple) else 200,
        headers={
            **base,
            "Content-Length": str(length),
            **({"Content-Range": f"bytes {start}-{end}/{size}"} if isinstance(rng, tuple) else {}),
        },
    )
    await out.prepare(req)
    if req.method != "HEAD" and length:
        with open(file, "rb") as f:
            f.seek(start)
            left = length
            while left > 0:
                chunk = f.read(min(CHUNK, left))
                if not chunk:
                    break
                await out.write(chunk)
                left -= len(chunk)
    await out.write_eof()
    return out
