# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""``geumul share``'s keys and addresses, shared by the CLI and the server.

A person shares a project with ``geumul share --key lead``: a named key, 32
random bytes, shown once and kept only as its SHA-256 in ``~/.geumul/share.json``
(mode 0600; a copy anyone else can read is refused). The server opens a second
listener, on a private address only (WireGuard, a LAN, Tailscale), that takes
requests carrying ``Authorization: Bearer <key>``; the key's name is who the
change log says made each change. The file is read again on each request, so
``--revoke`` takes effect at once.

An agent keeps the remotes it may use in ``~/.geumul/remotes.json``, also 0600.
"""

from __future__ import annotations

import hashlib
import hmac
import ipaddress
import json
import os
import re
import secrets
import shutil
import stat
import subprocess
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from geumul.exceptions import UsageError
from geumul.home import geumul_home, iso_now

#: A key's name: it becomes ``agent:<name>`` in the change log, so the person picks it.
KEY_NAME = re.compile(r"[a-z0-9-]{1,32}")
KEY_PREFIX = "gsk_"
#: The networks a shared door may open on: private ranges only, never the internet.
PRIVATE_NETS = [
    ipaddress.ip_network(n)
    for n in ("10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16", "100.64.0.0/10", "fd00::/8")
]
#: Interfaces that are a private network's own (WireGuard, Tailscale, macOS's utun), tried first.
TUNNELS = re.compile(r"^(wg|utun|tailscale|tun)")
#: A door also opens on loopback when this is set: for tests on a machine with no private network.
LOOPBACK_ENV = "GEUMUL_SHARE_LOOPBACK"
#: Failed keys from one address: this many in WINDOW_S, then it's refused for the rest of the window.
MAX_FAILS = 10
WINDOW_S = 60.0


class ShareFileError(UsageError):
    """share.json or remotes.json can't be used: unreadable, or readable by others."""


def share_path() -> Path:
    return geumul_home() / "share.json"


def remotes_path() -> Path:
    return geumul_home() / "remotes.json"


def write_private(file: Path, data: dict[str, Any]) -> None:
    """Writes JSON readable by its owner only (0600), atomically."""
    file.parent.mkdir(parents=True, exist_ok=True)
    tmp = file.with_name(f"{file.name}.{os.getpid()}.tmp")
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as f:
        f.write(json.dumps(data, indent=2, ensure_ascii=False) + "\n")
    os.chmod(tmp, 0o600)  # an umask can't widen it, but an existing tmp's mode could be wider
    tmp.replace(file)


