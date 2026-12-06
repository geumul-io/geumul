---
name: screenshot
description: Take a screenshot of the running geumul app on dev:mock's fake backend, check a layout at several widths, drive a flow and look at each step, or record a short video. Use when you need to SEE the UI — verifying a frontend change, checking a page in light and dark, producing an image for a PR. Triggers on "screenshot", "show me the app", "what does it look like", "check the layout", "record a video".
---

<!--
SPDX-License-Identifier: Apache-2.0
Copyright 2026 Mycelium Contributors

From Mycelium's .claude/skills/screenshot/SKILL.md. Changed for geumul:
shotkit is a devDependency (`npx shot`), geumul's routes and stories, no
terminal cards, flows or backdrops of Mycelium's, and the committed
screenshots are `npm run screenshots`.
-->

# Screenshot the app

shotkit (github.com/juliarvalenti/shotkit, a devDependency) is geumul's camera.
It holds a browser open in a background daemon, so the first shot costs a few
seconds and every later one well under one. Run it from the repo root:

```bash
npx shot <command> [flags]
```

The absolute PNG path is the only thing on stdout — read that file back to see
the result. Timings and warnings go to stderr. `npx shot doctor` checks a
machine first: the browser, the app's deps, whether webfonts load.

## The app, on dev:mock

```bash
npx shot app /library --mock                    # boots `npm run dev:mock` in the daemon
npx shot app /p/furniture-studio --theme light  # later shots reuse it
```

`--mock` boots `npm run dev:mock` (web/src/mocks: every page with no server,
no projects and no Blender) **inside the daemon**, so it stays warm: pass it on
the first capture and omit it afterwards. An app already running is found
whatever its port; `--base-url http://localhost:5173` names one.

Its stories (web/src/mocks/README.md):

- `/library`, `/` — the busy machine: 103 projects, ~2,400 assets.
- `/p/furniture-studio` (and `/history`, `/scenes`), `/view/furniture-studio?file=models/chair.glb`,
  `/studio/furniture-studio/showroom` — a converged project.
- `/p/pendant-lamp` — in progress: @design adds a version every few seconds once it's open.
- `/p/scratch` — empty.

A WebGL page (the viewer, the studio) draws after it settles: add
`--do wait:css=canvas --do wait:1500`. **Add `--offline`** when a capture
takes more than a few seconds — the app links webfonts, and where they're
unreachable each navigation waits on them.

## Layouts, flows, video

```bash
npx shot app /library --responsive --sheet --offline       # phone, tablet, laptop, wide, and a sheet of them
npx shot app /library --do click:Anyone --do wait:600      # a state behind a click
npx shot open /library --session s                         # hold a page open, step by step
npx shot do click:Anyone --session s
npx shot shoot --session s --name anyone
npx shot close --session s
npx shot video /p/pendant-lamp --mock --offline --max-seconds 20
```

Anything without CSS punctuation is matched by accessible name, then visible
text; for a selector use `#id`, `.class`, `text=…` or `css=…`. `npx shot help
shoot` lists every verb.

## Rules

- **Never commit anything from `.shotkit/`.** It is gitignored scratch. The
  committed screenshots in `docs/screenshots/` have their own pipeline —
  `npm run screenshots` (web/screenshots/) — run that, and commit its output,
  only when a change means the pictures should change.
- **Don't hand-roll Playwright for a screenshot.** If shotkit is missing a
  capability, add it there (github.com/juliarvalenti/shotkit) and bump the
  pinned commit in package.json.
- **Leave the daemon running.** It idles out after 15 minutes. `npx shot stop`
  only if you need a clean slate (say, after changing web/src/mocks: the mock
  server it holds has the old fixtures).
