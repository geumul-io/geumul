# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""The machine's own folder picker, for the app's "Add a folder…": a page can't
learn a real path from a browser's picker, so the server shows one. osascript
on macOS; zenity, else kdialog, on Linux with a screen. One at a time."""

from __future__ import annotations

import asyncio
import os
import shutil
import sys
from collections.abc import Mapping, Sequence
from pathlib import Path

PROMPT = "Add a folder to geumul"


class NoPicker(Exception):
    """This machine can't show a folder picker: the message says why, for the person."""


class PickerBusy(Exception):
    """A picker is already open."""


def picker_command(platform: str = sys.platform, env: Mapping[str, str] | None = None) -> list[str]:
    """The command that shows the picker and prints the folder chosen, or NoPicker."""
    screen: Mapping[str, str] = os.environ if env is None else env
    start = str(Path.home())
    if platform == "darwin":
        return ["osascript", "-e", f'POSIX path of (choose folder with prompt "{PROMPT}")']
    if not (screen.get("DISPLAY") or screen.get("WAYLAND_DISPLAY")):
        raise NoPicker("This computer has no screen to show a folder picker on.")
    if shutil.which("zenity"):
        return [
            "zenity",
            "--file-selection",
            "--directory",
            f"--title={PROMPT}",
            f"--filename={start}/",
        ]
    if shutil.which("kdialog"):
        return ["kdialog", "--getexistingdirectory", start, "--title", PROMPT]
    raise NoPicker("There's no folder picker on this computer (geumul uses zenity or kdialog).")


class Picker:
    """Shows the picker; a second ask while one is open is PickerBusy."""

    def __init__(self, command: Sequence[str] | None = None) -> None:
        self._command = command
        self._open = False

    async def pick(self) -> str | None:
        """The folder chosen, or None if the person cancelled. Closing the request closes the picker."""
        if self._open:
            raise PickerBusy
        command = list(self._command) if self._command else picker_command()
        self._open = True
        try:
            proc = await asyncio.create_subprocess_exec(
                *command,
                stdin=asyncio.subprocess.DEVNULL,
                stdout=asyncio.subprocess.PIPE,
                stderr=asyncio.subprocess.PIPE,
            )
            try:
                out, err = await proc.communicate()
            except asyncio.CancelledError:
                # The page went away (a reload, the window closed): so does its picker.
                if proc.returncode is None:
                    proc.kill()
                    await proc.wait()
                raise
        except FileNotFoundError:
            raise NoPicker("There's no folder picker on this computer.") from None
        finally:
            self._open = False
        chosen = out.decode("utf-8", "replace").strip()
        # Each picker leaves with 1 on Cancel (osascript says "User canceled" too), with nothing chosen.
        if proc.returncode != 0 or not chosen:
            if proc.returncode not in (0, 1) and b"-128" not in err:
                raise NoPicker(
                    f"The folder picker didn't open: {err.decode('utf-8', 'replace').strip()}"
                )
            return None
        # osascript ends a folder with "/"; the project is the folder.
        return chosen.rstrip("/") or "/"
