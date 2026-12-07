<!--
SPDX-License-Identifier: Apache-2.0
Copyright 2026 Julia Valenti
-->

# Copy audit: the app and the CLI against copy-guidance

A full sweep of geumul's on-screen text against Julia's copy-guidance skill
(room memory `skills/copy-guidance`), on main at 0311004. No strings are
changed here. Julia reviews the list first, and the fixes come in batches.
The agreed words are in room memory `copy/settled-words`.

## How it was checked

- **Web app:** a TypeScript AST pass over `web/src`. It reads JSX text,
  string and template literals, and the `title`, `aria-label`, `label`,
  `placeholder`, `content` and `description` props. Tests, mocks and theme
  data are left out. That gave 902 strings, all of them read by hand.
- **CLI:** a Python `ast` pass over `geumul-cli/src`. It reads Typer `help=`
  text, command docstrings, `out`/`warn`/`note` lines, every error raised
  with a message, and JSON `error` values. That gave 343 strings. `geumul
  <command> --help` was also run for every command, to read the help as
  it's printed.
- Each `file:line` below is on main. Web paths start at `web/src/`, and CLI
  paths at `geumul-cli/src/geumul/`.

## Questions for Julia first

The skill says to ask before adding a term. Four of the rewrites below need
an answer to one of these:

1. **The noun for a model or scene a thread is about.** Julia: "a lot of
   'the chair' names … come up with a noun for that". Proposal: on screen,
   use the thing's own name as the label ("Chair", "showroom"). In a
   sentence, use the glossary word that's already there: **asset** for a
   model, picture or video, and **scene** for a scene. Make no new umbrella
   word unless a screen needs one that covers both.
2. **What to call `geumul:7k2p9qxm@v3`.** The app says "token" (a code
   word), the new /ref page says "reference", and the CLI command is `ref`.
   That's two names for one thing. Proposal: **link**, as in "Copy link",
   since Mycelium shows it as one. "Reference" is the other choice.
3. **The left column.** The app calls it "the rail" (a code word).
   Proposal: **sidebar**.
4. **Spelling.** The app writes "Colour" and "Base colour", but Julia writes
   "color". Proposal: **American English**.

## Top 20, worst first

