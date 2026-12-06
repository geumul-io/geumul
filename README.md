<p align="center">
  <img alt="geumul (그물): 그 as patchwork cloth, 물 as a wireframe mesh, over a net" src="assets/logo/geumul-banner.png" width="800">
</p>

# geumul

A 3D pipeline for coding agents: build a model, light it, render it, and
export it, all from the command line.

Blender and its peers are built for a person at a viewport. An agent works in
text. It needs to describe a scene, change one thing, render it again, and
look at the picture to decide what to do next. geumul is that loop: scenes
are files an agent can read and edit, each command does one step, and every
render comes back as a file path the agent can open and look at.

It is the 3D companion to [shotkit](https://github.com/juliarvalenti/shotkit),
which takes screenshots and short videos for agents. geumul works the same
way: one line in, a file out, ready to read back.

## Status

Early. The app runs, and opens scene files live: an agent edits the file, and
the studio shows the change. An agent can render a scene and read it as text,
and keep every version of a project's assets.
geumul doesn't talk to Blender yet.

```bash
npm install
npm run build        # the web app, into dist/web
npx geumul app       # prints http://127.0.0.1:5180/
npx geumul doctor    # what geumul needs, and whether it's here
```

There is one geumul server per user, at `127.0.0.1:5180`. `geumul app` opens
it, or prints the URL of the one already running. Any geumul command run in a
project registers that project in `~/.geumul/projects.json`, and the app's
Home lists them.

### Scenes

A scene is a `<name>.scene.json` file anywhere in the project: JSON with
comments, in the format of the v0 design (objects from a
GLB or a primitive, glTF's PBR materials and lights, the camera, the look).
[`scenes/example.scene.json`](scenes/example.scene.json) shows every part, and
[`scenes/logo.scene.json`](scenes/logo.scene.json) shows geumul's own logo.

```bash
npx geumul new shelf --from assets/shelf.glb      # scenes/shelf.scene.json
npx geumul set shelf lights.key.intensity=5 'objects.net.at.1=44cm'
npx geumul changes shelf --since 10m              # who changed what, in words
```

`set` changes only the values it names, keeping the file's comments and
layout, and refuses a value that would break the scene, with one line per
problem. A name with a dot or space in it goes in brackets:
`materials["wire.red"].roughness=0.3`.

Open a scene in the studio, at `/studio/<project>/<scene>`, and it stays live.
The server watches the scene file and every file it names. Any save (by `set`,
an agent's editor, or by hand) shows within a frame or two, and the camera
and selection stay put. A file that doesn't read leaves the last good scene on
screen with the error over it. Edits in the studio's properties panel are
written to the same file. Every change is logged in
`.geumul/studio/<scene>.log.jsonl`, as Julia's or the agent's, and shown in
words in the studio's log.

### Seeing it: render and inspect

An agent sees what it built without Julia, one line in and a path out:

```bash
npx geumul render logo                       # from the scene's camera: .geumul/renders/logo.az20el12.png
npx geumul render logo --sheet               # front, right, top and iso, light and dark, one scale
npx geumul render logo --view front --view 30,20 --clean --background transparent --size 1024
npx geumul render logo --variants            # every variant side by side, then one PNG each
npx geumul render logo --turntable 8 --swing 35 --gif
npx geumul render logo --camera studio       # from where Julia has the studio's camera now
npx geumul inspect logo                      # the scene as text: warnings, objects, sizes, materials, lights
npx geumul inspect parts/chair.glb           # a model, the same way
```

A render comes from the studio's own scene code, run in a headless Chromium
that the geumul server keeps open. The agent's PNG and Julia's viewport
are drawn by the same code. If no server is running, `render` starts one in
the background, and it stops after 15 quiet minutes. If the server on the port
runs other code (Julia's `geumul app` from another worktree, say), `render`
leaves it alone and uses a private server on a free port, and says so. The first render pays for
the browser to start; the timing line says `cold` or `warm`. A working
render carries the floor grid, an axis triad, a scale bar and a caption;
`--clean` leaves them out. A background colour is laid under the picture
after tone mapping, so it comes out exactly as given.

`geumul doctor` checks for the browser. Without one:
`npx playwright install chromium-headless-shell`, or point `GEUMUL_CHROMIUM` at
a Chromium.

### Assets and versions

Every file an agent or Julia makes can be kept, with all its versions, in plain
files: no database.

```bash
npx geumul add models/ 'textures/*.png' --tag chair --note "first pass"   # asset files only; --all for every file
npx geumul assets chair --format glb           # id, version, path, size, clips, tags, "changed on disk"
npx geumul assets walk --animated              # models with clips; the query matches clip names too
npx geumul versions models/chair.glb           # v1, v2, … who, when, and the note
npx geumul ref models/chair.glb --version      # geumul:7k2p9qxm@v2, the token for a Mycelium message
npx geumul restore models/chair.glb v1         # v1's bytes back, recorded as v3
npx geumul tag models/chair.glb hero           # and untag
npx geumul mv models/chair.glb models/old/     # its history goes with it
npx geumul rm models/chair.glb                 # stops tracking it; the file and its versions stay
npx geumul rm models/chair.glb --delete        # deletes the file too; its versions still stay
npx geumul gc                                  # deletes stored bytes no version names
```

- **The log.** `.geumul/assets.jsonl` records events about an asset:
  `add`, `version`, `tag`, `untag`, `rename`, `move` and `remove`. Each line
  says when it happened and who did it: `agent:<name>` from `GEUMUL_AGENT` or
  Mycelium's agent handle, else the person, `[user] name` in the config. An asset is a stable, opaque id
  (`a_7k2p9qxm`: 8 random Crockford base32 characters, never from the file
  name), so renaming a file keeps its history. Any command takes the path, the
  id or the token, `geumul:7k2p9qxm` or `geumul:7k2p9qxm@v3`. Lines are only ever
  appended. A restore is a new version, never a rewrite.
- **The bytes.** Each version is stored once, by its sha256, in
  `.geumul/objects/`. An object is written and fsynced before the line that
  names it, so a crash can leave bytes that no line names (`gc` sweeps
  those), but never a line naming bytes that aren't there.
- **What `add` takes.** From a folder or a glob, only asset files: models
  (glb, gltf and its .bin, obj, fbx, stl, usdz, blend), images and textures
  (png, jpg, webp, gif, exr, hdr, tga, tiff, ktx2) and video (mp4, mov, webm).
  The build scripts and notes next to them are skipped, with a count on
  stderr; `--all` takes them too. A file named outright is always added.
- **`rm` keeps the file.** It stops tracking the asset; the working file stays
  where it is, and its history stays readable (adding the path again
  continues it). `--delete` removes the file as well, and won't delete changes
  no version holds without `--force`.
- **Changes outside geumul.** A file changed outside geumul shows as *changed
  on disk* until `geumul add` records it. Nothing is versioned by itself.
- **One writer.** The geumul server writes the log and the objects; the CLI
  sends it its writes, as `render` does. When no server can run, the CLI
  writes itself under `.geumul/assets.lock`. Scene edits from `geumul set`
  follow the same rule, through `.geumul/scenes.lock`.
- **Git.** `.geumul/.gitignore` keeps the bytes, thumbnails and caches out of
  git. A clone has the log, but not the bytes of old versions;
  `geumul versions` says "bytes not on this machine" for those. (This repo's
  own `.gitignore` leaves out all of `.geumul/`.)

The app reads the same data over the API:
- `/api/projects/<project>/assets`: each asset with its disk status, model
  stats and a WebP thumbnail URL. Thumbnails are rendered when first asked
  for, and cached by hash.
- `…/assets/<id>/versions`: one asset's versions.
- `…/assets/<id>/v/<n>`: a version's bytes.

A page that sends `{ type: "watch-assets" }` on the live socket hears about
each change, including lines another process appended.

### Settings

In TOML, as Mycelium keeps them. There are two files: `~/.geumul/config.toml`
(yours) and `<project>/.geumul/config.toml` (the project's, which is committed
and wins). A setting that neither file gives takes its default.

```bash
npx geumul config --sources                    # every setting, and where each came from
npx geumul config set user.name julia          # yours; --scope project for the project's
npx geumul config get server.public_url
```

| Setting | Default | What it does |
|---|---|---|
| `[user] name` | your login name | who you are in the asset log |
| `[server] public_url` | `http://127.0.0.1:5180` | the base for links (`geumul ref --url`) |
| `[tools] blender` | the newest Blender found | the Blender geumul uses; `geumul install` records it |
| `[update] check` | `true` | a line on stderr, at most once a day, when a newer release is out |
| `[update] channel` | `stable` | which releases `geumul update` follows (`nightly` comes later) |
| `[mycelium] enabled`, `cli`, `room`, `backlinks` | | read and checked, not used yet |

### Installing, updating, uninstalling

Releases are a tarball per platform (linux-x64, linux-arm64, darwin-arm64),
each with its own Node, so nothing else needs installing first.

```bash
curl -fsSL https://raw.githubusercontent.com/geumul-io/geumul/main/install.sh | bash
geumul install       # (install.sh runs it) settings, the headless Chromium, Blender, the agent skill
geumul update        # the newest release; --check, --version X, --rollback
geumul uninstall     # keeps ~/.geumul's settings and projects, and every project's .geumul/
```

- **Where it goes:** everything is in `~/.geumul`: `versions/<v>/`, `current`
  (a link to the version in use) and `bin/geumul`, which goes on PATH through
  one line in `~/.bashrc` or `~/.zshrc`, marked `# geumul`.
- **Checks:** install.sh and `geumul update` check every download against the
  release's `checksums.txt`, and try the new version before switching to it.
  Running install.sh again is an upgrade.
- **What `geumul install` does:**
  - It asks before downloading Chromium (about 100 MB) and before linking the
    skill into `~/.claude/skills/geumul`. `--yes` answers yes, for an agent.
  - It looks for Blender first. On Linux x64, `--blender` downloads the 4.5 LTS
    (360 MB, checksum pinned) into `~/.geumul/tools/`. On a Mac it prints the
    download page instead.
- **The skill** links to `current`, so every update brings the new one.
- **`GEUMUL_NO_UPDATE_CHECK=1`** turns the daily notice off.

To try it all without publishing anything, run
`scripts/try-release.sh dist/release/geumul-linux-x64.tar.gz` after
`scripts/package.sh`. It serves the tarball as GitHub would, then runs
install.sh, `install`, `doctor`, a render, `update`, `--rollback` and
`uninstall` in a scratch HOME. A release is a tag: push `vX.Y.Z`, and
`release.yml` builds, tries and publishes it.

### Working on it

```bash
npm run lint         # tsc for the CLI and the web app, then eslint
npm test             # vitest: the CLI and server under node, the web app under jsdom
npm run dev          # the web app with hot reload (API calls need `geumul app` running)
```

Node 22.22 or newer. The CLI is TypeScript that Node runs as it is, so it has
no build step; only the web app is built.

## Licence

geumul is licensed under the Apache License 2.0; see [LICENSE](LICENSE).

The web app's shell and themes come from
[Mycelium](https://github.com/mycelium-io/mycelium), also Apache-2.0, and keep
their own copyright lines. [NOTICE](NOTICE) lists them.

## The name

Geumul (그물) is Korean for a net. A mesh is a net of points and edges, and
that is what this tool builds.
