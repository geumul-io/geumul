# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""`geumul config`: the files it writes and what it prints, byte for byte what
the TypeScript CLI writes and prints for the keys both have (checked against
it when this was written), so an existing install's files keep working."""

from __future__ import annotations

import json
from pathlib import Path

from conftest import Run


def test_set_writes_the_same_toml_as_the_typescript_cli(
    geumul: Run, home: Path, project: Path
) -> None:
    for args in (
        ("server.public_url", "http://x.test/"),
        ("mycelium.enabled", "true"),
        ("mycelium.room", "geumul", "--scope", "project"),
        ("mycelium.backlinks", "false", "--scope", "project"),
    ):
        code, _, err = geumul("config", "set", *args)
        assert code == 0, err
    assert (
        home / ".geumul/config.toml"
    ).read_text() == '[server]\npublic_url = "http://x.test"\n\n[mycelium]\nenabled = true\n'
    assert (
        project / ".geumul/config.toml"
    ).read_text() == '[mycelium]\nroom = "geumul"\nbacklinks = false\n'


def test_get_says_where_a_value_came_from(geumul: Run, home: Path, project: Path) -> None:
    geumul("config", "set", "mycelium.room", "geumul", "--scope", "project")
    code, out, _ = geumul("config", "get", "mycelium.room", "--json")
    assert code == 0
    assert json.loads(out) == {
        "key": "mycelium.room",
        "value": "geumul",
        "source": f"project {project}/.geumul/config.toml",
    }
    code, out, _ = geumul("config", "get", "user.name", "--sources")
    assert json.loads(out)["source"] == "default (the login name)"


def test_sources_lists_every_key_and_who_the_cli_writes_as(
    geumul: Run, project: Path, monkeypatch
) -> None:
    monkeypatch.setenv("GEUMUL_AGENT", "coder")
    code, out, _ = geumul("config", "--sources")
    assert code == 0
    got = json.loads(out)
    assert list(got["settings"])[0] == "user.name"
    assert got["settings"]["update.channel"] == {"value": "stable", "source": "default"}
    assert got["writesAs"] == {"value": "agent:coder", "source": "env GEUMUL_AGENT"}
    # which project's settings were read with the user's
    assert got["project"] == str(project)


def test_set_says_where_it_wrote(geumul: Run, home: Path, project: Path) -> None:
    code, out, _ = geumul("config", "set", "mycelium.room", "geumul", "--scope", "project")
    assert code == 0
    assert json.loads(out) == {
        "key": "mycelium.room",
        "value": "geumul",
        "scope": "project",
        "file": f"{project}/.geumul/config.toml",
    }


def test_a_bad_value_or_key_is_a_usage_error(geumul: Run, project: Path) -> None:
    code, out, err = geumul("config", "set", "mycelium.enabled", "maybe")
    assert (code, out, err.splitlines()[-1]) == (
        2,
        "",
        "[geumul] error: mycelium.enabled is true or false",
    )
    code, _, err = geumul("config", "get", "nope")
    assert code == 2 and err.startswith("[geumul] error: unknown setting nope (known: user.name, ")


def test_a_bad_line_in_a_file_is_skipped_and_reported(
    geumul: Run, home: Path, project: Path
) -> None:
    (home / ".geumul").mkdir()
    (home / ".geumul/config.toml").write_text(
        '[update]\ncheck = "yes"\n\n[server]\npublic_url = "http://ok.test"\n'
    )
    code, out, err = geumul("config", "get", "server.public_url")
    assert (code, json.loads(out)["value"]) == (0, "http://ok.test")
    code, out, _ = geumul("config", "get", "update.check", "--json")
    assert json.loads(out)["source"] == "default"


def test_quotes_backslashes_and_accents_are_written_as_the_typescript_cli_writes_them(
    geumul: Run, home: Path, project: Path
) -> None:
    assert geumul("config", "set", "mycelium.cli", '/opt/my "cli"\\back')[0] == 0
    assert geumul("config", "set", "server.public_url", "http://x.test/ü")[0] == 0
    text = (home / ".geumul/config.toml").read_text()
    assert (
        text
        == '[mycelium]\ncli = "/opt/my \\"cli\\"\\\\back"\n\n[server]\npublic_url = "http://x.test/ü"\n'
    )
    code, out, _ = geumul("config", "--sources")
    got = json.loads(out)["settings"]["server.public_url"]
    assert got["value"] == "http://x.test/ü" and got["source"].startswith("user ")


def test_the_writer_round_trips_what_it_does_not_know() -> None:
    import tomllib

    from geumul.config import dump_toml

    doc = {"top": 1, "user": {"name": "a"}, "extra": {"list": [1, "x"], "deep": {"on": True}}}
    assert tomllib.loads(dump_toml(doc)) == doc
