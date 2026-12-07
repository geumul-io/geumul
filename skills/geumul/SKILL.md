---
name: geumul
description: Build, light, render and version 3D assets from the command line with geumul. Use when a task involves 3D models (GLB/glTF), scene files (*.scene.json), rendering a picture of a model or scene to look at, or versioning 3D assets, textures and other project files.
---

# geumul

geumul is a 3D pipeline for coding agents. Scenes are text files you edit;
each command does one step; every picture comes back as a file path you can
open and look at. The person you're working with watches the same scenes live in
the studio (`geumul app`), so your edits show up on their screen as you make
them.

## How every command talks

- **stdout is the result and nothing else**: a path, a link, or with
  `--json` one JSON object. Parse it; never parse stderr.
- **stderr** has one timing line, `[geumul] <command> · 42ms · …`, then
  `[geumul] warn: …` and `[geumul] note: …` lines. A failure is one
  `[geumul] error: …` line, last.
- **Exit codes:** 0 ok, 1 a check failed, 2 your input was wrong (read the
  error and fix the command), 3 the engine failed (a browser or the server).
- Every command takes `--json`. `--project <dir>` works on another project.

## The loop: change, render, look

```bash
geumul new shelf --from models/shelf.glb      # scenes/shelf.scene.json; prints its path
geumul set shelf lights.key.intensity=5 'objects.net.at.1=44cm'
geumul render shelf                           # a PNG from the scene's camera; prints its path
geumul render shelf --sheet                   # front, right, top, iso, light and dark, one scale
geumul render models/chair.glb --view iso     # a model on its own
geumul inspect shelf                          # the scene as text: warnings, objects, sizes, materials
geumul changes shelf --since 10m              # who changed what (you, or the person in the studio)
```

Open the PNG `render` prints and look at it before deciding what to change.
`set` leaves the file's comments in place and refuses a value that would break the
scene, with one error line per problem. `geumul render --help` lists every
render option (`--variants`, `--turntable`, `--camera studio` for the studio's
current view, `--clean`, `--size`).

## Assets and versions

Files in the project can be saved with every version, in plain files under
`.geumul/` (no database):

```bash
geumul add models/ 'textures/*.png' --tag chair --note "first pass"
geumul assets chair --format glb --animated   # id, version, path, size, clips, tags, "changed on disk"
geumul versions models/chair.glb              # v1, v2, … who, when, the note
geumul restore models/chair.glb v1            # v1's bytes back, recorded as a new version
geumul tag models/chair.glb hero              # and untag; the history stays through mv and rm
```

A file changed on disk shows as *changed on disk* until `geumul add` records
it. Nothing is versioned by itself.

## Naming an asset in a message

Every asset has an opaque id, `a_7k2p9qxm`. Its **link** names it in its
project, `geumul:shelf/7k2p9qxm`, or `geumul:shelf/7k2p9qxm@v3` for one version;
a scene's is `geumul:shelf/scene/desk`. Older messages say `geumul:7k2p9qxm`,
without the project. Put the link in a message or note (including Mycelium)
when you mean that asset, so the link survives renames:

```bash
geumul ref models/chair.glb --version         # geumul:shelf/7k2p9qxm@v2
```

Any command that names an asset takes its path, its id or its link, in either form.

A message sent from the app ends with a line saying what the person was looking at:
the link, the scene's change number, what was selected, then the camera and
the point they clicked. `change 12` means the scene had 12 changes then; see
what changed since with `geumul changes desk --after 12`.

## Working on someone else's geumul

A person can let you work on their project, live in their studio, over a
link: an SSH forward they run that puts their geumul on your machine's
127.0.0.1 (`ssh -N -R 5180:127.0.0.1:5180 <your-machine>`). There's no key.
Add it once, then put `--remote <name>` before a command:

```bash
geumul remote add julia http://127.0.0.1:5180 --project logo   # checks it answers, lists their projects
geumul remote ls julia                                         # their projects and scenes
geumul remote show julia showroom                              # read a scene file before you set
geumul --remote julia set showroom lights.key.intensity=4
geumul --remote julia add models/chair.glb                     # uploads it, at the same path there
geumul --remote julia render showroom                          # renders there; the PNG lands here
```

`set`, `new`, `add`, `render`, `changes`, `assets` and `versions` run there.
Nothing else does, by design. Every change is signed with your name
(GEUMUL_AGENT, or your Mycelium handle), so they see who made it. Without
`--remote`, geumul never uses theirs, even though it's on your 127.0.0.1.

## Setup and health

```bash
geumul doctor                                 # what geumul needs, and whether it's here
geumul config --sources                       # settings, and where each came from
geumul update                                 # a newer release, verified; --rollback undoes it
```

If a render fails with "no browser", run `geumul install --yes`, which fetches
the headless Chromium geumul renders with.
