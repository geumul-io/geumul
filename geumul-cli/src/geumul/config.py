# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Mycelium Contributors
# Copyright 2026 Julia Valenti
#
# From mycelium-cli's mycelium/config.py: settings as pydantic sections, read
# from the user's config.toml and the project's, the project's winning. What
# geumul changed: its own files, sections and keys (the TypeScript CLI's, so an
# existing config.toml reads the same); each key is checked on its own, so one
# bad value is skipped and reported rather than refusing the file; and every
# value remembers where it came from, for `geumul config --sources`.

"""geumul's settings, in TOML:

    ~/.geumul/config.toml               the user's (GEUMUL_HOME moves it)
    <project>/.geumul/config.toml       the project's: committed, and it wins

    [user]      name        who you are in the asset log; default: the login name
    [server]    public_url  the base for links geumul prints; default http://127.0.0.1:5180
    [mycelium]  enabled, cli: the rooms window's relay; room: the project's room (the project's
                config only); backlinks: read and checked, not used yet
    [tools]     blender     the Blender to use; `geumul install` records the one it finds
    [update]    check       the daily "a newer release is out" line; channel stable|nightly

Who the CLI writes as comes first from the environment: GEUMUL_AGENT, or
Mycelium's agent handle (see ``caller``).
"""

from __future__ import annotations

import getpass
import json
import os
import re
import tomllib
from dataclasses import dataclass, field
from datetime import date, datetime, time
from pathlib import Path
from typing import Annotated, Any, Literal, get_args, get_origin
from urllib.parse import urlparse

from pydantic import BaseModel, Field, StrictBool, StrictStr, ValidationError, field_validator

from geumul.home import geumul_home

NAME = re.compile(r"^[a-z0-9][a-z0-9._-]{0,39}$")


def _name(key: str, v: str) -> str:
    if not NAME.fullmatch(v):
        raise ValueError(f"{key} is a short name: lower-case letters, digits, . _ -")
    return v


def _text(key: str, v: str) -> str:
    if not v.strip():
        raise ValueError(f"{key} is some text")
    return v


class UserConfig(BaseModel):
    name: StrictStr | None = Field(None, description="who you are in the asset log")

    @field_validator("name")
    @classmethod
    def _check_name(cls, v: str) -> str:
        return _name("user.name", v)


class ServerConfig(BaseModel):
    public_url: StrictStr | None = Field(None, description="the base for links geumul prints")

    @field_validator("public_url")
    @classmethod
    def _check_url(cls, v: str) -> str:
        u = urlparse(v)
        if u.scheme not in ("http", "https") or not u.netloc:
            raise ValueError("server.public_url is an http(s) URL, such as http://127.0.0.1:5180")
        return v.rstrip("/")


class MyceliumSection(BaseModel):
    enabled: StrictBool | None = Field(
        None, description="false turns off the rooms window's link to Mycelium"
    )
    cli: StrictStr | None = Field(
        None, description="the mycelium command the rooms window posts through"
    )
    room: StrictStr | None = Field(
        None, description="the Mycelium room for this project: set it in the project's config"
    )
    backlinks: StrictBool | None = Field(
        None, description="show Mycelium threads that mention an asset (not used yet)"
    )

    @field_validator("cli", "room")
    @classmethod
    def _check_text(cls, v: str, info: Any) -> str:
        return _text(f"mycelium.{info.field_name}", v)


class ToolsConfig(BaseModel):
    blender: StrictStr | None = Field(
        None, description="the Blender geumul uses (geumul install finds one)"
    )

    @field_validator("blender")
    @classmethod
    def _check_text(cls, v: str) -> str:
        return _text("tools.blender", v)


class UpdateConfig(BaseModel):
    check: StrictBool | None = Field(None, description="say once a day when a newer release is out")
    channel: Literal["stable", "nightly"] | None = Field(
        None, description="which releases geumul update follows: stable or nightly"
    )


#: The sections, in the order `geumul config` lists them.
SECTIONS: dict[str, type[BaseModel]] = {
    "user": UserConfig,
    "server": ServerConfig,
    "mycelium": MyceliumSection,
    "tools": ToolsConfig,
    "update": UpdateConfig,
}


def _login() -> str | None:
    try:
        n = getpass.getuser().lower()
    except Exception:  # no passwd entry (a container)
        return None
    return n if NAME.fullmatch(n) else None


