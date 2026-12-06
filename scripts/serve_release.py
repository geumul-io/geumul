#!/usr/bin/env python3
# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""Serves a folder of releases the way GitHub serves geumul's, so install.sh and
`geumul update` can be tried without publishing anything:

    <dir>/v0.1.0/geumul-linux-x64.tar.gz, checksums.txt, …   one folder per tag

    GET /releases/latest                    302 to /releases/tag/<the highest vX.Y.Z folder>
    GET /releases/download/<tag>/<file>     the file

    python3 scripts/serve_release.py <dir> [port]     prints its base URL, then serves
    then: GEUMUL_DOWNLOAD_BASE=<url> bash install.sh

It listens on 127.0.0.1 only. The tests start it in a thread (serve()).
"""

from __future__ import annotations

import re
import sys
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import unquote, urlsplit

STABLE = re.compile(r"^v(\d+)\.(\d+)\.(\d+)$")


def newest(root: Path) -> str | None:
    tags = [d.name for d in root.iterdir() if d.is_dir() and STABLE.match(d.name)]
    tags.sort(key=lambda t: tuple(int(n) for n in STABLE.match(t).groups()))  # type: ignore[union-attr]
    return tags[-1] if tags else None


def serve(root: Path | str, port: int = 0) -> tuple[ThreadingHTTPServer, str]:
    """Starts serving ``root`` in a thread; (the server, its base URL). Stop it with .shutdown()."""
    root = Path(root).resolve()

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *args: object) -> None:
            pass

        def _send(self, code: int, body: bytes = b"", headers: dict[str, str] | None = None) -> None:
            self.send_response(code)
            for k, v in (headers or {}).items():
                self.send_header(k, v)
            self.send_header("content-length", str(len(body)))
            self.end_headers()
            if self.command != "HEAD":
                self.wfile.write(body)

        def do_HEAD(self) -> None:  # noqa: N802
            self.do_GET()

        def do_GET(self) -> None:  # noqa: N802
            parts = [unquote(p) for p in urlsplit(self.path).path.split("/") if p]
            if parts[:2] == ["releases", "latest"] and len(parts) == 2:
                tag = newest(root)
                if not tag:
                    return self._send(404, b"no releases")
                return self._send(302, headers={"location": f"/releases/tag/{tag}"})
            if parts[:2] == ["releases", "tag"] and len(parts) == 3:
                return self._send(200, parts[2].encode())
            if parts[:2] == ["releases", "download"] and len(parts) == 4 and not any(p.startswith(".") or "/" in p for p in parts[2:]):
                f = root / parts[2] / parts[3]
                if f.is_file():
                    return self._send(200, f.read_bytes(), {"content-type": "application/octet-stream"})
            return self._send(404, b"not found")

    server = ThreadingHTTPServer(("127.0.0.1", port), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server, f"http://127.0.0.1:{server.server_address[1]}/releases"


if __name__ == "__main__":
    if len(sys.argv) < 2:
        print("usage: python3 scripts/serve_release.py <dir> [port]", file=sys.stderr)
        sys.exit(2)
    srv, url = serve(sys.argv[1], int(sys.argv[2]) if len(sys.argv) > 2 else 0)
    print(url, flush=True)
    print(f"[serve-release] {Path(sys.argv[1]).resolve()} at {url}; latest is {newest(Path(sys.argv[1]).resolve())}", file=sys.stderr, flush=True)
    try:
        threading.Event().wait()
    except KeyboardInterrupt:
        srv.shutdown()
