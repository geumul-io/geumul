# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""The output contract: one answer on stdout (the command, its result or error, the
notes), and exit codes 0 ok, 1 a check failed, 2 usage, 3 engine."""

from __future__ import annotations

import json

from conftest import LAST, Run
from geumul import __version__


def test_version_is_the_bare_version(geumul: Run) -> None:
    code, out, err = geumul("--version")
    # bare text, not an answer: install.sh and an older geumul's update compare it
    assert (code, out, err) == (0, f"{__version__}\n", "")
    assert geumul("-V")[1] == f"{__version__}\n"


def test_bare_geumul_prints_help_and_succeeds(geumul: Run) -> None:
    code, out, _ = geumul()
    assert code == 0 and "doctor" in out


def test_an_unknown_command_or_flag_is_exit_2(geumul: Run) -> None:
    code, out, err = geumul("frobnicate")
    assert (code, out) == (2, "")
    assert err.splitlines()[-1].startswith("[geumul] error: ")
    assert geumul("doctor", "--fix")[0] == 2


def test_json_goes_after_the_command_or_before_it(geumul: Run, project) -> None:
    for argv in (
        ("config", "get", "update.channel", "--json"),
        ("--json", "config", "get", "update.channel"),
    ):
        code, out, err = geumul(*argv)
        assert code == 0
        assert json.loads(out)["value"] == "stable"
        assert LAST["command"] == "config get" and err == ""


def test_update_refuses_what_it_did_not_install(geumul: Run) -> None:
    code, out, err = geumul("update")
    assert (code, out) == (2, "")
    assert "install with install.sh" in err