def read_private(file: Path) -> dict[str, Any]:
    """JSON readable by its owner only; {} when there's none. Refuses a file
    others can read, since it holds keys."""
    try:
        st = file.stat()
    except FileNotFoundError:
        return {}
    except OSError as e:
        raise ShareFileError(f"can't read {file}: {e}") from None
    if os.name != "nt" and st.st_mode & 0o077:
        raise ShareFileError(
            f"{file} can be read by others (mode {stat.S_IMODE(st.st_mode):o}); "
            f"`chmod 600 {file}` and run this again"
        )
    try:
        data = json.loads(file.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        raise ShareFileError(f"{file} isn't valid JSON; fix or delete it") from None
    return data if isinstance(data, dict) else {}


def _hash(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def check_name(name: str) -> str:
    if not KEY_NAME.fullmatch(name):
        raise UsageError(f'"{name}" isn\'t a key name; use 1 to 32 lowercase letters, digits and -')
    return name


def read_keys() -> list[dict[str, Any]]:
    keys = read_private(share_path()).get("keys")
    return [
        k
        for k in (keys if isinstance(keys, list) else [])
        if isinstance(k, dict)
        and isinstance(k.get("name"), str)
        and KEY_NAME.fullmatch(k["name"])
        and isinstance(k.get("hash"), str)
    ]


def _write_keys(keys: list[dict[str, Any]]) -> None:
    data = read_private(share_path())
    write_private(share_path(), {**data, "version": 1, "keys": keys})


def mint_key(name: str) -> str:
    """A new key named ``name``: the key itself, which is shown once and never stored."""
    check_name(name)
    keys = read_keys()
    if any(k["name"] == name for k in keys):
        raise UsageError(
            f"there's already a key named {name}; `geumul share --revoke {name}` first, or pick another name"
        )
    token = KEY_PREFIX + secrets.token_urlsafe(32)
    _write_keys([*keys, {"name": name, "hash": _hash(token), "created": iso_now()}])
    return token


def revoke_key(name: str) -> bool:
    keys = read_keys()
    rest = [k for k in keys if k["name"] != name]
    if len(rest) == len(keys):
        return False
    _write_keys(rest)
    return True


def key_name(token: str) -> str | None:
    """Whose key this is, or None. Every stored key is compared, in constant time."""
    if not token.startswith(KEY_PREFIX):
        return None
    h = _hash(token)
    found = None
    for k in read_keys():
        if hmac.compare_digest(h, k["hash"]):
            found = k["name"]
    return found


class Fails:
    """Failed keys per address, so a key can't be guessed by trying (it can't
    anyway, at 256 bits, but nobody should be able to hammer the door)."""

    def __init__(self) -> None:
        self.seen: dict[str, list[float]] = {}

    def blocked(self, peer: str) -> bool:
        now = time.monotonic()
        recent = [t for t in self.seen.get(peer, []) if now - t < WINDOW_S]
        self.seen[peer] = recent
        return len(recent) >= MAX_FAILS

    def fail(self, peer: str) -> None:
        self.seen.setdefault(peer, []).append(time.monotonic())


# ---- addresses


def is_private(address: str) -> bool:
    try:
        ip = ipaddress.ip_address(address)
    except ValueError:
        return False
    if ip.is_loopback:
        return bool(os.environ.get(LOOPBACK_ENV))
    return any(ip in net for net in PRIVATE_NETS if net.version == ip.version)


def interfaces() -> list[tuple[str, str]]:
    """(interface, address) for each address this machine has, from ``ip`` on
    Linux or ``ifconfig`` on macOS; [] when neither is there."""
    found: list[tuple[str, str]] = []
    if ip := shutil.which("ip"):
        text = _run([ip, "-o", "addr", "show"])
        for line in text.splitlines():
            m = re.match(r"^\d+:\s+(\S+)\s+inet6?\s+([0-9a-fA-F.:]+)/", line)
            if m:
                found.append((m.group(1), m.group(2)))
        return found
    if ifc := shutil.which("ifconfig") or (
        "/sbin/ifconfig" if os.path.exists("/sbin/ifconfig") else None
    ):
        iface = ""
        for line in _run([ifc]).splitlines():
            if m := re.match(r"^(\S+?):? ", line):
                iface = m.group(1)
            elif m := re.match(r"^\s+inet6?\s+([0-9a-fA-F.:]+)", line):
                found.append((iface, m.group(1).split("%")[0]))
    return found


def _run(cmd: list[str]) -> str:
    try:
        return subprocess.run(  # noqa: S603 - ip or ifconfig, found on PATH
            cmd, capture_output=True, text=True, timeout=5, check=False
        ).stdout
    except (OSError, subprocess.SubprocessError):
        return ""


def pick_address(given: str | None = None) -> str:
    """Where the door opens: ``--on``'s address if it's private, else this
    machine's private address, a tunnel's (WireGuard, Tailscale) first."""
    if given:
        if not is_private(given):
            raise UsageError(
                f"{given} isn't a private address; geumul share opens only on a private network "
                "(10.x, 172.16–31.x, 192.168.x, 100.64–127.x or fd00::/8), never the internet"
            )
        mine = [a for _i, a in interfaces()]
        if mine and given not in mine and not ipaddress.ip_address(given).is_loopback:
            raise UsageError(f"this machine has no address {given}; it has {', '.join(mine)}")
        return given
    private = [(i, a) for i, a in interfaces() if is_private(a) and ":" not in a]
    private.sort(key=lambda ia: 0 if TUNNELS.match(ia[0]) else 1)
    if not private:
        raise UsageError(
            "this machine has no private network address (WireGuard, Tailscale or a LAN) to share on; "
            "join one, or give one with --on"
        )
    return private[0][1]


def url_of(address: str, port: int) -> str:
    return f"http://[{address}]:{port}" if ":" in address else f"http://{address}:{port}"


# ---- the agent's side


@dataclass
class Remote:
    name: str
    url: str
    key: str
    project: str | None = None


def read_remotes() -> dict[str, Remote]:
    raw = read_private(remotes_path()).get("remotes")
    out: dict[str, Remote] = {}
    for name, r in (raw if isinstance(raw, dict) else {}).items():
        if isinstance(r, dict) and isinstance(r.get("url"), str) and isinstance(r.get("key"), str):
            p = r.get("project")
            out[name] = Remote(name, r["url"], r["key"], p if isinstance(p, str) else None)
    return out


def save_remotes(remotes: dict[str, Remote]) -> None:
    write_private(
        remotes_path(),
        {
            "version": 1,
            "remotes": {
                r.name: {
                    "url": r.url,
                    "key": r.key,
                    **({"project": r.project} if r.project else {}),
                }
                for r in remotes.values()
            },
        },
    )
