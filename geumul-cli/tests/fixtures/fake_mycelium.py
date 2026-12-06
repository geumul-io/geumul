#!/usr/bin/env python3
# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""A stand-in for the ``mycelium`` CLI, for the relay's tests and the API
contract test: it answers the few commands the relay runs, in the real CLI's
JSON shapes, from fixed rooms, and never reaches a hub. Each call is appended
to $FAKE_MYCELIUM_LOG (one JSON array of its arguments per line), so a test
can see what was posted. $FAKE_MYCELIUM_FAIL=1 makes every call fail, as a CLI
with no hub does."""

from __future__ import annotations

import json
import os
import sys

ROOMS = [
    {"name": "furniture-kit", "last_activity": "2026-12-06T05:00:00+00:00"},
    {"name": "geumul", "last_activity": "2026-12-06T06:00:00+00:00"},
]
MEMBERS = {
    "geumul": [
        {"handle": "julia", "kind": "person", "status": "away"},
        {"handle": "lead", "kind": "agent", "status": "working"},
        {"handle": "coder", "kind": "agent", "status": "done"},
    ],
    "furniture-kit": [{"handle": "julia", "kind": "person", "status": "away"}],
}
THREADS = {
    ("geumul", "t_chair"): {"key": "work/chair-back-rail", "title": "Chair: a thinner back rail"}
}


def message(mid: str, episode: str, at: str, content: str = "…") -> dict:
    return {
        "id": mid,
        "room_name": "geumul",
        "sender_handle": "lead",
        "content": content,
        "episode": episode,
        "created_at": at,
    }


def opt(args: list[str], name: str) -> str | None:
    return args[args.index(name) + 1] if name in args and args.index(name) + 1 < len(args) else None


def fail(text: str) -> int:
    print(f"╭─ Error ─╮\n│ {text} │\n╰─────────╯", file=sys.stderr)
    return 1


def main(argv: list[str]) -> int:
    if log := os.environ.get("FAKE_MYCELIUM_LOG"):
        with open(log, "a", encoding="utf-8") as f:
            f.write(json.dumps(argv) + "\n")
    if os.environ.get("FAKE_MYCELIUM_FAIL") == "1":
        return fail("Cannot reach the Mycelium hub at http://127.0.0.1:3718")
    args = [a for a in argv if a != "--json"]
    room = opt(args, "--room")
    match args[:2]:
        case ["ui", "status"]:
            print(json.dumps({"running": True, "url": "http://localhost:3000"}))
        case ["ls", *_]:
            print(json.dumps(ROOMS))
        case ["room", "members"]:
            print(json.dumps(MEMBERS.get(room or "", [])))
        case ["board", "show"]:
            t = THREADS.get((room or "", args[2]))
            if not t:
                return fail(f"No row or thread {args[2]} in {room}")
            print(json.dumps({**t, "episode": f"urn:mycelium:episode:{room}:{args[2]}"}))
        case ["room", "search"]:
            hits = []
            ref = opt(args, "--ref") or ""
            if room == "geumul" and ref.startswith("geumul:"):
                about = f"about {ref}@v2."
                # a reference with its project finds other messages than the older form does
                p = "p" if "/" in ref.removeprefix("geumul:scene/") else ""
                hits = [
                    message(
                        f"m1{p}", "urn:mycelium:episode:geumul:live", "2026-12-06T04:00:00Z", about
                    ),
                    message(
                        f"m2{p}",
                        "urn:mycelium:episode:geumul:t_chair",
                        "2026-12-06T05:30:00Z",
                        about,
                    ),
                    message(
                        f"m3{p}",
                        "urn:mycelium:episode:geumul:t_chair",
                        "2026-12-06T06:30:00Z",
                        about,
                    ),
                    # a thread the board no longer has: left out
                    message(
                        f"m4{p}",
                        "urn:mycelium:episode:geumul:t_gone",
                        "2026-12-06T06:40:00Z",
                        about,
                    ),
                ]
                if ref.startswith("geumul:scene/"):
                    # a scene whose name begins with this one's, and only that: left out
                    longer = f"only {ref}-floor-1 here"
                    hits.append(
                        message(
                            f"m5{p}",
                            "urn:mycelium:episode:geumul:live",
                            "2026-12-06T06:50:00Z",
                            longer,
                        )
                    )
            print(
                json.dumps(
                    {
                        "hits": [{"message": m} for m in hits],
                        "total": len(hits),
                        "next_cursor": None,
                    }
                )
            )
        case ["room", "send"]:
            print(
                json.dumps(
                    message("m-sent", f"urn:mycelium:episode:{room}:live", "2026-12-06T07:00:00Z")
                )
            )
        case ["board", "send"]:
            print(
                json.dumps(
                    message(
                        "m-sent", f"urn:mycelium:episode:{room}:{args[2]}", "2026-12-06T07:00:00Z"
                    )
                )
            )
        case ["file", "upload"]:
            print(f"  [[uploads/{os.path.basename(args[2])}]]")
        case _:
            return fail(f"No such command {' '.join(args[:2])}")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
