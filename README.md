# Geumul

<div align="center">
  <img src="assets/logo/geumul-banner.png" alt="Geumul" width="800" />
</div>

<p align="center">
  <a href="https://github.com/geumul-io/geumul/actions/workflows/ci.yml?branch=main"><img src="https://img.shields.io/github/actions/workflow/status/geumul-io/geumul/ci.yml?branch=main&style=for-the-badge" alt="CI status"></a>
  <a href="https://github.com/geumul-io/geumul/releases"><img src="https://img.shields.io/github/v/release/geumul-io/geumul?include_prereleases&style=for-the-badge" alt="GitHub release"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-Apache%202.0-blue.svg?style=for-the-badge" alt="Apache 2.0 License"></a>
  <img src="https://img.shields.io/badge/Python-3.12-blue?logo=python&logoColor=white&style=for-the-badge" alt="Python 3.12">
  <a href="https://geumul-io.github.io/"><img src="https://img.shields.io/badge/Site-geumul--io.github.io-096a7b?style=for-the-badge" alt="Geumul site"></a>
</p>

<div align="center">
  <em>A 3D pipeline for coding agents on open formats, with a live studio for the person working alongside them.</em>
</div>

> **Experimental.** Geumul is early and changes quickly. Expect rough edges
> and breaking changes.

---

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/studio-dark.png">
    <source media="(prefers-color-scheme: light)" srcset="docs/screenshots/studio-light.png">
    <img alt="The Geumul studio showing a 3D scene viewport, outliner, History tab, and live thread panel" src="docs/screenshots/studio-light.png" width="860">
  </picture>
</p>

<div align="center">
  <em>describe in text → render → inspect → edit live in the studio.</em>
</div>

---

## What Geumul Does

3D tools assume a person at a viewport. Coding agents work in files and
terminals. **Geumul** bridges both: scenes are OpenUSD text files
(`.scene.usda`) an agent can read and edit, models stay in open formats (GLB,
glTF, USD, STL, OBJ, URDF, MJCF, plus FBX with Blender), each command does one
step and answers in one JSON object with the output path, assets and scenes are versioned on disk with no
database, and the local studio opens the same stage live so you can orbit,
inspect, and edit together.

- **OpenUSD scenes** (`scenes/<name>.scene.usda` + `scenes/<name>/base.usda`)
  composed with Pixar's `usd-core` (bundled on every platform, with no flag or
  extra). Edit with `geumul set`, a text editor, another USD tool, or the
  studio's properties panel, with live reload, version history, and restore.
- **Open and export scenes** (`geumul open <file.usd>`,
  `geumul export <scene> --format glb|usdz|usd`, `geumul convert <scene>`). Open
  stages from Blender, Omniverse, or other USD tools without modifying their
  files, and export whole scenes as GLB (no Blender needed), USDZ, or one
  flattened USD layer with groups, ids, and `meta` intact.
- **Shots and live feeds** (`geumul shot`, `geumul feed`, `geumul runs`):
  keyframe camera moves, lights, objects, and materials over time as USD time
  samples, render key sheets or MP4/GIF, or stream live transforms and robot
  joints from a simulation.
- **Layouts** (`geumul layout`, `face`, `snap`, `align`, `distribute`): place
  copies of one thing in rows, an arc, a grid, along a path, or scattered with
  a seed, from a rule the scene holds under `layouts`: spacing and aisles in
  real units, each copy turned toward what it faces and named by row and seat
  (`chair-F12`). A copy that would hit something (a pillar, a wall) is skipped
  and named. Placing again writes only what differs. `geumul face` turns
  objects toward something, `geumul snap` sets them down on what's under them,
  `geumul align` lines them up by their edges or middles, and `geumul
  distribute` spaces them evenly.
- **Headless render and text inspect** (`geumul render`, `geumul inspect`) using
  the same Three.js scene code as the studio: single views, light+dark contact
  sheets, variant lineups, turntables, shots, message-id lookup
  (`geumul render <message id>` / `geumul ref <message id>`), and structural
  summaries of scenes, models, and robots (URDF and MuJoCo MJCF).
