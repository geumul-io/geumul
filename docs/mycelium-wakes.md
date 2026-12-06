<!--
SPDX-License-Identifier: Apache-2.0
Copyright 2026 Julia Valenti
-->

# What a message from geumul carries

When someone writes to an agent from geumul's rooms window, the message goes
to Mycelium, and Mycelium wakes the agent with it. This page says how those
wakes work and what geumul puts in the message so the agent can act on it.
It was written after reading Mycelium's code at 9322137. Nothing in Mycelium
was changed for it.

## How a Mycelium wake works

- An agent wakes only when a message @-mentions it, when a task is given to
  it, or when something it set up itself fires (a schedule or a
  subscription). Mycelium never wakes anyone on its own.
- The wake is text typed into the agent's terminal. It says why the agent
  woke and what changed, then gives the message that woke it in full (up to
  6,000 characters), then what to do next, the other messages waiting for
  it, its tasks and the board.
- **A chat message is text only.** Mycelium has one message type that
  carries structured data ("event"), but events never wake anyone and never
  appear in a wake. So anything geumul wants an agent to see has to be in
  the text.
- Mycelium already understands one structured thing inside text: references
  shaped like `scheme:id@version`. Its search finds them
  (`mycelium room search --ref geumul:shelf/7k2p9qxm`), which is how
  geumul's rooms window finds the threads about a model. Mycelium's app can
  also turn them into links, through its `[links]` setting.

## What a message from geumul carries

The person's text, then one line saying what was on screen, then the picture
of it:

```text
can the back rail go thinner?

↳ geumul:furniture-studio/scene/kitchen · change 12 · selected: chair · pins: ① top rail · view from 1.2,0.9,2 to 0,0.4,0 at 50° · point 0.1,0.7,0 · pinned ① 0.4,0.8,0
[[uploads/geumul-view-20261206-193200.png]]
```

The line puts people's words first and the numbers last, so it reads at a
glance in Mycelium:

| Part | Says |
| --- | --- |
| `geumul:furniture-studio/scene/kitchen` | The reference: a scene in a project. A model is `geumul:furniture-studio/7k2p9qxm@v3`. |
| `change 12` | The scene's change log had 12 changes then. `geumul changes kitchen --after 12` shows what changed since. |
| `selected: chair` | What was selected. |
| `pins: ① top rail` | Pins put on the scene, by their labels. |
| `clip Wave at 0.5 s` | The animation clip playing, and where. |
| `view from … to … at 50°` | The camera: where it was, what it looked at, its field of view. |
| `point …` | Where the person clicked. |
| `pinned ① …` | Where each pin is. |

An agent woken by it gets all of that, and can download the picture with
`mycelium file download`.

**Older messages** say the reference without its project: `geumul:7k2p9qxm@v3`,
`geumul:scene/kitchen`. Every geumul command, the rooms window's search and
the `/a/` page still take them. `geumul:scene/<name>` is always that older
scene form, never a project called "scene".

**Reading it back.** `geumul-cli/src/geumul/context_line.py` writes the line,
and `web/src/lib/context-line.ts` reads it back (for "Go to this view").
Both are held to the same cases, in `schema/context-line.json`. A reader
takes the parts it knows and passes over the rest, so a part added later
breaks nothing.

**Links.** With Mycelium's `[links]` set to
`geumul = "http://127.0.0.1:5180/a/{id}"`, a reference in a message opens
geumul's `/a/` page. It opens a model in the viewer at its version, and a
scene in the studio. If the reference isn't in any project on the list, the
page says so.

## Still open

- **How an agent reaches the person's geumul.** An agent on another machine
  can only work on someone's models through their geumul. That could be a
  `geumul share` door (an address and a key), or "being in the room is the
  permission". That isn't decided, so the line doesn't say it yet. When it
  is, it goes in as one more part (for example `on Julia's geumul`), right
  after the change number. The readers already pass over parts they don't
  know.
- **Structured data in a chat message.** This is the only thing that would
  need a change in Mycelium: a chat message carrying data that a wake prints
  and Mycelium's app can draw as a card. Today only events can carry data,
  and they don't wake anyone. The text line covers everything above, so
  geumul asks for this only if the line ever gets too long to read or keeps
  breaking. Changes to Mycelium are Julia's to approve.