#: Each key's default, when no file gives it.
DEFAULTS: dict[str, Any] = {
    "user.name": lambda: _login() or "someone",
    "server.public_url": lambda: "http://127.0.0.1:5180",
    "mycelium.enabled": lambda: False,
    "mycelium.cli": lambda: "mycelium",
    "mycelium.room": lambda: None,
    "mycelium.backlinks": lambda: False,
    "tools.blender": lambda: None,
    "update.check": lambda: True,
    "update.channel": lambda: "stable",
}

#: Every setting, as section.key.
KEYS: list[str] = [f"{s}.{k}" for s, model in SECTIONS.items() for k in model.model_fields]
assert set(KEYS) == set(DEFAULTS), "every key has a default"


def help_of(key: str) -> str:
    section, name = key.split(".")
    return SECTIONS[section].model_fields[name].description or ""


class ConfigError(ValueError):
    """A setting that isn't one, or a value that isn't right for it."""


def check(key: str, value: Any) -> Any:
    """``value``, checked (and tidied) for ``key``; ConfigError says what's wanted."""
    if key not in DEFAULTS:
        raise ConfigError(f"unknown setting {key} (known: {', '.join(KEYS)})")
    section, name = key.split(".")
    model = SECTIONS[section]
    try:
        return getattr(model.model_validate({name: value}), name)
    except ValidationError as e:
        first = e.errors()[0]
        if first["type"] == "value_error":  # one of the validators above: its own words
            raise ConfigError(str(first["ctx"]["error"])) from None
        raise ConfigError(f"{key} is {_wanted(key)}") from None


def _wanted(key: str) -> str:
    """What a key's value is, in words, for an error."""
    section, name = key.split(".")
    kinds = [
        get_args(t)[0] if get_origin(t) is Annotated else t
        for t in get_args(SECTIONS[section].model_fields[name].annotation)
    ]
    if bool in kinds:
        return "true or false"
    literals = [v for t in kinds if get_origin(t) is Literal for v in get_args(t)]
    return " or ".join(literals) if literals else "some text"


def user_config_path() -> Path:
    return geumul_home() / "config.toml"


def project_config_path(root: Path | str) -> Path:
    return Path(root) / ".geumul" / "config.toml"


def short(path: Path | str) -> str:
    """A path under HOME written from ~."""
    home = os.environ.get("HOME")
    p = str(path)
    return f"~{p[len(home) :]}" if home and p.startswith(home + os.sep) else p


@dataclass
class Answer:
    value: Any
    #: In plain words: "project /p/.geumul/config.toml", "user ~/.geumul/config.toml", "default".
    source: str

    def as_json(self) -> dict[str, Any]:
        return (
            {"value": self.value, "source": self.source}
            if self.value is not None
            else {"source": self.source}
        )


@dataclass
class _Layer:
    file: Path
    label: str
    values: dict[str, Any] = field(default_factory=dict)


def _read_layer(file: Path, label: str, problems: list[str]) -> _Layer:
    layer = _Layer(file, label)
    try:
        text = file.read_text(encoding="utf-8")
    except OSError:
        return layer
    try:
        doc = tomllib.loads(text)
    except tomllib.TOMLDecodeError as e:
        problems.append(f"{file}: {str(e).splitlines()[0]}")
        return layer
    for section, table in doc.items():
        if not isinstance(table, dict):
            problems.append(f"{file}: {section} isn't a [section] geumul knows")
            continue
        for name, value in table.items():
            key = f"{section}.{name}"
            if key not in DEFAULTS:
                problems.append(f"{file}: unknown setting {key} (known: {', '.join(KEYS)})")
                continue
            try:
                layer.values[key] = check(key, value)
            except ConfigError as e:
                problems.append(f"{file}: {e}; ignored")
    return layer


class GeumulConfig:
    """The settings for a project (or for no project): project over user over default."""

    def __init__(self, root: Path | None = None) -> None:
        self.problems: list[str] = []
        self.root = root
        self._layers = [
            *([_read_layer(project_config_path(root), "project", self.problems)] if root else []),
            _read_layer(user_config_path(), "user", self.problems),
        ]

    @classmethod
    def load(cls, root: Path | str | None = None) -> GeumulConfig:
        return cls(Path(root) if root else None)

    def get(self, key: str) -> Answer:
        if key not in DEFAULTS:
            raise ConfigError(f"unknown setting {key} (known: {', '.join(KEYS)})")
        for layer in self._layers:
            if key in layer.values:
                return Answer(layer.values[key], f"{layer.label} {short(layer.file)}")
        value = DEFAULTS[key]()
        source = (
            "default (the login name)" if key == "user.name" and value != "someone" else "default"
        )
        return Answer(value, source)

    def value(self, key: str) -> Any:
        return self.get(key).value

    def all(self) -> dict[str, Answer]:
        return {k: self.get(k) for k in KEYS}


