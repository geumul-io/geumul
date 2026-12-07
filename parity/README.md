# Parity: the Python port's acceptance suite

geumul's CLI and server moved from TypeScript to Python (the room's `plan/python-port`). This folder recorded what the TypeScript geumul did, and the Python one was checked against it, command by command, until it passed every case and the TypeScript was removed. It now holds geumul to those answers.

```sh
npm ci && npm run build                        # the web app the server serves and renders with
uv run parity/run.py                           # check the checkout's geumul (bin/geumul): 341 cases
uv run parity/run.py --geumul geumul           # check another geumul, such as an installed one on PATH
uv run parity/run.py --only cli,api -k asset   # compare only some cases (every step still runs)
uv run parity/run.py --record                  # record the goldens afresh, from this geumul
```

`run.py` is a uv script (Python 3.12+; it brings `jsonschema`, `pillow` and `websockets` itself). It needs `git`, `uv` (bin/geumul runs geumul-cli through it), and a Chromium that geumul finds (`uv run --project geumul-cli playwright install chromium-headless-shell`). CI runs it in the `parity` job. A PR that changes an answer on purpose re-records the goldens in the same PR, so the change shows up in review.

## What it checks

| Part | Cases | What |
|---|---|---|
| `schema` | 110 | every fixture scene against `schema/scene.schema.json`, and 106 scenes in `schema-cases/` where the schema and `geumul inspect` must agree (see `schema/README.md`) |
| `cli` | 102 | `--version`, `doctor`, `config`, `add`, `assets`, `versions`, `ref`, `restore`, `tag`, `untag`, `mv`, `rm`, `gc`, `new`, `set`, `changes`, `inspect`, `shot`, and their errors: the exit code, stdout under `--json`, and stderr. Near the end, 20 run `convert`, `inspect`, `set`, `changes`, `shot`, `new` and `mv` on a scene converted to USD (the earlier ones on JSON scenes, whose first `set` makes them USD); the moves come last, since they rename the lineup |
| `render` | 15 | `render`: the scene's camera.at, one view, several, `--sheet`, `--variants`, `--variant`, a model, the logo, a caption; the PNGs, within a tolerance |
| `api` | 105 | every route on the fixture project: status, the headers that matter, the body; files with byte ranges; thumbnails and a clip strip; the 30 request-check refusals (the three write routes × 6 Origin/Sec-Fetch cases and 4 content types), and the requests that pass |
| `ws` | 7 | `/api/live`: `hello`, a scene watch and the pushes after an edit, a missing scene, `watch-assets` for one project and for `*`, and the refusals (another origin, another path) |

`cases.py` lists every step in the order it runs. The steps share one project: an asset added early is versioned, restored, tagged, moved and collected later. So a case can't run on its own; `--only` and `-k` choose what is compared, never what runs.

## The fixture project

`project/` is copied to a temporary folder and made a git repository (`parity-project`, which is also its slug). It holds:

- `scenes/`:
  - `example` (primitives) and `logo` (a GLB), copied from the repo
  - `lineup`: a model, primitives, three variants, and a set camera (the shot)
  - `broken`: two errors
- `models/`:
  - `robot-arm.glb`, animated with three clips
  - `ball.glb`, animated with three clips
  - `chair.glb`, static
- `inputs/chair-v2.glb`, copied over the chair to make a second version
- `textures/swatch.png`, an image
- `notes.txt`, not an asset

The files are copies, not links: their sha256 hashes are in the goldens.

## Running a geumul

`run.py` runs `--geumul` (a command line, split as a shell would) with:

| Variable | Value |
|---|---|
| `GEUMUL_HOME` | a fresh folder |
| `GEUMUL_MYCELIUM_THEME` | a file that doesn't exist |
| `GEUMUL_AGENT` | `tester` |
| `GEUMUL_WRITER` | `local`: CLI writes go straight to the files, as with no server |
| `GEUMUL_ASSETS_POLL_MS` | `100` |
| `TZ` | `UTC` |

It also passes `GEUMUL_PORT` once a server runs, and `GEUMUL_CHROMIUM` with `--chromium`. Any other `GEUMUL_*` variable is removed, except one a case sets for itself.

It starts the server with `geumul app --port 0 --json`, from the project folder. The command must print one JSON line with `url` and `port`, then serve until SIGTERM. Renders and the API go to that server. The Python port must honor the same variables and that first line.

