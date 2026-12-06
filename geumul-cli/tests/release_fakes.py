# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""Fake releases for install.sh and `geumul update`: tarballs laid out as
scripts/package.sh lays them out, whose `geumul` is a few lines of shell."""

from __future__ import annotations

import hashlib
import io
import sys
import tarfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "scripts"))
from serve_release import serve  # noqa: E402, F401

from geumul.setup.release import asset_name, host_target  # noqa: E402

TARGET = host_target()
ASSET = asset_name(TARGET)


def program(version: str, *, broken: bool = False) -> bytes:
    if broken:
        return b"#!/bin/sh\nexit 1\n"
    return (
        "#!/bin/sh\n"
        'case "$1" in\n'
        f"  --version) echo {version} ;;\n"
        '  doctor) echo "{}" ;;\n'
        '  install) echo "fake geumul install $2" ;;\n'
        "esac\n"
    ).encode()


def publish(
    releases: Path,
    version: str,
    *,
    broken: bool = False,
    bad_sum: bool = False,
    no_entry: bool = False,
) -> None:
    buf = io.BytesIO()
    with tarfile.open(fileobj=buf, mode="w:gz") as tar:
        for name, data, mode in (
            ("geumul/geumul", program(version, broken=broken), 0o755),
            ("geumul/VERSION", f"{version}\n".encode(), 0o644),
            ("geumul/skills/geumul/SKILL.md", b"# geumul\n", 0o644),
        ):
            info = tarfile.TarInfo(name)
            info.size, info.mode = len(data), mode
            tar.addfile(info, io.BytesIO(data))
    d = releases / f"v{version}"
    d.mkdir(parents=True)
    (d / ASSET).write_bytes(buf.getvalue())
    digest = "0" * 64 if bad_sum else hashlib.sha256(buf.getvalue()).hexdigest()
    named = "geumul-other-target.tar.gz" if no_entry else ASSET
    (d / "checksums.txt").write_text(f"{digest}  {named}\n")
