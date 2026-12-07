<!--
SPDX-License-Identifier: Apache-2.0
Copyright 2026 Julia Valenti
-->

# What a message from Geumul carries

When someone writes to an agent from Geumul's thread panel, the message goes
to Mycelium, and Mycelium wakes the agent with it. This page says how those
wakes work and what Geumul puts in the message so the agent can act on it.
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
  appear in a wake. So anything Geumul wants an agent to see has to be in
  the text.
- Mycelium already understands one structured thing inside text: references
  shaped like `scheme:id@version`. Its search finds them
  (`mycelium room search --ref geumul:shelf/7k2p9qxm`), which is how
  Geumul found the threads that mention a model. Mycelium's app can
  also turn them into links, through its `[links]` setting.

## What a message from Geumul carries

The person's text, then one line saying what was on screen, a line for
agents, then the picture of it:

```text
can the back rail go thinner?

↳ geumul:furniture-studio/scene/kitchen · change 12 · selected: chair · pins: ① top rail · view from 1.2,0.9,2 to 0,0.4,0 at 50° · point 0.1,0.7,0 · pinned ① 0.4,0.8,0
(agents: run geumul ref or geumul render on the line above)
[[uploads/geumul-view-20261206-193200.png]]
```

The line puts people's words first and the numbers last, so it reads at a
glance in Mycelium:

| Part | Says |
| --- | --- |
| `geumul:furniture-studio/scene/kitchen` | The reference: a scene in a project. A model is `geumul:furniture-studio/7k2p9qxm@3fa9c1d2`, one version of it by the start of its hash. |
| `change 12` | The scene's change log had 12 changes then. `geumul changes kitchen --after 12` shows what changed since. |
| `selected: chair` | What was selected. |
| `pins: ① top rail` | Pins put on the scene, by their labels. |
| `clip Wave at 0.5 s` | The animation clip playing, and where. |
| `shot push-in at 2.5 s` | The scene's shot open in the studio, and where its playhead was. |
| `view from … to … at 50°` | The camera: where it was, what it looked at, its field of view. |
| `point …` | Where the person clicked. |
| `pinned ① …` | Where each pin is. |

An agent woken by it gets all of that, and can download the picture with
`mycelium file download`. The line under it is the same in every message: a
wake shows the message, so the agent learns there, without the skill, which
two commands read the line. Geumul's thread panel hides it from people, and
readers of the line pass it by (schema/context-line.json `helpers`).

**Older messages** say the reference without its project, or name a version by
its label: `geumul:7k2p9qxm@v3` (the 3rd version by time), `geumul:scene/kitchen`.
Every `geumul` command, the mention search and
the `/a/` page still take them. `geumul:scene/<name>` is always that older
scene form, never a project called "scene".

**Reading it back.** `geumul-cli/src/geumul/context_line.py` writes the line,
and `web/src/lib/context-line.ts` reads it back (for "Go to this view").
Both are held to the same cases, in `schema/context-line.json`. A reader
takes the parts it knows and passes over the rest, so a part added later
breaks nothing.

**Links.** With Mycelium's `[links]` set to
`geumul = "http://127.0.0.1:5180/a/{id}"`, a reference in a message opens
Geumul's `/a/` page. It opens a model in the viewer at its version, and a
scene in the studio. If the reference isn't in any project on the list, the
page says so.

## Settled

- **Where the person's Geumul is.** The line never says. An agent reaches
  the person's Geumul the way it reaches the Mycelium hub (over the person's
  own link to it, at 127.0.0.1:5180), so a message never needs an address.

## Still open

- **Structured data in a chat message.** This is the only thing that would
  need a change in Mycelium: a chat message carrying data that a wake prints
  and Mycelium's app can draw as a card. Today only events can carry data,
  and they don't wake anyone. The text line covers everything above, so
  Geumul asks for this only if the line ever gets too long to read or breaks
  often. Changes to Mycelium are Julia's to approve.
