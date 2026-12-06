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
the studio shows the change. An agent can render a scene, read it as text, and
ask Julia to pick between variants.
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
npx geumul render logo                       # from the scene's own camera: .geumul/renders/logo.az20el12.png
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

### Asking Julia: pick, inbox, feedback

An agent puts variants in front of Julia and waits for her choice, with no URL
pasted into chat:

```bash
npx geumul studio logo --ask "Four angles for the logo: pick one"   # puts it in her inbox; prints the URL
npx geumul feedback logo --wait                                     # returns when she answers
# logo · round 1 · PICKED WITH CHANGES C · Julia · 2026-12-06 15:02
# "C, but a touch lower, like D"
# not picked: A, B, D
npx geumul inbox                                                    # what's still waiting, across projects
npx geumul inbox --withdraw logo                                    # take an ask back
```

The ask is a file in the project, `.geumul/inbox/<id>.json`. A scene holds one
waiting ask at a time, so asking again replaces it. Julia sees it on Home with
the scene's thumbnail, and a dot marks the scene in the rail. **Open ▸** goes
to Pick mode, which shows each variant at 512 px and 64 px on light and dark,
with its `note`, all drawn by the same renderer as `geumul render`. She picks
one, picks one with changes (a note), or rejects them all (a note). She can
also open a variant in Edit, where her changes go into that variant.
`feedback` exits 0 with her answer, and 1 while there's none yet.
`scenes/logo.scene.json` has four variants to try it on.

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