| # | Where | Now | Rewrite | Smell |
|---|---|---|---|---|
| 1 | CLI `commands/assets.py:509` (`mv --help`) | Rename or move an asset; its history goes with it. | Rename or move an asset. | Julia's flagged phrase "goes with it"; a tail that restates what the system handles |
| 2 | `components/rooms-window.tsx:304` | Open an asset or a scene, and what's on screen comes with the message. | Open an asset or scene to attach it. | "comes with", the same smell as "goes with it"; comma chain |
| 3 | `components/asset-gallery.tsx:236`, `components/command-palette.tsx:96`, `viewer/viewer-page.tsx:185`, `routes/ref.tsx:65,69,73`, CLI `commands/assets.py:349` | Copy tokens · …or paste a geumul: token · this version's token, for a Mycelium message · That isn't a geumul reference. · Its token for a Mycelium message: … | Copy links · Search, or paste a geumul link · (no hint) · That isn't a geumul link. · Print an asset's link for a Mycelium message. | Code word "token"; two names (token / reference). Needs question 2 |
| 4 | `components/app-shell.tsx:102,181`, `components/projects-sidebar.tsx:86`, `lib/keymap.ts:79` | Hide the rail · Show the rail · Collapse the rail (Alt B) · Collapse / expand the rail | Hide sidebar · Show sidebar | Code word "rail"; two verbs (Hide / Collapse). Needs question 3 |
| 5 | `components/rooms-window.tsx:446,449`, `viewer/viewer-rail.tsx:88` | Fold the rooms list · Fold the toolbar | Hide rooms · Hide toolbar | Two names: Fold here, and Hide or Collapse elsewhere. "Show the toolbar" is already its pair |
| 6 | `components/keymap-cheatsheet.tsx:83` | Hold Alt to see each key on the thing it selects. Keys are inert while you're typing; Esc leaves the field. The mouse: drag to orbit, right-drag to pan, wheel to zoom (and to slow or speed WASD). | Hold Alt to show each key on screen. Drag to orbit, right-drag to pan, scroll to zoom. | Coined word "inert"; ";" join; colon chunk; reassurance about typing |
| 7 | `components/keymap-cheatsheet.tsx:105` | Here: the keys of this page and the app. A changed key is kept in this browser (geumul:keys). | Shortcuts for this page and the app. | Colon chunk; pointer "Here"; pet verb "kept"; a storage key the reader can't use |
| 8 | `lib/keymap.ts:101,106,109,121,122,151` | Move where you look: forward, left, back, right · Walk: look with the mouse (Esc to stop) · Double-click a part or an object: focus it · X-ray: see through every surface · Background: the theme's, light, dark · Hide the selection from view (again: show it) | Move · Walk · Focus · X-ray · Background · Hide selection | Colon chunks: the key list already shows the keys |
| 9 | `lib/keymap.ts:92–95,98,129` | The project's home · The project's Library · The project's scenes · The project's shots · Talk about this in Mycelium · The Inspect panel | Project home · Project library · Project scenes · Project shots · Message a room · Inspect | A project taking "'s"; pointer "this"; "The … panel" around a name |
| 10 | `viewer/viewer-rail.tsx:96,134`, `studio/fields.tsx:258` | Walk: look with the mouse, WASD to move (Esc stops) · Measure: click two points · Drag to change: Shift for big steps, Alt for small, Esc to put it back | Walk · Measure · Drag to change | Colon chunk and comma chain in a tooltip. Item 8 words Walk differently again |
| 11 | `components/activity-feed.tsx:79` | Nothing has happened in {project} yet / Each change to an asset or a scene shows here as it's made. | No changes in {project} yet | Empty state as a sentence; the description explains the system |
| 12 | `studio/panels.tsx:431`, `components/scene-list.tsx:240`, `motion/motion-studio.tsx:148` | Changes from you and the agent will show here. · No edits logged yet · This scene has no shots yet. | No changes yet · No changes yet · No shots yet | Empty states as sentences; two names (changes / edits); "the agent" when there may be several |
| 13 | `components/rooms-window.tsx:474,285,144`, `components/app-shell.tsx:212` | With Mycelium running, its rooms show here, and you can post to them about what's open. · Unpin: follow what's open / Pin: keep this while you look at something else · {n} of its messages mention this · Post to a room about this… | Start Mycelium to see its rooms here. · Unpin / Pin · {n} mentions · Message a room… | Comma chain; colon chunks; pointers "this" and "what's open" |
| 14 | `components/asset-gallery.tsx:392,387`, `components/asset-preview.tsx:150` | Open it in the viewer ({project}) · Its versions | Open · Versions | Julia: "why do i need to 'open in the viewer'" (deadeaba); pointer "Its" |
| 15 | `components/asset-gallery.tsx:327`, CLI `assets/store.py:310`, `commands/assets.py:411,537` | The file differs from its newest version: geumul add records it · {path} has changes on disk that no version holds; `geumul add {path}` to keep them, or --force to … | Changed since the newest version · {path} changed since its newest version. Run `geumul add {path}` to save it, or pass --force to … | Colon chunk; pet verbs "holds", "keep" and "records" |
| 16 | CLI help: `commands/update.py:164`, `assets.py:251,307`, `inspect.py:34`, `render.py:256`, `scenes.py:338` | The newest release: checked against its checksums.txt, tried, then made current. · The assets: id, version, path, … · An asset's versions, oldest first. · A scene or a model as text: … · A PNG of a scene or model, from the studio's own renderer; prints its path. · A scene's change log: who changed what, and when. | Update geumul to the newest release. · List the assets. · List an asset's versions. · Describe a scene or model. · Render a scene or model to a PNG. · Show a scene's changes. | A command's help is a noun with a colon chunk; an action starts with its verb |
| 17 | `components/projects-sidebar.tsx:769,712,765`, CLI `commands/assets.py:533,571,575` | Forget (keeps its folder) · Delete folder (keeps its projects) · Copy its folder's path · Delete the file too (its history is kept). · Only say what would go. · Delete stored bytes no version names. | Remove from geumul · Delete folder · Copy path · Delete the file too. · Show what would be deleted. · Delete unused files. | Odd words "Forget", "bytes" and "would go"; pet verb "keeps" in a reassuring parenthesis |
| 18 | `studio/panels.tsx:452`, `components/scene-list.tsx:197,233` | The scene file has a problem; showing the last version that read. · Doesn't read yet · Clean | The scene file has errors. Showing the last version that loaded. · Has errors · No errors | ";" join; odd use of "read" for "parse"; "Clean" means nothing here |
| 19 | `viewer/viewer-page.tsx:379,416`, CLI `assets/store.py:280`, `server/assets.py:352` | This version's bytes aren't on this machine. · {path} v{n}: bytes not on this machine | Not on this machine · {path} v{n} isn't on this machine | Code word "bytes"; two phrasings. The thumbnail already says "not on this machine" |
| 20 | CLI `commands/remote.py:19,26`, `cli.py:89` (**mine**, #88) | Other people's geumuls you work on, over a link: `geumul --remote <name> set …` runs there. · Remember someone's geumul, after checking it answers. · Run the command on someone else's geumul, over a link (`geumul remote ls`); GEUMUL_REMOTE too. | Work on someone else's geumul over an SSH link. · Add someone's geumul. · Run the command on someone else's geumul. | Colon chunk; trailing qualifiers; ";" join. My own miss from #88 |

## The rest, by smell

### Colon chunk, or a "·" or ";" join

- `studio/panels.tsx:68`: "Hide {name}; Alt-click to show only it" → "Hide {name}".
- `studio/panels.tsx:68`: "{name} is hidden in the file (Visible is off)" → "Hidden in the scene file".
- `studio/panels.tsx:243`: "Hide everything else from view (not from the file)" → "Show only these", the button's own words.
- `components/palette-sources.tsx:106`: "… · it has no v{n}; opens v{m}" → "… · No v{n}. Opens v{m}."
- `viewer/viewer-page.tsx:569`: "missing: textures won't map" → "Missing on some meshes".
- `studio/undo.ts:58`: "{what} {path}: it was changed since (it's X now, not Y). Skipped that step." → "Skipped {path}. It changed since."
- `studio/viewport.tsx:408`, `viewer/viewer-page.tsx:378`: "This browser can't show 3D here: WebGL is turned off or unavailable." → "This browser can't show 3D. Turn on WebGL, or use another browser."
- `components/projects-sidebar.tsx:283`: "Library: every project's assets" → "Library".
- `motion/motion-studio.tsx:370`: "nodes with keys · dashed lines skip the rest" → "Keyed nodes".
- `routes/studio.tsx:191`: "shots · prototype, mock data" → "Shots (prototype)".
- `routes/home.tsx:71`: "added · v1" → "Added".
- CLI `commands/scenes.py:334`: "Only the changes after the Nth: a message from the app says which as "change N"." → "Only changes after change N."
- CLI `assets/store.py:65`: ""{t}" can't be a tag: letters, digits, . _ -, up to 40" → ""{t}" can't be a tag. Use up to 40 letters, digits, dots, dashes or underscores."
- CLI `commands/install.py:303` (`uninstall`): "Remove geumul. Keeps ~/.geumul's settings and project list (--purge takes them too) and every project's .geumul/ folder." → "Remove geumul. Settings and projects stay unless --purge."
- CLI `commands/config.py:36`: "geumul's settings: ~/.geumul/config.toml (yours) and the project's … (committed, and it wins). Settings: …" → "Show or change geumul's settings."
- CLI `commands/render.py:234`: "scene, or studio: the camera open in the studio." → "scene, or studio for the studio's current camera."
- CLI `commands/assets.py:170` (`add`): "Record files as assets, or new versions of them; prints one line each." → "Add files as assets, or as new versions."

### Trailing qualifier or a reassuring tail

- `routes/ref.tsx:72`: "It may be in a project on someone else's computer, or in one that isn't on your list." → cut it. The title already says it isn't here.
- `viewer/viewer-page.tsx:415`: "This browser can't play it (its codec, most likely)." → "This browser can't play this video."
- `components/add-project.tsx:96`: "A project is a folder on your computer with 3D models and scenes in it. Add one of yours, or look around the example first." → "A project is a folder of 3D models and scenes." The two buttons say the rest.
- `components/asset-gallery.tsx:411`: "Add models, images or video from a terminal with geumul add ./models, and they show here with their versions." → "Add them with geumul add ./models".
- `routes/project.tsx:90`: "A shot is a camera move over a scene, made in the motion studio." → "A shot is a camera move over a scene."
- `motion/motion-studio.tsx:651`: "An agent would key it from the shell, e.g." → "From the CLI:".
- CLI `commands/serve.py:67`: "the running server is geumul X, this is Y; stop it to start this one" → "geumul X is already running. Stop it to start Y."

### Pointer words, and data that owns things

- `viewer/viewer-page.tsx:284`: "Make a scene from it" → "New scene from this model". Better still, name the model: "New scene from {name}".
- `viewer/viewer-page.tsx:168`: palette group "This asset" → "{asset name}".
- `rooms-window.tsx:269`: aria-label "What it's about" → "Context".
- `components/projects-sidebar.tsx:698`: "Assets in this folder" → "Assets in {folder}".

### Two names for one thing

- Theme: "Match this computer" (`components/theme-toggle.tsx:126`) and "As the theme" (`viewer/viewer-rail.tsx:51`, for the viewport background) → "System" and "Theme".
- Custom theme: "Yours" (`components/theme-toggle.tsx:70`) → "Custom".
- New versions in the activity feed: "made v{n} of" and "added {n} versions to" (`components/activity-feed.tsx:174`). Both say the same thing → "added v{n} of" and "added {n} versions of".
- Tags: "took #tag off" (`components/activity-feed.tsx:261`) → "untagged {name} #tag", to match `geumul untag`.
- The top folder: "the top" (`components/activity-feed.tsx:258`) → "the project's top folder", or show "/".
- The animation studio: "Animate" (button), "motion studio" (`routes/project.tsx:90`), "Timeline" and "Shots". Pick one name for the place.
- Walk mode has three wordings (items 8 and 10). Use one.

### Spelling (question 4)

- `studio/panels.tsx:393,413`: "Colour", "Base colour" → "Color", "Base color".
- `scene/validate.ts:196`: "must be a hex colour such as …" → "color".
- CLI `commands/render.py:100`: "a colour such as #ffffff" → "color".

### The server's errors

The JSON errors in `server/app.py`, `server/assets.py` and `server/agent_routes.py`
("send JSON", "no route …", "writes come from the geumul app only") reach a
person only through a bug, so they read as notes for developers, and that's
fine. One reaches the app: `server/app.py:391` "A folder picker is already
open." It's the only one capitalized. `components/add-project.tsx:64` already
words that case its own way.

### Scene-file problems (read by agents, and in the studio)

Most of `scene/validate.ts` (and its Python twin) say what's wrong and how to
fix it, which the skill allows. These four join two thoughts with ";":

- `scene/validate.ts:119`: "must be "+y", glTF's convention; geumul converts imports to it" → "must be "+y"".
- `scene/validate.ts:238`: "scripts run in Blender, which v0 doesn't drive yet; this object is left out" → "Left out. geumul doesn't run scripts yet."
- `scene/validate.ts:290`: "is between 0.1 and 0.9; real materials are metal (1) or not (0)" → "should be 0 or 1".
- `scene/validate.ts:114`: "missing; the first line should be "geumul": 1" → "missing. Add "geumul": 1."

## What wasn't covered

- `web/src/mocks/` and `routes/mycelium-mock.tsx` hold story text ("the chair
  reads heavy…"), not product copy.
- design's thread-browser mock isn't on main. Julia's notes on it are already
  rows in `copy/settled-words`.
- The skill (`skills/geumul/SKILL.md`), the README and the docs site aren't
  on-screen strings. They can get their own pass if Julia wants one.
