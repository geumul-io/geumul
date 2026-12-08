<!--
SPDX-License-Identifier: Apache-2.0
Copyright 2026 Julia Valenti
-->

# What a message from Geumul carries

When someone writes to an agent from Geumul's thread panel, the message goes
to Mycelium, and Mycelium wakes the agent with it. This page says how those
wakes work and what Geumul puts in the message so the agent can act on it.
It was written after reading Mycelium's code at 9322137, and updated for its
context block (mycelium#1765, ca3dfb775).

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

The person's text, then Mycelium's context block saying what was on screen
(mycelium#1765), then the picture of it:

````text
can the back rail go thinner?

```mycelium-context
ref: geumul:furniture-studio/scene/kitchen@v12
label: kitchen
url: http://127.0.0.1:5180/a/furniture-studio/scene/kitchen
selected: chair
pins: ① top rail
view: from 1.2,0.9,2 to 0,0.4,0 at 50°
point: 0.1,0.7,0
pinned: ① 0.4,0.8,0
agents: run geumul ref on this ref, or on this message's id, to open the same view
```
[[uploads/geumul-view-20261206-193200.png]]
````

Mycelium's app and Geumul's thread panel take the block out of the text and
show it as one chip under the message: `{ } geumul › kitchen`. Clicking the chip
shows the block as sent, with Copy, and its arrow goes to the place. Agents get
the text as written, block and all. When a wake cuts a long message, Mycelium
keeps the block whole.

`ref`, `label`, `url` and `agents` are Mycelium's keys. The rest are Geumul's:

| Key | Says |
| --- | --- |
| `ref` | The reference: a scene in a project, at the version on screen (`@v12`, its 12th save). A model is `geumul:furniture-studio/7k2p9qxm@3fa9c1d2`, one version of it by the start of its hash. |
| `label` | What it's called: the scene's name, or the model's file name (`chair.glb`). |
| `url` | Its address in the sender's Geumul, the page's own (`/a/…`). |
| `change: 12` | In a message from before versions: the scene's change log had 12 changes then. `geumul changes kitchen --after 12` shows what changed since. |
| `selected: chair` | What was selected. |
| `pins: ① top rail` | Pins put on the scene, by their labels. |
| `clip: Wave at 0.5 s` | The animation clip playing, and where. |
| `shot: push-in at 2.5 s` | The scene's shot open in the studio, and where its playhead was. |
| `view: from … to … at 50°` | The camera: where it was, what it looked at, its field of view. |
| `point: …` | Where the person clicked. |
| `pinned: ① …` | Where each pin is. |
| `agents` | The same in every message: a wake shows the message, so the agent learns there, without the skill, which command reads it. |

An agent woken by it gets all of that, and can download the picture with
`mycelium file download`. `geumul ref` and `geumul render` take the block, or
just the message's id (in the agent's room, `MYCELIUM_ROOM_ID`):
`geumul ref 28853885`.

**Before the block**, messages carried the same facts as one line under the
text, `↳ geumul:furniture-studio/scene/kitchen · change 12 · selected: chair ·
view from … at 50°`, and a line for agents under it, `(agents: run geumul ref or
geumul render on the line above)`. Every reader still takes the line, and the
thread panel still hides the line for agents, so old messages keep working.

**Older messages** say the reference without its project, or name a version by
its label: `geumul:7k2p9qxm@v3` (the 3rd version by time), `geumul:scene/kitchen`.
Every `geumul` command, the mention search and
the `/a/` page still take them. `geumul:scene/<name>` is always that older
scene form, never a project called "scene".

**Reading it back.** `geumul-cli/src/geumul/context_line.py` writes the block,
and reads it (and the line) back for the CLI; `web/src/lib/context-line.ts`
reads both for the page. Both are held to the same cases, in
`schema/context-line.json`, which also has Mycelium's own cases for splitting a
message into its text and its block. A reader takes the keys it knows and
passes over the rest, so a key added later breaks nothing.

**Links.** With Mycelium's `[links]` set to
`geumul = "http://127.0.0.1:5180/a/{id}"`, a reference in a message opens
Geumul's `/a/` page. It opens a model in the viewer at its version, and a
scene in the studio. If the reference isn't in any project on the list, the
page says so.

## Settled

- **Where the person's Geumul is.** An agent reaches the person's Geumul the
  way it reaches the Mycelium hub (over the person's own link to it, at
  127.0.0.1:5180), so it never needs the block's `url`. The `url` is for
  Mycelium's chip: its arrow goes there, and Mycelium's desktop app offers to
  save it as the person's `[links]` entry for `geumul`.
- **Structured data in a chat message.** Mycelium added the context block for
  it (mycelium#1765): data in the message's text, which a wake prints whole
  and Mycelium's app draws as a chip. Geumul's messages send it instead of the
  line.
