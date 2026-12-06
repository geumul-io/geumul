# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""``geumul --remote <name> <command>``: a command run on someone else's geumul,
through the door their ``geumul share`` opened. The commands are the ones that
make and look at things (``set``, ``new``, ``add``, ``render``, ``changes``,
``assets``, ``versions``); they say the same as when run here, with paths on
the other machine said as ``<remote>:<project>/<path>``. Pictures from
``render`` are downloaded into the folder the command runs in.
"""

from __future__ import annotations

import http.client
import json
import os
from pathlib import Path
from typing import Any
from urllib.parse import quote, urlencode, urlsplit

from geumul.assets.ref import parse_ref
from geumul.exceptions import GeumulError, UsageError
from geumul.server.base import encode_uri_component
from geumul.share import Remote, read_remotes

#: The commands a remote runs. Everything else (install, config, update, the
#: project list…) is the person's own business, and stays on their machine.
REMOTE_COMMANDS = ("set", "new", "add", "render", "changes", "assets", "versions")
ENV = "GEUMUL_REMOTE"

#: Set by `--remote` (or GEUMUL_REMOTE) before a command runs.
ACTIVE: Remote | None = None
#: `--project` with --remote: the shared project's slug.
PROJECT: str | None = None


def choose(name: str | None) -> Remote | None:
    """The remote ``--remote`` or GEUMUL_REMOTE names, or None for here."""
    name = name or os.environ.get(ENV) or None
    if not name:
        return None
    remotes = read_remotes()
    if name not in remotes:
        have = ", ".join(sorted(remotes)) or "none yet"
        raise UsageError(
            f'no remote "{name}" (you have {have}); `geumul remote add {name} <url> --key <key>` first'
        )
    return remotes[name]


class Client:
    def __init__(self, remote: Remote) -> None:
        self.remote = remote
        u = urlsplit(remote.url)
        if u.scheme != "http" or not u.hostname:
            raise UsageError(f"{remote.name}'s url {remote.url} isn't http://<address>:<port>")
        self.host, self.port = u.hostname, u.port or 80
        self._hello: dict[str, Any] | None = None

    def request(
        self,
        method: str,
        path: str,
        body: Any = None,
        *,
        raw: bytes | Any = None,
        length: int | None = None,
        timeout: float = 60,
    ) -> tuple[int, bytes, str]:
        """(status, body, content type). ``body`` goes as JSON; ``raw`` (bytes or a file) as bytes."""
        headers = {"Authorization": f"Bearer {self.remote.key}", "Accept": "application/json"}
        data: Any = None
        if body is not None:
            data = json.dumps(body).encode("utf-8")
            headers["Content-Type"] = "application/json"
        elif raw is not None:
            data = raw
            headers["Content-Type"] = "application/octet-stream"
            if length is not None:
                headers["Content-Length"] = str(length)
        c = http.client.HTTPConnection(self.host, self.port, timeout=timeout)
        try:
            c.request(method, path, data, headers)
            r = c.getresponse()
            got = r.read()
        except OSError as e:
            raise GeumulError(
                f"can't reach {self.remote.name} at {self.remote.url}: {e.strerror or e}; "
                "is their `geumul share` on?"
            ) from None
        finally:
            c.close()
        return r.status, got, r.getheader("content-type") or ""

    def json(
        self, method: str, path: str, body: Any = None, **kw: Any
    ) -> tuple[int, dict[str, Any]]:
        status, got, _ = self.request(method, path, body, **kw)
        try:
            parsed = json.loads(got)
        except ValueError:
            parsed = {}
        parsed = parsed if isinstance(parsed, dict) else {}
        if status == 401:
            raise UsageError(
                f"{self.remote.name} doesn't know this key (revoked, or mistyped); ask them for a new one"
            )
        if status in (403, 429):
            raise UsageError(f"{self.remote.name}: {parsed.get('error') or status}")
        return status, parsed

    def hello(self) -> dict[str, Any]:
        if self._hello is None:
            status, body = self.json("GET", "/api/share/hello")
            if status != 200 or body.get("name") != "geumul":
                raise GeumulError(f"{self.remote.url} isn't a shared geumul (it answered {status})")
            self._hello = body
        return self._hello

    def project(self) -> str:
        """The shared project to work in: --project, the remote's default, or the only one shared."""
        want = PROJECT or self.remote.project
        shared = [p["slug"] for p in self.hello().get("projects") or []]
        if want:
            if want not in shared:
                raise UsageError(
                    f'{self.remote.name} doesn\'t share "{want}"; they share {", ".join(shared) or "nothing right now"}'
                )
            return want
        if len(shared) == 1:
            return shared[0]
        if not shared:
            raise UsageError(f"{self.remote.name} shares no projects right now")
        raise UsageError(
            f"{self.remote.name} shares {', '.join(shared)}; say which with --project <name>"
        )

    def base(self) -> str:
        return f"/api/projects/{encode_uri_component(self.project())}"

    def where(self, rel: str) -> str:
        """A path on the other machine, as the commands print it."""
        return f"{self.remote.name}:{self.project()}/{rel}"

    def scene(self, name: str) -> str:
        return f"{self.base()}/scenes/{encode_uri_component(name.removesuffix('.scene.json'))}"

    def fail(self, status: int, body: dict[str, Any]) -> GeumulError:
        lines = body.get("errors") or [body.get("error") or f"{self.remote.name} answered {status}"]
        if status >= 500:
            return GeumulError("\n".join(lines))
        from geumul.commands.scenes import ScenesProblems

        return ScenesProblems(lines)

    # ---- the commands' work

    def set(self, name: str, edits: list[dict[str, Any]]) -> dict[str, Any]:
        status, body = self.json("POST", f"{self.scene(name)}/set", {"edits": edits})
        if status != 200:
            raise self.fail(status, body)
        return body

    def changes(self, name: str) -> dict[str, Any]:
        status, body = self.json("GET", f"{self.scene(name)}/changes")
        if status != 200:
            raise self.fail(status, body)
        return body

    def file(self, name: str) -> str:
        status, got, _ = self.request("GET", f"{self.scene(name)}/file")
        if status != 200:
            try:
                raise self.fail(status, json.loads(got))
            except ValueError:
                raise GeumulError(f"{self.remote.name} answered {status}") from None
        return got.decode("utf-8")

    def new(self, name: str, model: str | None) -> dict[str, Any]:
        status, body = self.json(
            "POST", f"{self.base()}/scenes", {"name": name, **({"from": model} if model else {})}
        )
        if status != 200:
            raise self.fail(status, body)
        return body

    def upload(self, file: str, rel: str, note: str | None, tags: list[str]) -> dict[str, Any]:
        q = urlencode(
            [("path", rel), *([("note", note)] if note else []), *(("tag", t) for t in tags)]
        )
        size = os.path.getsize(file)
        with open(file, "rb") as f:
            status, body = self.json(
                "POST", f"{self.base()}/upload?{q}", raw=f, length=size, timeout=30 * 60
            )
        if status != 200:
            raise self.fail(status, body)
        return body

    def render(self, target: str, options: dict[str, Any]) -> dict[str, Any]:
        status, body = self.json(
            "POST", f"{self.base()}/render", {"target": target, "options": options}, timeout=15 * 60
        )
        if status != 200:
            raise self.fail(status, body)
        return body

    def download(self, rel: str, to: Path) -> Path:
        path = f"{self.base()}/files/{quote(rel)}"
        status, got, _ = self.request("GET", path, timeout=5 * 60)
        if status != 200:
            raise GeumulError(f"couldn't download {rel} from {self.remote.name} ({status})")
        to.parent.mkdir(parents=True, exist_ok=True)
        to.write_bytes(got)
        return to

    def assets(
        self, query: str | None, tags: list[str], fmt: str | None, animated: bool | None
    ) -> list[dict[str, Any]]:
        q = urlencode(
            [
                *([("q", query)] if query else []),
                *(("tag", t) for t in tags),
                *([("format", fmt)] if fmt else []),
                *([("animated", "1" if animated else "0")] if animated is not None else []),
            ]
        )
        status, body = self.json("GET", f"{self.base()}/assets{'?' + q if q else ''}")
        if status != 200:
            raise self.fail(status, body)
        return body.get("assets") or []

    def versions(self, asset: str) -> dict[str, Any]:
        rows = self.assets(None, [], None, None)
        named = parse_ref(asset)  # a token in either form
        a = next(
            (r for r in rows if asset in (r["id"], r["path"]) or (named and named[0] == r["id"])),
            None,
        )
        if not a:
            raise UsageError(
                f"no asset {asset} in {self.project()}; `geumul --remote {self.remote.name} assets` lists them"
            )
        status, body = self.json("GET", f"{self.base()}/assets/{a['id']}/versions")
        if status != 200:
            raise self.fail(status, body)
        return body


def client() -> Client:
    assert ACTIVE is not None
    return Client(ACTIVE)


def upload_path(file: str, project: Path) -> str:
    """Where a file the agent adds lands on the other machine: its path in the
    agent's project, or its name at the top when it isn't in one."""
    rel = os.path.relpath(file, project)
    if rel.startswith("..") or os.path.isabs(rel):
        rel = os.path.basename(file)
    return rel.replace(os.sep, "/")
