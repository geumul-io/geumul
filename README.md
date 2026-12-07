# Geumul

A 3D pipeline for coding agents — and a live studio for the person working
alongside them.

3D tools assume a person at a viewport. Coding agents work in files and
terminals. **Geumul** bridges both: scenes are plain files an agent can read and
edit, each command does one step and prints the output path, assets are
versioned on disk with no database, and the local studio opens the same scene
live so you can orbit, inspect, and edit together.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/studio-dark.png">
    <source media="(prefers-color-scheme: light)" srcset="docs/screenshots/studio-light.png">
    <img alt="The geumul studio showing a 3D scene viewport, outliner, project list, and live edit log" src="docs/screenshots/studio-light.png" width="900">
  </picture>
</p>

More at [geumul-io.github.io](https://geumul-io.github.io/).

## Quickstart

Prebuilt standalone releases are available for **macOS (Apple silicon / arm64)**
and **Linux (x86\_64 and arm64)**. There are no Intel Mac or Windows installers
yet (to run from source, see [Contributing](#contributing)).

### 1. Install

```bash
curl -fsSL https://raw.githubusercontent.com/geumul-io/geumul/main/install.sh | bash
```

What this does:
- Downloads a self-contained release (bundled Python and the studio web app)
  into `~/.geumul`, verifies its SHA-256 checksum, and adds `~/.geumul/bin` to
  your shell `PATH`.
- Runs `geumul install`, which writes `~/.geumul/config.toml`, **asks before
  downloading Playwright's headless Chromium and FFmpeg (~130 MB download,
  ~290 MB on disk)** for `geumul render`, checks for an optional Blender install
  (`geumul install --blender` fetches Blender 4.5.17 LTS, ~360 MB), and **asks
  to link the agent skill** into `~/.claude/skills/geumul` when `~/.claude`
  exists.
- For non-interactive or agent installs, pass `--yes`:
  `curl -fsSL https://raw.githubusercontent.com/geumul-io/geumul/main/install.sh | bash -s -- --yes`

Open a new terminal (or run `export PATH="$HOME/.geumul/bin:$PATH"`), then check
that everything is ready:

```bash
geumul doctor
```

### 2. Add a model, render a picture, and open the studio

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
- `geumul new arm --from robot-arm.glb` creates `scenes/arm.scene.json`. (With
  no model handy, `geumul new demo` starts from a built-in clay box.)
- `geumul render arm` renders the scene with the studio's own Three.js renderer
  in headless Chromium and prints the PNG path (e.g.
  `.geumul/renders/arm.iso.png`) to stdout, ready for an agent or viewer to
  open. The first render starts the headless browser in the background; later
  renders reuse it.
- `geumul app` starts the local studio server (or reuses the background server
  `geumul render` just started) and prints `http://127.0.0.1:5180/`. Run in a
  project, it also adds that project to the studio's project list. Open the
  address in a browser to see `my-3d` with its versioned asset in **Library**
  and the live `arm` scene in the studio.
- Other commands work in any project without adding it to the list, so a
  scratch copy doesn't pile up there. `geumul project add` adds one,
  `geumul project ls` lists them and `geumul project rm <name>` takes one off.
  A project whose folder is gone isn't shown; `geumul project rm --gone` clears
  them. `geumul find <name>` says which project a scene or asset is in, and
  where its file is.
- A project's page notices scenes in another checkout of its repository (an
  agent's git worktree, say) and offers to add it. In the studio, click a
  scene's name in the title bar for its full path, to copy it or show it in
  the file manager.

### Updating and uninstalling

```bash
geumul update            # download and verify the latest release (--rollback restores the previous one)
geumul uninstall         # remove geumul; ~/.geumul/config.toml and every project's .geumul/ stay
geumul uninstall --purge # also remove ~/.geumul/config.toml and projects.json
```

## What v0.1.0 does (and doesn't do yet)

**Included in v0.1.0:**
- **Plain-file scenes** (`<name>.scene.json`) edited with `geumul set`, a text
  editor, or the studio's properties panel, with live reload and a shared change
  log.
- **Headless render and text inspect** (`geumul render`, `geumul inspect`) using
  the same Three.js scene code as the studio: single views, light+dark contact
  sheets, variant lineups, turntables, and structural summaries of scenes and
  `.glb`/`.gltf` models.
- **File-based asset versioning** (`geumul add`, `assets`, `versions`,
  `restore`, `tag`, `mv`, `rm`, `gc`) stored in `.geumul/assets.jsonl` and
  `.geumul/objects/` with no database.
- **Local web studio** (`geumul app`) with project home, asset library, 3D model
  viewer (including glTF animation playback), and live scene studio.
- **Coding-agent skill** bundled in each release and linked by `geumul install`.

**Not in v0.1.0 yet:**
- **Blender integration is not wired yet.** `geumul install --blender` can
  detect or download Blender and record `tools.blender`, and `geumul doctor`
  checks for it, but rendering currently runs through the studio's Three.js
  renderer in headless Chromium.
- **Intel Mac (`darwin-x64`) and Windows releases** are not built yet.

## Using Geumul

### Scenes

A scene is a `<name>.scene.json` file anywhere in the project: JSON with
comments describing objects (from a `.glb`/`.gltf` or a primitive), glTF PBR
materials, lights, environment, camera, and look.
[`scenes/example.scene.json`](scenes/example.scene.json) shows every field, and
[`scenes/logo.scene.json`](scenes/logo.scene.json) is Geumul's own logo.

```bash
geumul new shelf --from assets/shelf.glb      # scenes/shelf.scene.json
geumul set shelf lights.key.intensity=5 'objects.net.at.1=44cm'
geumul changes shelf --since 10m              # who changed what, in words
```

`geumul set` changes only the values it names, preserving comments and layout,
and rejects invalid edits with one line per problem. Keys with dots or spaces go
in brackets: `materials["wire.red"].roughness=0.3`.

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

Open a scene in the studio at `/studio/<project>/<scene>` and it stays live. The
server watches the scene file and every asset it references: any save (from
`geumul set`, an agent's editor, or by hand) updates the viewport within a frame
or two, and the camera and selection don't move. A broken edit leaves the
last good scene on screen with the error overlaid. Edits in the studio's
properties panel write back to the same file, and every change is logged in
`.geumul/studio/<scene>.log.jsonl` with who made it (the user or an agent).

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

### Render and inspect

An agent can verify its work from the command line — one line in, a file path or
summary out:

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
geumul render "↳ geumul:shop/7k2p9qxm@3fa9c1d2 · view from 1.2,0.9,2 to 0,0.4,0 at 45°"
                                          # what a message's sender saw: that version, from that camera
geumul ref "↳ geumul:shop/7k2p9qxm@3fa9c1d2 · …"   # what a message's link names: the asset, its version and who made it
geumul inspect arm                        # the scene as text: warnings, objects, sizes, materials, lights
geumul inspect robot-arm.glb              # a model, the same way
geumul inspect arm.urdf                   # a robot (URDF or MuJoCo .xml): joints, limits, end links at rest
```

Renders are produced by the studio's own scene code in a headless Chromium that
the Geumul server holds open, so the agent's PNG and the interactive viewport match
pixel for pixel. If no server is running, `geumul render` starts one in the
background and stops it after 15 quiet minutes. If another version of Geumul is
already listening on port `5180`, `geumul render` leaves it alone and uses a
private background server on a free port.

The first render pays for browser startup (the stderr timing line says `cold` or
`warm`). Working renders include a floor grid, axis triad, scale bar, and
caption; `--clean` leaves them out. Background colors are composited after tone
mapping so hex colors come out exact.

`geumul doctor` checks that headless Chromium can launch. If you skipped the
download during setup, run `geumul install` later or set `GEUMUL_CHROMIUM` to an
existing Chromium binary.

### Assets and versions

Every asset a person or agent produces can be tracked with full version history
in plain files — no database required:

```bash
geumul add models/ 'textures/*.png' --tag chair --note "first pass"   # asset files only; --all for every file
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
- **Metadata.** Keys and values on each version (`license`, `source`,
  `author`, `style`, `tool`, `inputs`, `prompt`, or any other), set with
  `geumul meta` or `geumul add --meta key=value`. A new version starts with its
  parent's. `geumul add --thread <task>` records the Mycelium task a version was
  made in.
- **The bytes.** Each version is stored once by SHA-256 in `.geumul/objects/`
  and fsynced before the log line is written, so a crash never leaves a dangling
  reference (`geumul gc` cleans up unreferenced objects).
- **What `add` picks up.** From a folder or glob, only 3D models (`glb`, `gltf`
  and `.bin`, `obj`, `fbx`, `stl`, `usdz`, `blend`), images/textures (`png`,
  `jpg`, `webp`, `gif`, `exr`, `hdr`, `tga`, `tiff`, `ktx2`), and video (`mp4`,
  `mov`, `webm`). Build scripts and notes alongside them are skipped with a
  count on stderr; `--all` includes them. A file named directly is always added.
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
  `look`). Change it from the viewer's rail (Lighting), or with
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
`<project>/.geumul/config.toml` (project — committed to git, overrides user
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
