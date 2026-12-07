# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""``geumul --remote <name> <command>``: a command run on someone else's geumul,
over a link that brings it to this machine. Their geumul listens only on their
own machine; an SSH forward (``ssh -R 5180:127.0.0.1:5180 <this machine>``,
run on theirs) puts it on this one's 127.0.0.1, and ``geumul remote add julia
http://127.0.0.1:5180`` names it. There is no key: whoever they link can work
on their projects, the trust they give them for Mycelium.

The commands are the ones that make and look at things (``set``, ``new``,
``add``, ``render``, ``changes``, ``assets``, ``versions``); they say the same as
when run here, with paths on the other machine said as
``<remote>:<project>/<path>``, and their changes are signed with this agent's
name (GEUMUL_AGENT, or its Mycelium handle). Pictures from ``render`` are
downloaded into the folder the command runs in. The remotes are kept in
``~/.geumul/remotes.json``.
"""

from __future__ import annotations

import http.client
import json
import os
import re
from dataclasses import dataclass
from pathlib import Path
from typing import Any
from urllib.parse import quote, urlencode, urlsplit

from geumul.assets.ref import parse_ref
from geumul.exceptions import GeumulError, UsageError
from geumul.home import AGENT_HEADER, agent_name, geumul_home, home_id
from geumul.server.base import encode_uri_component

#: The commands a remote runs. Everything else (install, config, update, the
#: project list…) is the person's own business, and stays on their machine.
REMOTE_COMMANDS = (
    "set", "new", "add", "render", "changes", "assets", "versions", "ref", "feed", "runs",
    "lighting", "shot",
)  # fmt: skip
ENV = "GEUMUL_REMOTE"

#: A remote's name: what the agent calls whose geumul it is.
NAME = re.compile(r"[a-z0-9-]{1,32}")


@dataclass
class Remote:
    name: str
    url: str
    project: str | None = None


def remotes_path() -> Path:
    return geumul_home() / "remotes.json"


def check_name(name: str) -> str:
    if not NAME.fullmatch(name):
        raise UsageError(
            f"\"{name}\" isn't a remote's name; use 1 to 32 lowercase letters, digits and -"
        )
    return name


def read_remotes() -> dict[str, Remote]:
    try:
        data = json.loads(remotes_path().read_text(encoding="utf-8"))
    except FileNotFoundError:
        return {}
    except (OSError, ValueError):
        raise UsageError(f"{remotes_path()} isn't valid JSON; fix or delete it") from None
    raw = data.get("remotes") if isinstance(data, dict) else None
    out: dict[str, Remote] = {}
    for name, r in (raw if isinstance(raw, dict) else {}).items():
        if isinstance(r, dict) and isinstance(r.get("url"), str):
            p = r.get("project")
            out[name] = Remote(name, r["url"], p if isinstance(p, str) else None)
    return out


def save_remotes(remotes: dict[str, Remote]) -> None:
    file = remotes_path()
    file.parent.mkdir(parents=True, exist_ok=True)
    tmp = file.with_name(f"{file.name}.{os.getpid()}.tmp")
    data = {
        "version": 2,
        "remotes": {
            r.name: {"url": r.url, **({"project": r.project} if r.project else {})}
            for r in remotes.values()
        },
    }
    tmp.write_text(json.dumps(data, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    tmp.replace(file)


#: Set by `--remote` (or GEUMUL_REMOTE) before a command runs.
ACTIVE: Remote | None = None
#: `--project` with --remote: their project's slug.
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
            f'no remote "{name}" (you have {have}); `geumul remote add {name} http://127.0.0.1:<port>` first'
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
        headers = {"Accept": "application/json"}
        if name := agent_name():
            headers[AGENT_HEADER] = name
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
                "is their geumul open, and the link (their ssh -R) up?"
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
        if status in (403, 421):
            raise UsageError(f"{self.remote.name}: {parsed.get('error') or status}")
        return status, parsed

    def hello(self) -> dict[str, Any]:
        if self._hello is None:
            status, body = self.json("GET", "/api/hello")
            if status != 200 or body.get("name") != "geumul":
                raise GeumulError(
                    f"{self.remote.url} isn't a Geumul that takes remote commands (it answered {status}); "
                    "is theirs as new as this one?"
                )
            if body.get("home") == home_id():
                raise UsageError(
                    f"{self.remote.url} is this machine's own Geumul, not {self.remote.name}'s; "
                    "their link puts theirs at another port (ssh -R <port>:127.0.0.1:5180)"
                )
            self._hello = body
        return self._hello

    def project(self) -> str:
        """The project to work in: --project, the remote's default, or their only one."""
        want = PROJECT or self.remote.project
        theirs = [p["slug"] for p in self.hello().get("projects") or []]
        if want:
            if want not in theirs:
                raise UsageError(
                    f'{self.remote.name} has no project "{want}"; they have {", ".join(theirs) or "none yet"}'
                )
            return want
        if len(theirs) == 1:
            return theirs[0]
        if not theirs:
            raise UsageError(f"{self.remote.name} has no projects yet")
        raise UsageError(
            f"{self.remote.name} has {', '.join(theirs)}; say which with --project <name>, "
            f"or once with `geumul remote add {self.remote.name} {self.remote.url} --project <name>`"
        )

    def base(self) -> str:
        return f"/api/projects/{encode_uri_component(self.project())}"

    def where(self, rel: str) -> str:
        """A path on the other machine, as the commands print it."""
        return f"{self.remote.name}:{self.project()}/{rel}"

    def scene(self, name: str) -> str:
        from geumul.scene.files import scene_name_of

        return f"{self.base()}/scenes/{encode_uri_component(scene_name_of(name))}"

    def fail(self, status: int, body: dict[str, Any]) -> GeumulError:
        lines = body.get("errors") or [body.get("error") or f"{self.remote.name} answered {status}"]
        if status >= 500:
            return GeumulError("\n".join(lines))
        from geumul.commands.scenes import ScenesProblems

        return ScenesProblems(lines)

    # ---- the commands' work

    def set(
        self, name: str, edits: list[dict[str, Any]], said: dict[str, str] | None = None
    ) -> dict[str, Any]:
        status, body = self.json(
            "POST", f"{self.scene(name)}/set", {"edits": edits, **(said or {})}
        )
        if status != 200:
            raise self.fail(status, body)
        return body

    def changes(self, name: str) -> dict[str, Any]:
        status, body = self.json("GET", f"{self.scene(name)}/changes")
        if status != 200:
            raise self.fail(status, body)
        return body

    def camera(self, name: str) -> dict[str, Any]:
        """The studio's camera on the scene, in metres, while the studio shows it there."""
        status, body = self.json("GET", f"{self.scene(name)}/camera")
        if status != 200:
            raise self.fail(status, body)
        return body["camera"]

    def read(self, name: str) -> dict[str, Any]:
        """The scene as the studio gets it: ``file`` (from the project), ``raw`` (as read, a USD
        scene's too; absent while it can't be read) and its problems."""
        status, body = self.json("GET", self.scene(name))
        if status != 200:
            raise self.fail(status, body)
        return body

    def text(self, name: str) -> tuple[str, str]:
        """A scene as JSON text, whichever its format, and its file from the project. A JSON
        scene's is its file as written; a USD scene's, the scene as read."""
        from geumul.scene.files import SCENE_SUFFIX

        got = self.read(name)
        rel = got.get("file") or f"scenes/{name}{SCENE_SUFFIX}"
        if not rel.endswith(SCENE_SUFFIX):
            return (json.dumps(got["raw"], indent=2) + "\n" if "raw" in got else ""), rel
        return self.file(name), rel

    def file(self, name: str) -> str:
        status, got, _ = self.request("GET", f"{self.scene(name)}/file")
        if status != 200:
            try:
                raise self.fail(status, json.loads(got))
            except ValueError:
                raise GeumulError(f"{self.remote.name} answered {status}") from None
        return got.decode("utf-8")

    def new(
        self, name: str, model: str | None, thread: dict[str, str] | None = None
    ) -> dict[str, Any]:
        status, body = self.json(
            "POST",
            f"{self.base()}/scenes",
            {
                "name": name,
                **({"from": model} if model else {}),
                **({"thread": thread} if thread else {}),
            },
        )
        if status != 200:
            raise self.fail(status, body)
        return body

    def upload(
        self,
        file: str,
        rel: str,
        note: str | None,
        tags: list[str],
        meta: dict[str, str | None] | None = None,
        thread: dict[str, str] | None = None,
    ) -> dict[str, Any]:
        q = urlencode(
            [
                ("path", rel),
                *([("note", note)] if note else []),
                *(("tag", t) for t in tags),
                *(("meta", f"{k}={v or ''}") for k, v in (meta or {}).items()),
                *(thread or {}).items(),
            ]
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

    def asset_row(self, asset: str) -> dict[str, Any]:
        """An asset's row in the list, by its id, token or path from the project's root."""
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
        return a

    def versions(self, asset: str) -> dict[str, Any]:
        a = self.asset_row(asset)
        status, body = self.json("GET", f"{self.base()}/assets/{a['id']}/versions")
        if status != 200:
            raise self.fail(status, body)
        return body

    def lighting(self, asset_id: str, setup: dict[str, Any] | None) -> dict[str, Any]:
        """Saves a model's own lighting, or None to go back to the default."""
        status, body = self.json(
            "POST", f"{self.base()}/assets/lighting", {"asset": asset_id, "lighting": setup}
        )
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
