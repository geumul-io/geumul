<!--
SPDX-License-Identifier: Apache-2.0
Copyright 2026 Mycelium Contributors

From mycelium-frontend/src/mocks/README.md. Changed for geumul: Vite, not
Next; geumul's stories, routes and socket.
-->

# Fake-backend mode (`web/src/mocks`)

Render the **real UI** in every state — converged, in progress, under load,
empty — with **no geumul server, no projects on disk and no Blender**. One
command reaches any state, for design work and the screenshots.

## Run it

```bash
npm run dev:mock        # = GEUMUL_UI_MOCK=1 vite --config web/vite.config.ts
```

Then browse:

- `/library`, `/` — the machine **under load**: 104 projects, ~2,400 assets,
  some with up to 100 versions, a few with their bytes or their files gone,
  two projects whose folders are missing.
- `/p/furniture-studio` — a **converged** project: a lounge chair three people
  versioned (v3 tagged `hero`), a grand piano, an ikebana, a chest that was
  renamed, a footstool that was removed, renders of them, and two scenes
  (`showroom`, `chair-hero`) with their edit logs.
  `/view/furniture-studio?file=models/chair.glb` shows the Mycelium threads
  that mention the chair.
- `/p/windmill` — **in progress**: once it's open, a director plays
  @design's next steps on the windmill every few seconds (a version, a render,
  a scene edit, a post in the room), over the socket like the server's.
- `/p/showcase` — every sample model (assets/samples/), each with a render,
  and a `garden` and a `desk` scene of some of them.

Every model the stories show is a sample, built from its sculta script by
`npm run samples` (dev:mock runs it first). The busy machine's animated assets
are the only others: a robot arm and a ball, committed in
`web/public/mock/models/`, as no sample is animated.
- `/p/scratch` — a project registered a minute ago, **empty**.

`GEUMUL_UI_MOCK_WORLD=fresh` starts with **no project**, as a first launch:
Home's *Add a folder…* picks `~/Desktop/chair` (after `GEUMUL_UI_MOCK_PICK_MS`,
1200), *Try an example* copies the example. `GEUMUL_UI_MOCK_PICKER=cancel`
cancels the picker, `=off` is a machine without one.

`GEUMUL_UI_MOCK_DIRECTOR=off` holds the windmill where it starts (the
screenshots do); `GEUMUL_UI_MOCK_STEP_MS` sets the director's pace (6000).

`GEUMUL_UI_MOCK_THREAD_MS` makes each thread's messages that long in coming
(0 by default): a slow Mycelium, to see the thread panel switch mid-read.

## How it works

`vite-plugin.ts` is added to the dev server when `GEUMUL_UI_MOCK=1`:

- a middleware hands every `/api/*` request to `handleMock(req)`; a route it
  doesn't know returns `null` and falls through to the proxy, so to a real
  `geumul app` if one is running (`/api/render`, say) — it degrades, never
  hangs;
- an upgrade listener, ahead of the proxy's, answers `/api/live` with
  `socket.ts`: the hello, `watch`/`watch-assets`/`watch-room` and their frames.

Writes behave the way the server's do: an asset op (add, restore, tag, mv, rm,
gc) is appended to the project's log and pushed as an `assets` frame; a scene
edit (`POST …/set`) is applied, logged and pushed as `scene` and `log`; a post
to a Mycelium room is pushed on the room. Bytes (files, versions, objects,
stills, strips) are 302s to the samples in `web/public/mock/`. The store lives
for the dev server's life; restart it to start over.

Every answer carries `x-geumul-mock: 1`. `test/api-contract.test.ts` checks
the mock's answers and a real server's against `schema/openapi.json`, so the
two can't drift apart without a test failing; a route the server doesn't
have yet (activity, the Mycelium routes) is in the spec as
`x-geumul-status`, so its shape is agreed before it's built.

Files:

- `samples.ts` — the sample models and renders, with their real stats.
- `store.ts` — a project's asset log, folded the way the server folds it, and the ops.
- `fixtures.ts` — the stories: furniture studio, windmill, scratch, showcase, the busy machine.
- `mycelium.ts` — the rooms, their messages and the threads that mention an asset.
- `handlers.ts` — the REST router mirroring the server's routes.
- `live.ts` — the channels writes publish to; `socket.ts` — `/api/live`.
- `director.ts` — the in-progress story's script.
- `index.ts` — `isMockMode()` + exports; `vite-plugin.ts` — the wiring.

The toggle is read when the dev server starts, so nothing is baked into the
build and the fixtures never reach the client bundle. To design a new state,
add a story to `fixtures.ts` — no component changes needed.