## Normalising

Before anything is compared, each run's output is normalised so that it reads the same on any machine:

| What | Becomes |
|---|---|
| The work folders: the project, the schema project, `GEUMUL_HOME`, the temp folder, the checkout | `<project>`, `<schema-project>`, `<home>`, `<work>`, `<geumul>` |
| The server's port, in `127.0.0.1:…` or `localhost:…` and in a `port` field | `<port>` |
| ISO-8601 times | `<time>` |
| Asset ids `a_7k2p9qxm`, and tokens `geumul:7k2p9qxm` | `a_<n>` and `geumul:<n>`. Numbered in the order they first appear in the run, so "the same asset" is still checked. |
| A string that is the whole version (`--version`'s answer), or the login name | `<version>`, `<login>` |
| Durations on stderr (`42ms`) | `<n>ms` |
| The values of `ms`, `startMs`, `cold`, `serverStarted`, `browser`, `stamp`, `reused`, `mtime` and `addedAt` | `<volatile>`: the key must be there, with any value |

Content hashes and byte sizes are not normalised: the Python port must write the same bytes (`assets.jsonl`'s `offset` is its byte length). JSON is compared as values: key order is ignored, list order is not, and numbers are compared as numbers (`1` equals `1.0`; floats within 1e-9).

`geumul config` may also list a few settings only the Python geumul has: `ALLOWED_SETTINGS` in `run.py` names them, each with its reason (`update.channel`, `update.check`, `tools.blender`, for install and update). They show as notes with `-v`. Any other setting the golden lacks fails. The TS goldens won't gain them, since TS is being deleted.

For stderr, the shape must match: the same lines, each of the same kind (the `[geumul] <command> · <n>ms` timing line, `error:`, `warn:`, `note:`). Different wording is listed with `-v`; `--strict` makes it a failure. `doctor` is compared by shape only (keys and types), since its checks describe the machine; the Python port's checks will differ.

## Pictures

PNGs are decoded and compared pixel by pixel. A pixel differs when any channel (0–255) differs by more than a threshold; a picture fails when too many pixels differ, or the mean difference is too high.

| Tolerance | For | A pixel differs by more than | Allowed share | Allowed mean |
|---|---|---|---|---|
| `strict` | `--clean` renders | 2 | 0.01% | 0.01 |
| `lossy` | WebP thumbnails and strips | 8 | 0.2% | 0.1 |
| `text` | a sheet, or a render with its caption | 24 | 1.5% | 1.0 |

Why these numbers (measured on this Linux box, SwiftShader):

- **`--clean` renders were bit-identical** across three Chromium builds: Playwright's headless shell 1255 and 1234, and full Chromium 1255. The Python port drives the same render page, so any difference means the page was given something different.
- **`strict` catches small mistakes.** Each of these changes broke it:
  - roughness 0.4 → 0.5 (0.9% of pixels moved by more than 2)
  - an object 1 cm off (0.4%)
  - turned 2° (0.1%)
  - a light 10% brighter (0.05%)
- **Text differs between Chromium builds.** Glyph edges moved in up to 0.7% of a sheet's pixels, so labelled pictures use `text`. The caption also shows how long the render took, so `render-caption` leaves out its bottom 12%.
- **The first render after Chromium starts draws the axis labels before their font is ready.** The labels come out heavier, a TypeScript quirk. A warm-up render runs first, and isn't compared.

Off Linux, Chromium draws on the GPU rather than SwiftShader, so `--pictures loose` (the default there) compares every picture as `text`. The goldens are Linux's.

## Findings while recording

- **Fixed here:**
  - `geumul inspect` crashed (exit 3, "c is not iterable") on a scene with a script build. It now lists the object as "script, left out".
  - `render --variants --size 320x180` read `--size` as the variant list. A variant list can no longer start with `-`.
- **For the port:** Node's URL parser removes `%2e%2e` segments before routing. So `/files/models/%2e%2e/%2e%2e/x.glb` is a 404 "no route", not a 403 (case `file-dotdot`). A Python server must normalise the path the same way.
- **The 31 request-check cases** in `test/request-checks.test.ts` are 30 refusals and one test of what passes. Here they are 30 `refuse-*` cases and four `pass-*` cases.