- **File-based versioning and real folders** (`geumul add`, `assets`,
  `versions`, `restore`, `tag`, `mv`, `mv --undo`, `rm`, `gc`, `sync`, `find`)
  stored in `.geumul/assets.jsonl` and `.geumul/objects/` with no database, plus
  folder management and Undo in the Library.
- **Models from a script** (`geumul make`): write a
  [sculta](https://github.com/wrong-nebula/sculta) script, and make runs it,
  adds the script and the model it made as versions, and can put the model in
  a scene (`geumul install --sculta` fetches sculta, about 4 MB).
- **Optional Blender toolkit** (`geumul toolkit`, `geumul export`): convert,
  clean, and decimate meshes, export models as GLB/USDZ/STL, package GLB scenes
  as `.usdz` or `.usd`, and show FBX models (`geumul install --blender`).
- **Local studio app** (`geumul app` or the desktop app) with project home,
  asset library with real project folders, 3D model viewer (including glTF
  animation playback and per-model lighting), live scene studio with History and
  Shots, and optional [Mycelium](https://github.com/mycelium-io/mycelium) thread
  panel with `mycelium-context` chips.
- **Coding-agent skill** bundled in each release and linked by `geumul install`.

More at [geumul-io.github.io](https://geumul-io.github.io/).

## Quick Start

### Desktop app

Download it and open the studio directly:

- **[Mac](https://github.com/geumul-io/geumul/releases/latest/download/geumul-macos-arm64.dmg)**
  (Apple silicon). Drag it into Applications and open it.
- **[Linux AppImage](https://github.com/geumul-io/geumul/releases/latest/download/geumul-linux-x86_64.AppImage)**
  (x86-64, preview). Make it executable and run it.

There are no Intel Mac (`darwin-x64`) or Windows installers yet (to run from
source, see [Contributing](#contributing)).

### CLI install

Prebuilt standalone releases are available for **macOS (Apple silicon / arm64)**
and **Linux (x86\_64 and arm64)**:

```bash
curl -fsSL https://raw.githubusercontent.com/geumul-io/geumul/main/install.sh | bash
```

What this does:
- Downloads a self-contained release (bundled Python, Pixar's `usd-core`, and
  the studio web app) into `~/.geumul`, verifies its SHA-256 checksum, and adds
  `~/.geumul/bin` to your shell `PATH`.
- Runs `geumul install`, which writes `~/.geumul/config.toml`, **asks before
  downloading Playwright's headless Chromium and FFmpeg (~130 MB download,
  ~290 MB on disk)** for `geumul render` and `geumul export <scene> --format glb`,
  checks for an optional Blender install (`geumul install --blender` fetches
  Blender 4.5.17 LTS, ~360 MB, used for `geumul toolkit`, model `geumul export`,
  scene USD/USDZ packaging, and showing FBX models) and for sculta
  (`geumul install --sculta` fetches its own release, ~4 MB, for `geumul make`),
  and **asks to link the
  agent skill** into `~/.claude/skills/geumul` when `~/.claude` exists.
- For non-interactive or agent installs, pass `--yes`:
  `curl -fsSL https://raw.githubusercontent.com/geumul-io/geumul/main/install.sh | bash -s -- --yes`

Open a new terminal (or run `export PATH="$HOME/.geumul/bin:$PATH"`), then check
that everything is ready:

```bash
geumul doctor
```

### Add a model, render a picture, and open the studio

Start a project folder (a git repository, with no separate init step), grab
the sample robot arm model from this repo, render it, and launch the studio:

```bash
mkdir my-3d && cd my-3d && git init -q
curl -fsSLO https://raw.githubusercontent.com/geumul-io/geumul/main/assets/robot-arm/robot-arm.glb
geumul add robot-arm.glb --tag demo --note "first import"
geumul new arm --from robot-arm.glb
geumul set arm lights.key.intensity=4.5
geumul render arm
geumul app
```

- `geumul add` records `robot-arm.glb` in `.geumul/assets.jsonl` and stores its
  bytes in `.geumul/objects/`.
- `geumul new arm --from robot-arm.glb` creates `scenes/arm.scene.usda` and
  `scenes/arm/base.usda`. (With no model handy, `geumul new demo` starts from a
  built-in clay box.)
- `geumul render arm` renders the scene with the studio's own Three.js renderer
  in headless Chromium and answers with the PNG's path (`result.paths`, e.g.
  `.geumul/renders/arm.iso.png`), ready for an agent or viewer to open. The first render starts the headless browser in the background; later
  renders reuse it.
- `geumul app` starts the local studio server (or reuses the background server
  `geumul render` just started) and answers with its address (`result.url`,
  `http://127.0.0.1:5180/`). Run in a
  project, it also adds that project to the studio's project list. Open the
  address in a browser to see `my-3d` with its versioned asset in **Library**
  and the live `arm` scene in the studio.
- Other commands work in any project without adding it to the list, so a
  scratch copy doesn't pile up there. `geumul project add` adds one,
  `geumul project ls` lists them and `geumul project rm <name>` takes one off.
  A project whose folder is gone isn't shown; `geumul project rm --gone` clears
  them. `geumul find <words>` says which project a scene or asset is in, and
  where its file is. A model is found by what it is as well as its name, tags
  and metadata (`geumul find seat` finds chairs), and says its size and how many
  scenes use it. `--online` adds Poly Haven's models (CC0, no account) that match,
  and `geumul find --get polyhaven:<id>` brings one in: one GLB in `models/`,
  its license and source written in the file, added and then normalized.
- A project's page notices scenes in another checkout of its repository (an
  agent's git worktree, say) and offers to add it. In the studio, click a
  scene's name in the title bar for its full path, to copy it or show it in
  the file manager.

### Updating and uninstalling

```bash
geumul update            # download and verify the latest release (--rollback restores the previous one)
geumul uninstall         # remove geumul; ~/.geumul/config.toml and every project's .geumul/ are not removed
geumul uninstall --purge # also remove ~/.geumul/config.toml and projects.json
```

## Using Geumul

### Scenes

A scene is an OpenUSD stage written as two text files:
`scenes/<name>.scene.usda` (the entry layer for `variant` and `shot` variant
sets) referencing `scenes/<name>/base.usda` (the base stage with objects,
`UsdPreviewSurface` materials, lights, environment, and camera). `usd-core` is
always installed, with no extra or environment flag.
[`scenes/example.scene.json`](scenes/example.scene.json) and
[`scenes/logo.scene.json`](scenes/logo.scene.json) show the legacy JSONC schema
for reference.

```bash
geumul new shelf --from assets/shelf.glb      # scenes/shelf.scene.usda + scenes/shelf/base.usda
geumul set shelf lights.key.intensity=5 'objects.net.at.1=44cm' --note "brighter key"
geumul fit shelf 'chair-*' --height 90cm      # give things a size: sets their scale, keeps proportions
geumul fit models/chair.glb --height 90cm     # or the model itself, in its file: every scene using it
geumul fit shelf 'chair-*' --like chair       # the usual size of a chair, as geumul test judges it
geumul fit shelf sofa --seat 45cm             # or its seat at 45 cm (--tabletop for a table's top)
geumul changes shelf --since 10m              # who changed what, in words
geumul versions shelf                         # scene versions (v1, v2, …), who, when, note
geumul render shelf@v2                        # draw the scene as it was after v2
geumul restore shelf v2                       # restore v2 as a new version
geumul open models/kitchen.usda               # wrap an external USD stage in scenes/kitchen.scene.usda
geumul export shelf --format glb              # export a whole scene as GLB, USDZ, or USD
geumul convert legacy                         # convert a 0.1.3 .scene.json on purpose
```

`geumul set` updates only the prims and values it names, and rejects invalid
edits with each problem in its error's `problems`. Keys with dots or spaces go in brackets:
`materials["wire.red"].roughness=0.3`. Because `usd-core` rewrites USD text
without comments, `#` comments in a `.scene.usda` file are not preserved on
save.

**Scene versions.** Every save is a version (`v1`, `v2`, …), and edits made
outside Geumul (in Blender, a text editor, or after a `git pull`) become a
version of their own the next time Geumul reads or writes the scene. Use
`geumul versions <scene>`, `geumul render <scene>@v2`, `geumul restore <scene> v2`,
or the **History** tab beside Properties in the studio to inspect and restore
earlier saves.

**Edits from other USD tools.** Transforms, lights, materials, camera `fov`,
environment settings, and shot keyframes edited in another USD tool read back
into Geumul automatically. Camera or spot light `target` and directional light
`direction` stay as written, since USD stores them as rotations.

**Opening external USD stages.** `geumul open <file.usd>` (`.usd`, `.usda`,
`.usdc`, or `.usdz`) writes `scenes/<name>.scene.usda` and leaves the source
file untouched. It references the file as a `Model` prim (standing Z-up to Y-up
and scaling to meters), switches off the source's lights and cameras in Geumul's
layer so the stage is lit once, and brings its lights, camera, and HDRI into the
scene so `geumul set` can adjust them. Opened stages show in the studio without
Blender (`usd-core` flattens them for Three.js) and reload live when referenced
files or textures change. **Known limit:** an opened USD file is one object in
the scene; its meshes are not separate objects you can `set`.

**Shapes.** USD has no torus primitive, so a torus is written as a 24×64 mesh
other tools draw, and still reads back as a torus even if another tool drops
Geumul's attributes. `geumul export` and the viewer tessellate primitive shapes
(`Cube`, `Sphere`, `Cylinder`, `Cone`, `Capsule`, `Plane`) with the studio's
segments so external USD prims look as smooth as Geumul's own and
`geumul inspect` counts their triangles at that detail.

**0.1.3 `.scene.json` scenes in 0.1.4.** Existing JSON scenes are still read in
0.1.4. Read-only actions (opening in the studio, `inspect`, `changes`, `shot`
reads, `render`) never write a file. The first change (`set`, a studio edit, a
`shot` write, or undo) writes the change to a new `<name>.scene.usda`, verifies
that it reads back the same, moves the JSON (retaining its `//` comments, while
the USD file has none) to `.geumul/studio/<name>.scene.json`, and says so
once in the answer's `notes` (noting when git ignores `.geumul`). Scene change history and
links carry on by scene name. If the USD would not read back the same, nothing
is converted and the change goes into the JSON. `geumul mv` does not convert a
scene; `geumul convert <scene>` converts explicitly on demand.

An object can also be a robot, from a URDF or a MuJoCo model (MJCF, a `.xml`), posed by its joints:

```jsonc
"arm": {
  "source": "arm_description/urdf/arm.urdf",
  "joints": { "shoulder": 40, "elbow": "0.4rad", "slide": "5cm" } // degrees (or rad); lengths
}
```

`geumul inspect arm.urdf` (or `ur5e.xml`) lists its joints, their limits and
where its end links are; `geumul inspect <scene>` gives them for the pose. A
value past a joint's limit is an error, like any other. Link meshes (STL, OBJ,
DAE, glTF) are found from the model's folder, through `package://` or
`<compiler meshdir>`, inside the project only.

An object can carry its own data in `meta`, such as an id in another system, a
SKU or a note. Geumul reads it without a warning and changes nothing in it:

```jsonc
"desk": {
  "build": { "primitive": "box" },
  "meta": { "sku": "T-100", "erp": { "id": "A-7731" }, "sizes": [120, 140] }
}
```

In a USD scene, `meta` is the object prim's own `customData`, every key but
`geumul`, so any USD tool reads it, and a key authored there in usdview or
Omniverse is `meta` to Geumul and stays after Geumul saves the scene. A value is
text, a number, true or false, an object of those, or a list of only text or
only numbers: what `customData` holds. In a GLB export, `meta` goes at the top
of the object node's `extras`. **Known limit:** Blender's USD importer reads
`userProperties:` attributes, not `customData`, so `meta` reaches Blender
through GLB `extras` rather than a USD file.

Open a scene in the studio at `/studio/<project>/<scene>` and it stays live. The
server watches the scene file and every asset it references: any save (from
`geumul set`, an agent's editor, or by hand) updates the viewport within a frame
or two, and the camera and selection don't move. A broken edit leaves the
last good scene on screen with the error overlaid. Edits in the studio's
properties panel write back to the same file, and every change is recorded in
`.geumul/studio/<scene>.log.jsonl` with who made it (the user or an agent).

### Exporting scenes and models

`geumul export` writes a whole scene as **GLB**, **USDZ**, or **USD** (default
output: beside the scene file; `--out` and `--force` override), or exports a
single model as GLB, USDZ, or STL:

```bash
geumul export shelf --format glb                      # one GLB from the studio scene, no Blender needed
geumul export shelf --format usdz                     # self-contained .usdz package (--usdz is a short form)
geumul export shelf --format usd                      # one flattened binary .usd layer + shelf_assets/ beside it
geumul export shelf --format usdz --shot push-in --variant dark   # bake a shot and/or select a variant (--shot for usdz/usd)
geumul export models/chair.glb --format stl --scale 1000          # single model as glb, usdz, or stl (via Blender)
```

- **GLB (`--format glb`), for Three.js, web apps, and game engines.** Exported
  directly from the studio's own Three.js scene so placement, primitive
  tessellation, and materials match the studio pixel for pixel. Needs **no
  Blender** for primitives, GLB/glTF models, or URDF/MJCF robots. Includes
  `KHR_lights_punctual` lights and the scene's camera; `--variant` selects a
  variant (a GLB is always a still, so `--shot` is refused).
- **USDZ (`--format usdz`, or `--usdz`), for Blender, Apple, and USD tools.**
  Packages the stage into one self-contained `<scene>.usdz` with matching camera
  framing, materials, lighting, bundled EXR environments, GLB models converted
  via Blender (cached per model version; models not yet `add`ed are packed too),
  and optional `--shot` baked to per-frame samples. Robots and non-GLB models
  are omitted with a warning.
- **USD (`--format usd`), for USD pipelines that want one plain layer.**
  Flattens the package into a single binary `<scene>.usd` layer with all models
  inlined (no sublayers, references, or payloads left). Because `.usd` cannot
  embed images, textures and the environment HDRI are written into
  `<name>_assets/` beside the file (the result lists them under `beside`).
  Supports `--shot` and `--variant`.
- **Groups, ids, and `meta`.** Scene groups export as named parent nodes (for
  example, `group: "Room / Table"` becomes `Room` › `Table` › the objects). In
  GLB, each object node is named by its scene id, `extras.geumul` holds
  `{ id, group?, source | build }` (lights carry `extras.geumul.id`), and the
  object's `meta` sits at the top of `extras`. In USD and USDZ, each object's
  `meta` is its prim's own `customData`.
- **What's left out of a GLB.** Hidden objects (`visible: false`, because glTF
  core has no visibility flag), the environment image (HDRI, because glTF has
  none), and any object whose source file failed to load are omitted, with one
  `not in it: …` warning each in the answer's `warnings`. Studio helpers (grid, light markers,
  shadow catcher) stay out automatically.
- **Three.js `GLTFLoader` node names.** Three.js's `GLTFLoader` sanitizes node
  names via `PropertyBinding.sanitizeNodeName` (turning `"Table top"` into
  `"Table_top"`). The GLB file itself stores the exact name, `GLTFLoader` puts
  the original in `userData.name`, and `extras.geumul.id` always holds the exact
  scene id. Blender preserves names as written.

### Drive a scene from a running program

A simulation can move a scene's objects without touching its file. It prints one
JSON frame a line, with `t` in seconds, `at` in the scene's units and `rot` in
degrees or as a quaternion `[x, y, z, w]`, all Y-up, and a robot's `joints` as
the scene gives them:

```bash
my-sim | geumul feed yard --stdin          # the open studio shows the objects move
geumul runs yard                           # each run is recorded in .geumul/feeds/, out of git
geumul render yard --at 12.5               # the newest run at 12.5 s, as the studio shows it
```

The studio replays a recorded run with a timeline. `geumul runs yard --rm <id>`
or `--all` removes runs; nothing removes them on its own.

### How geumul answers

Every command prints one JSON object on stdout: `ok`, the `command`, its
`result` (or an `error` with what went wrong, `says`, and what to do, `fix`),
`warnings`, `notes`, and how long it took in `ms`. Exit codes say the same: 0
ok, 1 a check failed, 2 the input was wrong, 3 the engine failed. stderr has
only a video render's progress; `--help` is text, and `--version` prints the bare version.

```json
{"ok": true, "command": "render", "result": {"paths": ["/…/my-3d/.geumul/renders/arm.iso.png"]}, "warnings": [], "notes": [], "ms": 942}
```

### Render and inspect

An agent can verify its work from the command line: one line in, one answer out:

```bash
geumul render arm                         # from the scene's camera: .geumul/renders/arm.iso.png
geumul render arm --sheet                 # front, right, top and iso, light and dark, one scale
geumul render arm --view front --view 30,20 --clean --background transparent --size 1024
geumul render arm --variants              # every variant side by side, then one PNG each
geumul render arm --turntable 8 --swing 35 --gif
geumul render arm --turntable 48 --video  # once round as an MP4, encoded in the browser: no ffmpeg needed
geumul render arm --camera studio         # from where the studio's camera is pointed right now
geumul render arm --shot push-in          # a shot's keys on one sheet: arm.push-in.keys.png
geumul render arm --shot push-in --at 2.5 # one frame of it, from the shot's camera
geumul render arm --shot push-in --video --draft   # the shot as an MP4, half size, added as a
                                          # version of renders/arm/push-in.mp4; --from 1 --to 3 for part of it
geumul render 28853885                    # what a message's sender saw (by its id, or its context block):
                                          # that version, from that camera
geumul ref 28853885                       # what a message names: the asset, its version and who made it
geumul inspect arm                        # the scene: warnings, objects, sizes, materials, lights
geumul inspect robot-arm.glb              # a model, the same way
geumul inspect arm.urdf                   # a robot (URDF or MuJoCo .xml): joints, limits, end links at rest
```

Renders are produced by the studio's own scene code in a headless Chromium that
the Geumul server holds open, so the agent's PNG and the interactive viewport match
pixel for pixel. If no server is running, `geumul render` starts one in the
background and stops it after 15 quiet minutes. If another version of Geumul is
already listening on port `5180`, `geumul render` leaves it alone and uses a
private background server on a free port.

The first render pays for browser startup (the result's `cold` is true for it). Working renders include a floor grid, axis triad, scale bar, and
caption; `--clean` leaves them out. Background colors are composited after tone
mapping so hex colors come out exact.

`geumul doctor` checks that headless Chromium can launch. If you skipped the
download during setup, run `geumul install` later or set `GEUMUL_CHROMIUM` to an
existing Chromium binary.

### Assets and versions

Every asset a person or agent produces can be tracked with full version history
in plain files, with no database required:

```bash
geumul add models/ 'textures/*.png' --tag chair --note "first pass"   # asset files only; --all for every file
geumul add models/stool.glb --normalize    # a model brought in: meters, bottom center, facing +Z; v1 is as it was
geumul assets chair --format glb           # id, version, path, size, clips, tags, "changed on disk"
geumul assets walk --animated              # models with animation clips; query matches clip names too
geumul versions models/chair.glb           # v1, v2, … who, when, the note, the thread it was made in
geumul meta models/chair.glb license=MIT   # metadata; a new version starts with its parent's
geumul sync                                # after a git pull: changed files become versions
geumul ref models/chair.glb --version      # geumul:shelf/7k2p9qxm@3fa9c1d2, a link that survives renames
geumul restore models/chair.glb v1         # v1's bytes back, recorded as a new version
geumul tag models/chair.glb hero           # add a tag (`geumul untag` removes it)
geumul mv models/chair.glb models/old/     # move a file; its versions move too
geumul mv models/props models/furniture/  # a folder, or several files; scenes naming them change too
geumul mv --undo                           # undo your last move (or `--undo <id>`), scenes and folders included
geumul rm models/chair.glb                 # stop tracking; the file and its versions stay
geumul rm models/chair.glb --delete        # delete the working file too; its versions still stay
geumul gc                                  # delete stored bytes that no version names
```

- **The log.** `.geumul/assets.jsonl` is an append-only event log (`add`,
  `version`, `meta`, `tag`, `untag`, `rename`, `move`, `remove`). A version is
  its bytes' SHA-256; v1, v2, v3 are labels counted by time, never written, so
  versions made on two branches never claim the same number. Each entry records who
  made it: `agent:<name>` from `GEUMUL_AGENT` (or `MYCELIUM_AGENT_HANDLE`),
  otherwise `[user] name` from settings. Every asset gets a stable opaque id
  (`a_7k2p9qxm`), so renaming or moving a file preserves its history. Commands
  accept a path, id, or link (`geumul:shelf/7k2p9qxm@3fa9c1d2`, or the older
  `geumul:7k2p9qxm` and `geumul:7k2p9qxm@v3`).
- **Folders and Undo.** Library shows your project's real folders (with
  `Folders`, `Move to…`, drag onto a folder, and create/rename/delete). Every
  move gets an id in `.geumul/moves.jsonl`; `geumul mv --undo` or the Library's
  **Undo** button moves the files and scene paths back as a new history entry,
  refusing if anything changed since.
- **Metadata.** Keys and values on each version (`license`, `source`,
  `author`, `style`, `tool`, `inputs`, `prompt`, or any other), set with
  `geumul meta` or `geumul add --meta key=value`. A new version starts with its
  parent's. `geumul add --thread <task>` records the Mycelium task a version was
  made in.
- **The bytes.** Each version is stored once by SHA-256 in `.geumul/objects/`
  and fsynced before the log line is written, so a crash never leaves a dangling
  object (`geumul gc` cleans up unreferenced objects).
- **What `add` picks up.** From a folder or glob, only 3D models and robots
  (`glb`, `gltf` and `.bin`, `usd`, `usda`, `usdc`, `usdz`, `stl`, `obj` and
  `.mtl`, `fbx`, `urdf`, `blend`), images/textures (`png`, `jpg`/`jpeg`, `webp`,
  `avif`, `gif`, `exr`, `hdr`, `tga`, `tif`/`tiff`, `ktx2`, `dds`), and video
  (`mp4`, `mov`, `webm`, `m4v`). Build scripts and notes alongside them are
  skipped with a count in the answer's `notes`; `--all` includes them. A file named directly
  is always added.
- **USD as a versioned asset (known limit).** A USD file saved as an asset
  version shows only what is inside that single file: if it references other
  `.usd` files or adjacent textures, the viewer cannot resolve them in a stored
  version without its folder. Self-contained `.usdz` files work as asset
  versions, and referenced `.usd` files used in a scene work because the scene
  reads them in place in the project.
- **Changes outside Geumul.** Files edited on disk show as *changed on disk*
  until `geumul add` records a new version. Nothing is versioned implicitly:
  after a `git pull`, `geumul sync` records every changed file at once, naming
  the commit it came from.
- **One writer.** The running Geumul server serializes writes to the log and
  object store; when no server is running, the CLI writes locally under
  `.geumul/assets.lock` (and `.geumul/scenes.lock` for `geumul set`).
- **Git.** `.geumul/.gitignore` leaves stored bytes, thumbnails, and caches out
  of git. A fresh clone has the version log: the newest version's bytes come
  from the working file, and older ones from git's history when they were ever
  committed. `geumul versions` says when a version's bytes can't be found (a
  version never committed, or a repository that stores models in Git LFS).
  Versions added on two branches can make git stop a merge on
  `.geumul/assets.jsonl`; `geumul sync` takes both sides.
- **Lighting.** A model on its own is lit the same way in the viewer, its
  thumbnail and `geumul render`: by the default, or by its own lighting in
  `.geumul/lighting/<asset id>.json` (a scene's `lights`, `environment` and
  `look`). Change it from the viewer's sidebar (Lighting), or with
  `geumul lighting models/chair.glb --set key.intensity=4`; `--reset` goes back
  to the default. Commit the file with the project. The environments built in
  are studio, overcast, sunset, warehouse and none; a `.hdr` or `.exr` in the
  project works by its path, in scenes too.

### Agent skill

`geumul install` links Geumul's skill file into `~/.claude/skills/geumul` so
Claude Code knows the scene format, render flags, and asset workflow out of the
box. For other coding agents, point them at
`~/.geumul/current/skills/geumul/SKILL.md` (or [`skills/geumul/SKILL.md`](skills/geumul/SKILL.md)
in this repository).

### Settings

Settings live in TOML in two files: `~/.geumul/config.toml` (user) and
`<project>/.geumul/config.toml` (project, committed to git, overriding user
settings).

```bash
geumul config --sources                    # every setting, and where each came from
geumul config set user.name alex           # user scope; --scope project for the project's config
geumul config get server.public_url
```

| Setting | Default | What it does |
|---|---|---|
| `[user] name` | your login name | who you are in the asset and studio logs |
| `[server] public_url` | `http://127.0.0.1:5180` | base URL for links (`geumul ref --url`) |
| `[tools] blender` | *(unset)* | path to a Blender binary (`geumul install` records one if found) |
| `[update] check`, `channel` | `true`, `"stable"` | daily release check notice; `stable` or `nightly` channel |
| `[mycelium] enabled`, `cli`, `room`, `backlinks` | `false`, `"mycelium"`, *(unset)*, `false` | optional [Mycelium](https://github.com/mycelium-io/mycelium) relay settings (`enabled` and `cli` power the thread panel; `room` and `backlinks` are reserved) |

## Contributing

Geumul's CLI and local server are Python (`geumul-cli/`) and the studio is a
React/Three.js web app (`web/`). A release bundles both into one folder.

Requirements for developing from a checkout: **Node 22.22+** (to build and test
the web app) and **[uv](https://docs.astral.sh/uv/)** (for Python, pytest, and
the parity suite).

```bash
npm ci && npm run build            # build the web app into dist/web
npm link                           # put bin/geumul on PATH
geumul doctor
```

Common development commands:

```bash
npm run lint                       # tsc and eslint for the web app and tests
npm test                           # vitest: web app (jsdom) and API contract against the server
(cd geumul-cli && uv run pytest)   # Python CLI and server test suite
uv run parity/run.py               # every command, route, and picture against parity/golden/
npm run dev                        # web app with hot reload (API calls need `geumul app` running)
npm run dev:mock                   # web app on a seeded mock backend (web/src/mocks), no server needed
npm run screenshots                # regenerate docs/screenshots/ (light and dark) from dev:mock
```

`npm run dev:mock` serves every studio state (a converged project, active agent
edits, a 2,400-asset library, and an empty workspace) with nothing else running;
see [`web/src/mocks/README.md`](web/src/mocks/README.md). `schema/openapi.json`
defines the HTTP API, `test/api-contract.test.ts` holds both the mock and the
server to it, and `docs/screenshots/contact-sheet.png` combines every screenshot
into one sheet.

## License

Geumul is licensed under the Apache License 2.0; see [LICENSE](LICENSE).

The web app's shell and themes come from
[Mycelium](https://github.com/mycelium-io/mycelium), also Apache-2.0, and carry
their own copyright lines. [NOTICE](NOTICE) lists them.

## The name

Geumul (그물) is Korean for a net. A mesh is a net of points and edges, and that
is what this tool builds.