def parse_value(key: str, text: str) -> Any:
    """Command-line text as ``key``'s value: "true"/"false" for a switch."""
    if key not in DEFAULTS:
        raise ConfigError(f"unknown setting {key} (known: {', '.join(KEYS)})")
    if _wanted(key) == "true or false":
        if text not in ("true", "false"):
            raise ConfigError(f"{key} is true or false")
        return text == "true"
    return check(key, text)


def set_value(file: Path, key: str, text: str) -> Any:
    """Sets one key in a config file, keeping its other settings (not its comments)."""
    value = parse_value(key, text)
    doc: dict[str, Any] = {}
    try:
        doc = tomllib.loads(file.read_text(encoding="utf-8"))
    except FileNotFoundError:
        pass
    except tomllib.TOMLDecodeError as e:
        raise ConfigError(
            f"{file} doesn't read as TOML, so it isn't changed: {str(e).splitlines()[0]}"
        ) from None
    section, name = key.split(".")
    doc.setdefault(section, {})[name] = value
    _write_toml(file, doc)
    return value


def drop_value(file: Path, key: str) -> bool:
    """Removes one key from a config file; whether it was there."""
    try:
        doc = tomllib.loads(file.read_text(encoding="utf-8"))
    except (OSError, tomllib.TOMLDecodeError):
        return False
    section, name = key.split(".")
    if name not in doc.get(section, {}):
        return False
    del doc[section][name]
    if not doc[section]:
        del doc[section]
    _write_toml(file, doc)
    return True


_BARE_KEY = re.compile(r"^[A-Za-z0-9_-]+$")


def _toml_key(key: str) -> str:
    return key if _BARE_KEY.match(key) else json.dumps(key, ensure_ascii=False)


def _toml_value(v: Any) -> str:
    """One value as TOML. A JSON string is a TOML basic string (the same escapes)."""
    if isinstance(v, bool):
        return "true" if v else "false"
    if isinstance(v, int | float):
        return repr(v)
    if isinstance(v, str):
        return json.dumps(v, ensure_ascii=False)
    if isinstance(v, list):
        return "[" + ", ".join(_toml_value(x) for x in v) + "]"
    if isinstance(v, dict):
        return "{ " + ", ".join(f"{_toml_key(k)} = {_toml_value(x)}" for k, x in v.items()) + " }"
    if isinstance(v, datetime | date | time):
        return v.isoformat()
    raise TypeError(f"no TOML for {type(v).__name__}")


def dump_toml(doc: dict[str, Any]) -> str:
    """A settings file as TOML: the plain keys, then one [table] each, a blank
    line between. The same text smol-toml (the TypeScript CLI's) writes for
    these files, so the two never fight over formatting. Comments don't survive
    a write, in either CLI."""
    blocks: list[str] = []

    def table(path: list[str], t: dict[str, Any]) -> None:
        plain = [
            f"{_toml_key(k)} = {_toml_value(v)}" for k, v in t.items() if not isinstance(v, dict)
        ]
        if path and (plain or not any(isinstance(v, dict) for v in t.values())):
            blocks.append("\n".join([f"[{'.'.join(_toml_key(p) for p in path)}]", *plain]))
        elif plain:
            blocks.append("\n".join(plain))
        for k, v in t.items():
            if isinstance(v, dict):
                table([*path, k], v)

    table([], doc)
    return "\n\n".join(blocks) + "\n" if blocks else ""


def _write_toml(file: Path, doc: dict[str, Any]) -> None:
    file.parent.mkdir(parents=True, exist_ok=True)
    tmp = file.with_name(f"{file.name}.{os.getpid()}.tmp")
    try:
        tmp.write_text(dump_toml(doc), encoding="utf-8")
        tmp.replace(file)
    except BaseException:
        tmp.unlink(missing_ok=True)
        raise
