#!/usr/bin/env python3
# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti

"""A stand-in for the ``mycelium`` CLI, for the relay's tests and the API
contract test: it answers the few commands the relay runs, in the real CLI's
JSON shapes, from fixed rooms, and never reaches a hub. Each call is appended
to $FAKE_MYCELIUM_LOG (one JSON array of its arguments per line), so a test
can see what was posted. $FAKE_MYCELIUM_FAIL=1 makes every call fail, as a CLI
with no hub does. `room watch` prints the frames in $FAKE_MYCELIUM_WATCH (JSON
lines), then waits to be stopped, as a watch does; $FAKE_MYCELIUM_OLD=1 makes it
a CLI from before `--activity` (Mycelium 3.1.6)."""

from __future__ import annotations

import json
import os
import sys
import time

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
#: The room's tasks, as `memory ls work/` lists them: one in hand, one resolved, one blocked.
TASKS = {
    "geumul": [
        {
            "key": "work/chair-back-rail",
            "content_text": "Chair: a thinner back rail\n\n@coder the back reads heavy.",
            "meta": {"kind": "action", "status": "open", "assignee": "coder"},
            "episode": "urn:mycelium:episode:geumul:t_chair",
            "updated_at": "2026-12-06T05:00:00+00:00",
        },
        {
            "key": "work/lamp-shade",
            "content_text": "Lamp: a softer shade",
            "meta": {"kind": "action", "status": "open", "assignment": "resolved"},
            "episode": "urn:mycelium:episode:geumul:t_lamp",
            "updated_at": "2026-12-05T10:00:00+00:00",
        },
        {
            "key": "work/floor-plan",
            "content_text": "Floor plan for the showroom",
            "meta": {"kind": "action", "status": "open", "blocked_by": ["#12"]},
            "episode": "urn:mycelium:episode:geumul:t_floor",
            "updated_at": "2026-12-04T09:00:00+00:00",
        },
    ]
}
#: What was said, newest first: the channel and two of the tasks' threads.
SAID = {
    "geumul": [
        (
            "c3",
            "julia",
            "urn:mycelium:episode:geumul:live",
            "2026-12-06T06:10:00Z",
            "morning all\nmore below",
        ),
        (
            "k3",
            "lead",
            "urn:mycelium:episode:geumul:t_chair",
            "2026-12-06T06:00:00Z",
            "v3 is up: one wide rail",
        ),
        (
            "k2",
            "julia",
            "urn:mycelium:episode:geumul:t_chair",
            "2026-12-06T05:30:00Z",
            "\n\ncan we thin the back?",
        ),
        (
            "c2",
            "design",
            "urn:mycelium:episode:geumul:live",
            "2026-12-06T05:20:00Z",
            "the felt swatches are up",
        ),
        ("k1", "coder", "urn:mycelium:episode:geumul:t_chair", "2026-12-06T05:10:00Z", "on it"),
        (
            "l1",
            "design",
            "urn:mycelium:episode:geumul:t_lamp",
            "2026-12-05T11:00:00Z",
            "softer shade, done",
        ),
        (
            "c1",
            "lead",
            "urn:mycelium:episode:geumul:live",
            "2026-12-04T08:00:00Z",
            "welcome to the room",
        ),
    ]
}


def said(room: str | None) -> list[dict]:
    return [
        {**message(i, ep, at, text), "sender_handle": who}
        for i, who, ep, at, text in SAID.get(room or "", [])
    ]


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
    # what follows `--` is the positional (a thread, a title, a query), as the real CLI reads it
    if "--" in args:
        at = args.index("--")
        args = args[:2] + args[at + 1 :] + args[2:at]
    room = opt(args, "--room")
    match args[:2]:
        case ["whoami", *_]:
            print(json.dumps({"identity": "julia", "principal": "julia", "authenticated": True}))
        case ["ui", "status"]:
            print(json.dumps({"running": True, "url": "http://localhost:3000"}))
        case ["ls", *_]:
            print(json.dumps(ROOMS))
        case ["room", "watch"] if "--help" in args:
            old = os.environ.get("FAKE_MYCELIUM_OLD") == "1"
            print("Usage: mycelium room watch [OPTIONS] [room_name]\n  --all\n  --json")
            if not old:
                print("  --activity  Also show who is working right now.")
        case ["room", "watch"]:
            if os.environ.get("FAKE_MYCELIUM_OLD") == "1":
                return fail("No such option: --activity")
            if frames := os.environ.get("FAKE_MYCELIUM_WATCH"):
                with open(frames, encoding="utf-8") as f:
                    sys.stdout.write(f.read())
                sys.stdout.flush()
            while True:
                time.sleep(60)
        case ["room", "interrupt"]:
            if args[2] != "m_mine":
                return fail(f"{args[2]} isn't yours to interrupt with")
            print(json.dumps({"message_id": args[2], "interrupted": [args[3].lstrip("@")]}))
        case ["room", "members"]:
            print(json.dumps(MEMBERS.get(room or "", [])))
        case ["board", "show"]:
            t = THREADS.get((room or "", args[2]))
            if not t:
                return fail(f"No row or thread {args[2]} in {room}")
            print(json.dumps({**t, "episode": f"urn:mycelium:episode:{room}:{args[2]}"}))
        case ["memory", "ls"]:
            print(json.dumps(TASKS.get(room or "", [])))
        case ["board", "messages"]:
            ms = [m for m in said(room) if m["episode"].endswith(f":{args[2]}")]
            if not ms and (room or "", args[2]) not in THREADS:
                return fail(f"No row or thread {args[2]} in {room}")
            if before := opt(args, "--before"):
                ms = [m for m in ms if m["created_at"] < before]
            page = ms[: int(opt(args, "--limit") or 50)]
            older = page[-1]["created_at"] if len(page) < len(ms) else None
            print(json.dumps({"messages": page, "total": len(ms), "older_before": older}))
        case ["board", "new"]:
            key = "work/" + "-".join(args[2].lower().split())[:40]
            print(
                json.dumps(
                    {
                        "key": key,
                        "title": args[2],
                        "state": "working" if "--assign" in args else "open",
                        "episode": f"urn:mycelium:episode:{room}:t_new",
                        "updated_at": "2026-12-06T07:00:00+00:00",
                    }
                )
            )
        case ["room", "search"] if "--ref" not in args:
            q = args[2] if len(args) > 2 and not args[2].startswith("--") else ""
            ms = said(room)
            if q.startswith("in:channel"):
                ms = [m for m in ms if m["episode"].endswith(":live")]
                if " before:" in q:
                    ms = [m for m in ms if m["created_at"] < q.split(" before:", 1)[1]]
            elif q:
                ms = [m for m in ms if q.lower() in m["content"].lower()]
            page = ms[: int(opt(args, "--limit") or 50)]
            print(
                json.dumps(
                    {"hits": [{"message": m} for m in page], "total": len(ms), "next_cursor": None}
                )
            )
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
