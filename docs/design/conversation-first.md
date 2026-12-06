# geumul, conversation first: the whole app

A design proposal (draft, for discussion). The screens are at
`/prototype/panes` (web/src/routes/panes-prototype.tsx). Nothing here is
built.

## The shape

geumul is a viewer, a CLI and a memory: versions, change history, renders.
The making happens in Blender and three.js, driven by agents. So the main
thing a person *does* in the app is talk to agents, and the main thing they
*look at* is the model. Every screen puts the two side by side:

- **left:** Mycelium's rooms sidebar. Under a room: its Channel and Board, and
  the room's project with its Models, Scenes and Settings. Projects in no room
  sit under "This Mac";
- **the pane:** the conversation, drawn the way Mycelium's app draws it: its
  messages, its "Recently updated" task strip, its notice lines, a task's
  thread in its own tab, its composer;
- **the rest:** what you're looking at: a project's models, a model, a scene.

geumul draws Mycelium; it doesn't copy it. There is no second chat system,
no inbox, no asking-and-waiting inside geumul. What geumul adds is the one
thing Mycelium can't do: tie the talk to a model.

## What we can show, and where it comes from

| Shown | Comes from |
| --- | --- |
| messages, threads, tasks, the board, who's in a room | Mycelium |
| an agent is working, and for how long | Mycelium (nothing finer: no steps, no plans) |
| which messages are about a model | Mycelium's search for `geumul:<project>/<id>` references |
| what an agent changed, when, undo | geumul's change log, signed with the agent's name |
| a new version, and what it replaced | geumul's versions |
| what someone was looking at | the line geumul adds under a message (#87) |

If a screen needs something not in this table, it's an ask of Mycelium or of
the agents, not something to draw.

## How things are tied together

- **A project lives in one room.** A room can hold several projects (this
  room has geumul's logo and the example). A project with no room is just
  yours: the "This Mac" tile.
- **A thread is about a model when its messages reference the model.** No new
  link to store: a task made from geumul starts with the model's reference,
  and the search finds it. Talk in *other* rooms still shows up under the
  model; only new messages default to the project's room.
- **A version knows the change that made it,** and the change knows who made
  it. When the agent's message announcing it references it, the version card
  links back to the message.

## Every page, before and after

| Today | Conversation first |
| --- | --- |
| Rail: projects, then Library | Mycelium's rooms sidebar; each room lists its Channel, Board and its project (Models, Scenes, Settings); "This Mac" last |
| Home: recent models, changes, projects | Gone as a page. Opening the app lands where you left off: a room, or a model |
| Project Home: the change feed | The room's stream, with geumul's changes woven in as quiet lines. Beside it: the ask box ("What should we make?"), the models and the scenes |
| Project Library / Scenes / Shots | Still there, as views of the main area. Each card shows who's working on it, and how many messages are about it |
| Viewer (one model) | The pane shows "About this model", and the model fills the rest. Versions sit in a strip under it, each linked to the message that announced it |
| Studio (a scene) | Same as the viewer. The outliner and properties fold to the right edge: you still edit by hand, it's just not the main thing |
| Activity (all changes) | Folded into each room's stream. A plain change log stays under ⌘K, for digging |
| Rooms window (⌘/) | Retired. ⌘/ puts the cursor in the pane's composer |
| Share marker | Gone with sharing. Agents reach your geumul through your link, the way they reach Mycelium |
| Command palette | Also finds rooms, tasks and people, and "Ask @design…" |
| Message looks | Mycelium's own: round avatars, a bold name with its tag, notice lines, the task strip, threads in a tab. geumul adds only the view card and its change lines |

## What appears when

1. **First launch, no Mycelium.** Today's app: a viewer and a CLI for one
   agent in your terminal. No pane, and no fake chat. One line at the foot of
   the rail: "Talk to agents here: connect Mycelium".
2. **First launch, Mycelium found.** A setup screen: who you are in Mycelium,
   and each of your projects with a room suggested for it (same name, or the
   room whose messages already reference it). Pick, make a new room, or leave
   it to "This Mac". "Not now" keeps the app as in 1.
3. **Opening a project in a room.** The room's stream on the left, the
   project on the right. The composer says "To: #room".
4. **Opening a model.** The pane narrows to "About this model": every message
   that references it, from the room's chat and from each task about it, in
   one stream. Above it, Mycelium's "Recently updated" strip, showing only the
   tasks about this model. Where a message goes is where you type it, as in
   Mycelium: the pane's box posts to the room's channel; open a task from the
   strip and its tab's box says "Reply in …". No extra picker.
5. **An agent is working on it.** Mycelium says who has the floor on a task;
   the task's row says "@design has the floor", and so does the model. Nothing
   more until a change lands.
6. **A change lands.** It appears in the stream as one of Mycelium's quiet
   notice lines ("Changed · chair moved 4 cm back · @design · Undo") and in
   the viewport, live. If you follow the agent, the camera goes to it.
7. **A new version lands.** Same, plus a version card. The model doesn't swap
   under you: the card offers "Use v4 here".
8. **You're looking at something else.** Nothing pops up. The room's tile
   shows the working dot; the stream is there when you open it. Mycelium's own
   app already notifies you of mentions, so geumul doesn't.
9. **Mycelium goes away** (hub down, link down). The pane says so in one line
   and keeps what it has, read-only. Everything geumul-side keeps working.

## How it's configured

Three places, each with one owner:

- **This machine** (`~/.geumul/config.toml`, `[mycelium]`): on or off. The hub
  and your handle are read from Mycelium's own config, never copied.
- **The project** (`.geumul/project.toml`, `room = "furniture-kit"`): its
  home room. It travels with the project. Agents don't work in your folder;
  they reach your geumul over the link and ask it for the room. Set from the
  setup screen, the project's settings, or `geumul room furniture-kit`.
- **Your view** (the app's own storage): pane width, filters, following.

There is nothing to configure about *who* can reach your geumul. It listens
only on your machine; whoever you've linked (the SSH line next to
Mycelium's) can reach it. The project's settings show who has changed things,
from the change log, so you can see it.

## The states, as a map

Each line is a state the app can be in, what the person sees, and what moves
them to the next. Nothing needs configuring to start; each step is offered
when it would help, never asked up front.

```text
INSTALLED ─ open the app ─▶ NO PROJECT
  "Add a folder… / Try an example" (today's first launch).

NO PROJECT ─ add one ─▶ SOLO
SOLO (no Mycelium, or "Not now")
  Today's app: projects down the left, a project's page is its models
  and its change stream, the studio has the outliner and properties.
  An agent works from your terminal with the CLI; its changes appear live.
  One quiet line at the foot of the rail: "Talk to agents here · Connect Mycelium".
  ─ Mycelium is found or connected ─▶ ROOMS?

ROOMS? (one screen, once)
  Each project with a suggested home room, a new room, or "This Mac".
  ─ done ─▶ IN A ROOM            ─ "Not now" ─▶ SOLO

IN A ROOM, LOCAL AGENTS ONLY
  Conversation-first layout. Agents on this machine reach geumul already.
  Settings › Agents: "Only this Mac can reach your geumul."
  ─ an agent on another machine is asked for something ─▶ LINK?

LINK? (offered, never required)
  "Agents on another machine reach your geumul through an SSH link, like
  the one that brings them Mycelium." The line to run, ready to copy.
  ─ an agent's change arrives over the link ─▶ LINKED

LINKED
  Settings › Agents lists who has reached in, from their signed changes:
  "@lead, @design on mycelium-ovh-agents · last 2 min". Closing the link
  (or quitting geumul) is how you stop it. Nothing else to manage.

MYCELIUM GONE (hub or link down)
  The pane says so in one line and keeps what it has, read-only. geumul
  itself keeps working; changes made meanwhile show when it's back.
```

**Who can touch my projects?** Whoever can reach your geumul: you, agents on
this machine, and agents on machines you've linked. geumul can't see the link
itself, only what comes through it, so it shows who *has* reached in (every
change is signed with the agent and the machine it came from) rather than
pretending to list who *could*. The honest sentence in Settings is: "Anyone on
the machines you've linked can reach this geumul while the link is up."

**Rooms and projects, decided as proposed:** a room holds any number of
projects; a project has one home room (or none). The home room is where new
messages go and where "What should we make?" files its tasks. Talk about its
models in other rooms still shows next to them, tagged with the room it came
from. A project in no room lives under "This Mac" and works as SOLO does.

## Open questions

1. Does a project live in exactly one room? (The proposal says yes, with talk
   from other rooms still shown under its models.)
2. "This Mac" projects: should they offer an agent in your terminal (today's
   CLI flow), or nothing until they join a room?
3. Is Project Home's "Library / Scenes / Shots" still worth three views, or
   one models-and-scenes view beside the stream?
