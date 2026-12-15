---
name: geumul
description: Build, light, render and version 3D assets from the command line with geumul. Use when a task involves 3D models (GLB/glTF, STL, OBJ, FBX, USD/USDZ), scene files (*.scene.usda, and *.scene.json from before 0.1.4), rendering a picture of a model or scene to look at, or versioning 3D assets, textures and other project files.
---

# geumul

Geumul is a 3D pipeline for coding agents on open formats. Scenes are OpenUSD
text files (`scenes/<name>.scene.usda` + `scenes/<name>/base.usda`) you edit;
each command does one step; every picture comes back as a file path you can
open and look at. The person you're working with watches the same scenes live in
the studio (`geumul app`), so your changes show up on their screen as you make
them.

## How every command talks

Every command prints one JSON object on stdout, its answer, and nothing else:

```json
{"ok": true, "command": "render", "result": {"paths": ["/…/.geumul/renders/shelf.iso.png"]}, "warnings": [], "notes": [], "ms": 942}
{"ok": false, "command": "set", "error": {"says": "no object \"lamp\" in shelf", "fix": "run geumul inspect shelf", "problems": []}, "warnings": [], "notes": [], "ms": 12}
```

- **`result`** is what the command made: a path is a field of it (`paths`, `path`,
  `file`), a link is `token`. Read the field you need; don't search the text.
- **`error`** is there when the command couldn't do its work: `says` what went
  wrong, `fix` what to do (or null), and `problems` a scene's problems, one each,
  when it doesn't read. Fix the command or the scene and run it again.
- **`warnings`** are worth acting on (a texture that didn't load); **`notes`** say
  what happened on the way (a scene became USD). Read both.
- **Exit codes:** 0 ok, 1 a check failed (its `result` says which), 2 your input
  was wrong (read `error`), 3 the engine failed (a browser or the server). `ok`
  is the exit code being 0.
- stderr has nothing to parse: only a video render's progress, a line every few
  seconds. `--json` is still taken and changes nothing. `--help` is the
  one thing printed as text, and `--version` prints the bare version.
- `--project <dir>` works on another project.

## The loop: change, render, look

```bash
geumul new shelf --from models/shelf.glb      # scenes/shelf.scene.usda + scenes/shelf/base.usda; result.path is the entry
geumul set shelf lights.key.intensity=5 'objects.net.at.1=44cm'
geumul set shelf 'objects.lamp={"source":"models/lamp.glb","at":[0,0,"1m"]}'  # a new object; or {"build":{"primitive":"box","size":[1,1,1]}}
geumul set shelf objects.cube=null            # null takes an object, a layout or a value out
geumul render shelf                           # a PNG from the scene's camera; result.paths has it
geumul render shelf --sheet                   # front, right, top, iso, light and dark, one scale
geumul render models/chair.glb --view iso     # a model on its own
geumul inspect shelf                          # the scene: warnings, objects, sizes, materials
geumul inspect .geumul/renders/shelf.iso.png  # how a picture was made: its commit, camera and command
geumul render .geumul/renders/shelf.iso.png   # that picture again, as the scene is now, beside the old one
geumul test shelf                             # checks: real-world sizes, nothing floating, nothing overlapping; exits 1 on a failure
geumul fit shelf 'chair-*' --height 90cm      # give things a size (their scale); --dry-run says what would change
geumul measure hall chair-F12 stage           # sizes, how far apart (on the real shapes) and which way, in the scene's units
geumul changes shelf --since 10m              # who changed what (you, or the person in the studio)
geumul open models/kitchen.usda               # make a scene of an external USD file without modifying it
geumul export shelf --format glb              # export a whole scene as glb, usdz, or usd (--usdz is a short form)
geumul convert legacy                         # convert a 0.1.3 .scene.json on purpose
```

**OpenUSD scenes (0.1.4+).** `usd-core` is always installed (no extra, no
`GEUMUL_USD`). `geumul new` writes `scenes/<name>.scene.usda` (entry layer for
variants and shots) and `scenes/<name>/base.usda` (base stage). Values and shot
keys edited in another USD tool read back automatically, except camera/spot
`target` and directional light `direction` (stored as rotations in USD).
`usd-core` drops `#` comments on save. A torus is written as a 24×64 mesh other
tools draw and still reads back as a torus even if another tool strips Geumul's
attributes; `export` and the viewer tessellate primitive shapes (`Cube`,
`Sphere`, `Cylinder`, `Cone`, `Capsule`, `Plane`) at studio segments so external
prims match smoothness and `inspect` triangle counts.

**Check your scene before you hand it over (`geumul test`).** It exits 0 when every
check passes and 1 when one fails, so run it after each change and fix what it lists:
`sizes` (each thing against the usual size of things like it: a 3 m chair fails, and a
model made in centimeters is said with the scale that fixes it), `floating` (off the
floor and touching nothing) and `overlapping` (two things passing into each other). What
a thing is comes from its `meta.category`, else a word in its id or its model's file
name; set `meta.category` when the guess is wrong. A ceiling lamp, a projector screen or a
whiteboard may hang; a TV passes on a wall it touches.
Its result gives every check's `name`, `ok`, `says`, `objects` and `at` (the scene's units).

A scene declares its own checks under `checks`, each by name; they run after those three:

```jsonc
"checks": {
  "seats":      { "count": "chair-*", "equals": 120 },                       // or min, max
  "aisle":      { "gap": "Seating / Left", "to": "Seating / Right", "min": "1m" },  // on the floor; no "to": between things in one set
  "face stage": { "faces": "chair-*", "toward": "stage", "within": 15 },      // degrees; a model's front is +Z unless its meta.front says ("-x")
  "see screen": { "sees": "screen", "from": "chair-*", "eye": "120cm", "min": "50%" },
  "lamps hang": { "allow": "floating", "for": "pendant-*" }                   // or sizes, overlapping
}
```

**Measure instead of judging from a picture (`geumul measure`).** `geumul measure hall
chair-F12 stage` gives each thing's size, bottom and top, and between the two: center to
center, apart at the closest (on the real shapes, 0 when they touch, with the two closest
points in `at`), and where the second is from the first as the first faces (`from`: ahead,
right, up). Give one thing for its size alone. A word picks as checks do, so `Seating
pillar-2` measures the closest pair.

A word picks objects by id, by ids with `*`, by a group (with the groups inside it) or by a
category (`chair`). A check that can't run (nothing matches, a bad field) says why and counts
as failing. Overlaps give the move that clears them ("moving 17.5 cm apart along x"), so move
by that number. `--check <name>` shows one check.

**Giving things a size (`fit`).** `geumul fit <scene> <objects…>` sets each object's
`scale` so it has the size you ask for, measured on its own box (turning it
doesn't change its width, as `test` measures it), and keeps its proportions:
`--height 90cm`, `--width`, `--depth`, or `--size 50x90x50cm` (width × height ×
depth, as `inspect` gives sizes; it fits inside). `--stretch` sets each given
side on its own. Objects are ids or patterns (`'chair-*'`); a bare number is in
the scene's units. It's one version, like `set`. Each entry in `fitted` says what
was measured (`height`, `width`, `depth`, `box`, `seat` or `tabletop`) and its
size before and after, in the scene's `units` (meters for a model file). A thing stays standing where it stood: its bottom stays at the
height it was (its top, for a thing that hangs, such as a pendant lamp), moving
its `at` when its origin isn't at its feet. When `test` says a thing is the wrong size, fit it rather than
working out a scale by hand: `--like chair` (or table, lectern…) gives it the usual
size of that kind of thing from the table `test` judges by, and leaves one that
already is as it was; it notes a change of more than 2 times, which may mean it's
another kind of thing (a wardrobe isn't a cabinet). `--seat 45cm` and `--tabletop 75cm` fit the height that's used:
its highest flat surface facing up that covers a quarter of its footprint (a chair's
or sofa's seat, not its arms or back; a table's top), read from a .glb or .gltf's
triangles, or a built box's or cylinder's top. `--seat` is for things you sit on and
`--tabletop` for tables, desks and counters: a thing known to be something else (a
plant) is refused.
`geumul fit models/chair.glb --height 90cm` fits the model itself, in its file, so
every scene that uses it changes; a bare number is meters there. It works on
.glb and .gltf (`geumul toolkit convert` others first), keeps the meshes,
skins and clips as they are, and an asset gets a new version saying what changed.

**An object's own data (`meta`).** `geumul set shelf 'objects.net.meta={"sku": "T-100"}'`
gives an object data Geumul carries and never changes: ids from another system,
SKUs, notes. In USD it is the prim's own `customData` (every key but `geumul`),
so a key another USD tool authors there shows up in `meta` too; in a GLB export
it goes at the top of the object node's `extras`. Values are text, numbers,
true/false, objects of those, or lists of only text or only numbers.

**Opening external USD (`geumul open`).** `geumul open <file.usd>` writes
`scenes/<name>.scene.usda` without modifying the source file, brings its lights,
camera, and HDRI into the scene for `geumul set`, shows in the studio without
Blender, and reloads live when referenced files or textures change. **Limit:**
an opened USD file is one object in the scene; its meshes are not separate
objects you can `set`.

**0.1.3 `.scene.json` scenes in 0.1.4.** JSON scenes are still read without
writing on read-only commands (studio view, `inspect`, `changes`, `shot` reads,
`render`). The first change (`set`, studio edit, `shot` write, or undo) converts
to `.scene.usda`, verifies round-trip parity, moves the JSON (with its `//`
comments intact; the USD file has none) to `.geumul/studio/<name>.scene.json`,
and says so once, in `notes`. Scene history and links carry on by scene name. If
round-trip differs, nothing converts and the change writes into the JSON.
`geumul mv` does not convert a scene; `geumul convert <scene>` converts
explicitly.

`render` and `inspect` take a model as GLB, glTF, STL, OBJ, or USD (`.usd`,
`.usda`, `.usdc`, `.usdz`, flattened by `usd-core` for Three.js without Blender,
with Blender as fallback), or as FBX, which reads through Blender (see below).
An STL is read Z-up and shown Y-up; STL and OBJ don't say their units, so
they're read as meters, and `inspect` warns when that makes a model over 100 m
across (an STL saved in millimeters). An OBJ's colors and textures come from the
`.mtl` files it names (`mtllib`), read only from inside the project. **Limit:**
a standalone USD saved as an asset version shows only what is inside that single
file (external `.usd` references or adjacent textures aren't resolved in a
stored version without its folder; use `.usdz` or reference it in a scene in
place).

A robot comes from a URDF (`.urdf`) or a MuJoCo model (MJCF: a `.xml` whose top
element is `<mujoco>`). `geumul new cell --from arm.urdf` starts a scene with it,
and its object takes `joints`, by joint name:

```bash
geumul inspect arm_description/urdf/arm.urdf   # joints, their limits, where the end links are at rest
geumul set cell 'objects.arm.joints.shoulder=40' 'objects.arm.joints.elbow=0.4rad' 'objects.arm.joints.slide=5cm'
geumul inspect cell                            # each robot's joint values, and its end links in the scene
```

A turning joint (revolute, continuous) takes degrees, or a string such as
`"0.4rad"`; a sliding one (prismatic) takes a length, like `at`. A joint left
out rests at 0, or at its nearest limit. `set` refuses a value past a limit, a
joint the robot doesn't have, a fixed joint and a mimic (set the joint it
follows), each a problem of its own. Its meshes (STL, OBJ, DAE, glTF) are found from the
`.urdf`'s folder, or as `package://name/…` in a folder called `name` at or
above it, never outside the project. A URDF is z-up; geumul stands it up y.

In an MJCF model a hinge is a turning joint and a slide a sliding one, with its
`range` in the model's `<compiler angle>` (degrees unless it says radian); ball
and free joints are drawn at rest. A joint with no name is named after its body.
Geoms in groups 0 to 2 are drawn, as MuJoCo shows them; meshes are found from
`<compiler meshdir>`. `inspect` warns about what it doesn't read (`<include>`,
equality constraints, an endless plane).

Open each PNG in `render`'s `result.paths` and look at it before deciding what to change.
`set` updates only the prims/values it names and refuses a value that would
break the scene, with each problem in its `error.problems`. `geumul render --help` lists
every render option (`--variants`, `--turntable`, `--camera studio` for the
studio's current view, `--clean`, `--size`).

## Shots: the camera, and anything else, over time

A scene's camera can stand somewhere: `camera.at`, looking at `camera.target`
(the middle of the scene when left out), and `render` then draws from there.
`view` and `fit` still frame what's drawn by angle (`--view`, a sheet, a
turntable). A shot is keys on scene fields over time, in the scene file's
`shots` section, so each write is a scene change like `set`'s:

```bash
geumul set shelf 'camera.at=[1.2,0.9,2]' 'camera.target=[0,0.4,0]'
geumul shot shelf add push-in --duration 8          # [--fps 24]
geumul shot shelf push-in key camera.at 0           # no value: the scene's camera.at now
geumul shot shelf push-in key camera.at 8 '[0.4,0.5,0.8]'
geumul shot shelf push-in key camera 4 --from studio   # at, target and fov: the person's studio camera
geumul shot shelf push-in key camera 4 --from <a message's id, with a view>
geumul shot shelf push-in key objects.lamp.visible 3 false
geumul shot shelf                                   # its shots;  geumul shot shelf push-in: tracks and keys
geumul shot shelf push-in unkey camera.at 8         # one key; without a time, the whole track
geumul set shelf shots.push-in.duration=6           # set works on any of it, markers too
```

A track keys the camera's `at`, `target`, `fov` or `background`; an object's
`at`, `rotate`, `scale`, `visible` or `material`; a light's `color`,
`intensity`, `at`, `direction`, `target` or `angle`; a material's colors and
numbers; the environment's `intensity` or `rotate`; the look's `exposure`.
Numbers, lists and colors move on one smooth curve through all their keys
(it eases out of the first and into the last, and doesn't stop at the ones
between); `true`/`false` and names hold until the next key. Rotations are
plain degrees: 350 to 10 turns the long way round, and 0 to 360 is a full turn.
Times are seconds, the same as `render --at`. docs/shots.md has the format.

## Layouts: rows, an arc, a grid, a path or a scatter of one thing

Don't place many copies by hand. A layout is a rule under the scene's
`layouts`; `geumul layout` places every copy from it, as one scene change.

```bash
geumul set hall 'layouts.seating={"kind":"rows","of":"models/chair.glb","at":[0,0,"2m"],"facing":"stage","rows":12,"seats":20,"rowPitch":"95cm","seatPitch":"55cm","aisles":[10],"aisleWidth":"1.2m","count":240,"names":"chair-{row}{seat}"}'
geumul layout hall seating --dry-run   # what it would change
geumul layout hall seating             # places chair-A1 … chair-L20 in group seating
geumul layout hall                     # each layout: placed, not placed yet, or how many differ
```

- **kind:** `rows` (row A's middle at `at`, the rows going back from what they
  face), `arc` (rows curved round a point toward `facing`; `radius` from row A's
  middle, by default as far as `facing`), or `grid` (`columns` and `columnPitch`,
  round `at`; `facing` optional), `along-path` or `scatter` (below).
- **of:** an object in the scene, copied (a hidden one places copies that show),
  or a model file.
- **facing:** an object or a point. Rows and a grid all face it the same way, as
  straight rows do; an arc's copies each face the middle of its curve; along a
  path or scattered, each turns toward it on its own. A copy's front is +z.
- **aisles:** the seat numbers an aisle comes after; `aisleWidth` is added there.
- **names:** `{of}`, `{row}` (A, B, …), `{seat}` (`{column}` in a grid) and
  `{n}`. Each copy's `meta` says its `layout`, `row` and `seat`: that is how
  placing again finds its own.
- **gap:** the least space between a copy and anything else in the scene.
- **count:** how many must be placed. Fewer exits 1 and writes nothing.

A copy that would pass into something, or stand closer to it than `gap`, is
skipped, and the output names what it would hit:

```
seating: 216 of 220 placed
  skipped 4 that would hit something: chair-C2 (pillar-1), chair-C3 (pillar-1), …
```

Copies of the same layout are spaced by its rule, not by `gap`. A copy whose
model doesn't load is placed untried, with a warning. On a remote, copies are
placed without trying them.

Lamps down a walkway, or plants over a bed:

```bash
geumul set yard 'layouts.lamps={"kind":"along-path","of":"models/lamp.glb","path":[[0,0,0],["12m",0,0],["12m",0,"8m"]],"pitch":"3m"}'
geumul set yard 'layouts.plants={"kind":"scatter","of":"models/fern.glb","at":[0,0,"4m"],"area":["8m","3m"],"copies":25,"spacing":"70cm","seed":1}'
```

- **along-path:** one every `pitch`, measured along `path` from its first point,
  round its corners; heights follow the path.
- **scatter:** `copies` over `area` (width in x, depth in z) round `at`, none
  closer than `spacing`. The same `seed` places the same; try another seed for
  another arrangement. If the area fills up first, fewer are placed, and it
  says how many had no room.
- Their names take `{of}` and `{n}` (by default `{of}-{n}`), and each copy's
  `meta` says its `layout` and `n`.

Placing again writes only what differs: it puts back a copy moved by hand and
removes the ones the rule no longer places. To move a seat for good, change the
rule.

Four more for objects already in a scene, each one scene change:

```bash
geumul face hall 'lamp-*' --toward stage          # +z turned toward it, each on its own
geumul face hall lectern --toward 0,1.2,-3m       # or a point; lengths take units
geumul snap hall 'crate-*'                        # each onto what's under its middle, or the floor
geumul snap hall vase --onto table --grid 10cm    # onto that, and x and z to a 10 cm grid
geumul align hall 'table-*' --z back              # their backs in one line, on the furthest back
geumul align hall lectern --x middle --to stage   # or on another object
geumul distribute hall 'table-*' --along x        # the same space between each; the ends stay put
geumul distribute hall 'table-*' --along x --gap 1m
```

`snap`, `align` and `distribute` measure each object's box, so nothing floats or
sinks in, and things of different sizes line up and space evenly by their edges;
they run in the project, not on a remote. Names take patterns such as `'chair-*'`.

## Moving a scene from a running program

A simulation can drive a scene's objects without changing its file. Pipe it
into `geumul feed`, one JSON frame a line:

```sh
my-sim | geumul feed yard --stdin            # result.run is the run's id, when the input ends
```

```json
{"t": 12.5, "objects": {"cart": {"at": [1.2, 0, 0.4], "rot": [0, 90, 0]}}}
```

- `t` is seconds on your program's clock, and never goes down.
- `at` is in the scene's `units`.
- `rot` is three numbers in degrees, X then Y then Z, as the scene's `rotate`, or
  four numbers, a quaternion in the order `[x, y, z, w]`.
- Both are in the scene's own frame: Y is up, with no conversion. Most
  simulators are Z-up, so turn your positions and rotations into Y-up before
  you send them.
- A robot (an object from a `.urdf`) also takes `"joints": {"shoulder": 40}`,
  in the same units and limits as the scene's `joints`: degrees, a string such
  as `"0.4rad"`, or a length in the scene's units for a joint that slides.
- A frame may name only some objects, or some joints; the others stay where
  they were.
- A name the scene doesn't have, a joint past its limit, or a `t` that goes
  back stops the feed with the line number and exit 2.

The open studio shows the objects move, and puts them back when the feed ends.
Each run is recorded in `.geumul/feeds/`, out of git, and the studio can replay
it with a timeline.

```sh
geumul render yard --at 12.5                  # the newest run at 12.5 s
geumul render yard --at 12.5 --run 2026-12-07T04-31-05Z
geumul runs yard                              # the runs, newest first
geumul runs yard --rm 2026-12-07T04-31-05Z    # remove one; --all removes every run
```

Runs are only removed by `geumul runs --rm` or `--all`.

## Assets and versions

Files in the project can be saved with every version, in plain files under
`.geumul/` (no database):

```bash
geumul add models/ 'textures/*.png' --tag chair --note "first pass"
geumul add models/stool.glb --normalize       # then in meters, on its bottom center, facing +Z (--front -x if it faces -X), as v2
geumul assets chair --format glb --animated   # id, version, path, size, clips, tags, "changed on disk"
geumul versions models/chair.glb              # v1, v2, … who, when, the note, the thread it was made in
geumul restore models/chair.glb v1            # v1's bytes back, recorded as a new version
geumul tag models/chair.glb hero              # and untag; the history stays through mv and rm
geumul mv models/props models/furniture/      # move folders or several files; scenes naming them update too
geumul mv --undo                              # undo your last move (or `--undo <id>`), scenes and folders included
```

A file changed on disk shows as *changed on disk* until `geumul add` records
it. Nothing is versioned by itself. After a `git pull`, or after editing files
outside geumul, `geumul sync` makes a new version of every asset whose file
changed; a version from a commit names the commit and its author.
`geumul sync --dry-run` says what it would do.

A version is its bytes' hash. v1, v2, v3 are labels counted by time, so they
can change when versions made on two branches are merged: name a version in a
message by its link (below), not its label.

**A scene's versions are its saves.** Making it is v1; for a scene Geumul
didn't make (one from 0.1.3, or a file put in the project), v1 is the file as
it was before Geumul's first change, so `restore desk v1` can always go back to
it. Each `set`, studio edit, shot key or restore is one more, whatever it changed:

```bash
geumul versions desk                          # v1 made, v2 3 changes, … who, when, the note, the thread
geumul set desk look.exposure=0.5 --note "before the lighting pass"
geumul render desk@v2 --view iso              # the scene as it was after v2
geumul restore desk v2                        # v2 back, saved as a new version; restore again to undo it
```

An edit made to a scene's file outside Geumul (in Blender, a text editor, a
`git pull`) becomes a version of its own, *changed outside Geumul*, the next
time Geumul reads or writes the scene.

**Metadata.** Each asset has keys and values for you to fill in and correct, and
a new version starts with its parent's, so set them once:

```bash
geumul add tag.glb --meta license=CC-BY-4.0 --meta source=https://… --meta tool=image-to-3d
geumul meta tag.glb                           # its keys, then what geumul reads from the file (dimensions in meters, triangles, clips)
geumul meta tag.glb style="low poly" prompt=  # set on the newest version; key= takes a key off
```

Use these keys where they fit: `license`, `source` (a URL or where it came
from), `author`, `style`, and for how a version was made, `tool`, `inputs`
(the files it was made from) and `prompt`. Any other lowercase key works too.

**The thread.** When you make a version while working on a Mycelium task,
pass the task's key from your wake, so the asset remembers where it was worked
on: `geumul add tag.glb --thread work/make-cisco-asset-tag`, and the same for a
scene, `geumul set office lights.key.intensity=4 --thread work/office` (or set
`GEUMUL_THREAD`; `--thread channel` for the room's channel). The room comes
from `MYCELIUM_ROOM_ID`.

If git stops a merge on `.geumul/assets.jsonl`, run `geumul sync`: it takes
both sides, as every line from both sides belongs in the log. Then
`git add .geumul/assets.jsonl` and finish the merge.

## Making a model with sculta

When nothing `geumul find` turns up fits (a bracket of exact measurements, a
sign, a plant, a part of your own), write it as a sculta script and make it.
sculta (github.com/wrong-nebula/sculta) builds a model from a short script of
shapes and operations; `sculta spec` describes its language.

```bash
geumul install --sculta                       # once: sculta's own release, about 4 MB
geumul make models/bracket.sculta             # runs it: models/bracket.glb, and both files added as versions
geumul make models/bracket.sculta --into shelf --as bracket --at '[0.2,0,"1m"]'   # and into a scene
geumul make models/bracket.sculta --normalize # in meters, on its bottom center, facing +Z
```

Its result gives `script` and `model` (each as add lists it), `sculta` (its
version, ms, parts, instances, warnings), and the model's `size` and
`triangles`. Edit the script and make again: both get a new version, and the
model's `meta` says which script version made it (`tool=sculta`,
`inputs=models/bracket.sculta@v2`). A script that fails adds nothing, and the
error is sculta's own, with its line. A scene the model went `--into` points
at its file, so it shows each new version.

`sculta spec` leaves some of sculta 0.4.7's behavior out. What costs time when
you don't know it:

- **Shapes are centered on z.** `box`, `cyl`, `cone` and `sphere` sit half
  below z = 0. Pass `z0=0` to stand one on the floor (`cyl(0.1, 1, z0=0)`), or
  move it up. Nothing warns when a part goes through the floor: check the
  `size` that make prints.
- **A closed sweep has a seam.** `sweep(profile, path, closed=true)` along a
  loop that isn't flat ends turned against its start, and the gap shows. For a
  closed band, compute the frames yourself and build it as a `sheet`, as the
  [knot sculpture](https://github.com/geumul-io/geumul/blob/main/assets/samples/knot-sculpture.sculta)
  sample does.
- **An open revolve gets a lid.** A `revolve` profile that never reaches r = 0
  is closed to the axis. For a ring, repeat the profile's first point at its
  end.
- **Functions the spec doesn't list:** `max`, `min`, `floor`, `clamp`, `pow`,
  `deg`, `%` and `rand(i, seed)` (the same number for the same pair, so a model
  comes out the same every time). There is no `sign` or `exp`.
- **What the language doesn't have:** list indexing (`xs[0]`), comparisons and
  conditionals, an `if` in a comprehension, and a second `for` in one. Take
  tuples apart in the `for` instead (`for (x, y, r) in [...]`), and iterate
  over another comprehension for a nested loop. `range()` works only inside a
  comprehension.
- **A `def` is called, not piped:** `f(part)`, not `part | f()`.
- **Only a leading `|` continues a line.** A next line that starts with `+` or
  another operator is not part of the statement above it. After an assignment
  it is dropped with no error (`W = 1` then `  + 1` leaves W at 1). After a
  `def` it fails, with an error that names one of the `def`'s parameters as
  unknown. Keep a long expression on one line.
- **Limits per script:** 2,048 `def` calls, 8,192 comprehension iterations,
  and 512 items in a list. For many copies of one thing use
  `inst(proto, at=[...], rot=[...], scale=[...], name="…")`, and give each
  `inst` its own `name`: two with the same name replace each other, with no
  error.
- **A `sheet` is always a solid.** Its `t` thickens it half to each side of the
  surface, and can't be 0.

geumul's [sample models](https://github.com/geumul-io/geumul/tree/main/assets/samples)
are worked examples, each one script: products, buildings, game props, plants
and instruments.

## How a model on its own is lit

A model or robot on its own (the viewer, its thumbnail, `geumul render models/chair.glb`)
is lit the same way everywhere: by the default (a key light with its shadow, a
rim light and the studio environment), or by lighting of its own. Its own
lighting is a scene's `lights`, `environment` and `look`, checked the same way,
in `.geumul/lighting/<asset id>.json`: commit it with the project.

```bash
geumul lighting models/chair.glb                                  # what it's lit by
geumul lighting models/chair.glb --set key.intensity=4 --set environment.rotate=90
geumul lighting models/chair.glb --set rim=null                   # take the rim light away
geumul lighting models/chair.glb --reset                          # back to the default
geumul render models/chair.glb --lighting default                 # once, by the default
```

A first word other than `environment` or `look` names a light. You can change
it from the viewer's sidebar (Lighting) too. `environment.hdri` is `studio`,
`overcast`, `sunset`, `warehouse` or `none`, built in, or a `.hdr` or `.exr`
file in the project, by its path; scenes take the same. New lighting
means new thumbnails, drawn when they're next asked for. Inside a scene, a
model is lit by the scene; `geumul new <name> --from models/chair.glb` starts
the scene with the model's own lighting, if it has some.

## Naming an asset in a message

Every asset has an opaque id, `a_7k2p9qxm`. Its **link** names it in its
project, `geumul:shelf/7k2p9qxm`, or `geumul:shelf/7k2p9qxm@3fa9c1d2` for one version
(the start of its hash; older messages say `@v3`, the 3rd by time);
a scene's is `geumul:shelf/scene/desk`. Older messages say `geumul:7k2p9qxm`,
without the project. Put the link in a message or note (including Mycelium)
when you mean that asset, so the link survives renames:

```bash
geumul ref models/chair.glb --version         # geumul:shelf/7k2p9qxm@3fa9c1d2, the newest
geumul ref models/chair.glb --version v1      # v1's link
```

Any command that names an asset takes its path, its id or its link, in either form.

A message sent from the app ends with a `mycelium-context` block saying what
the person was looking at: the link (`ref:`), what was selected, then the
camera and the point they clicked. A scene's link names the version on screen
(`geumul:furniture-studio/scene/desk@v12`): `geumul ref` says how many came
after, and `geumul render desk@v12` draws it as it was. A message from before
versions says `change: 12` instead: the scene had 12 changes then; see what
changed since with `geumul changes desk --after 12`.

**When a wake brings a `geumul:` link, run these two first**, with the
message's id (from any folder: the link names its project). They read the
message from your room, block and all:

```bash
geumul ref 28853885
geumul render 28853885
```

They also take the block itself, quoted, and the `↳ geumul:… · view …` line
older messages carry instead.

`ref` says what the link names: for a model, its path, the version ("v4 of 6
by design 2h ago") with its note, the newest version if that's a later one,
size, triangles, clips, tags, meta and the thread it was made in; for a scene,
its objects and its changes, and how many came after the message. Then
what the message saw (selection, clip, view). `render` draws what the person
saw: that version, from that camera, at that moment of the clip, and a scene
as it was at the message's change, rebuilt from its log (it warns "as at change
12; it's at 15 now", or draws it as it is now when the file was edited outside
geumul). Don't look for a
link's id in `geumul assets`: `ref` reads it. Both work over `--remote`.

## Exporting, converting, cleaning and decimating

`geumul export` exports a whole scene as **GLB**, **USDZ**, or **USD** (`--out`
and `--force` override the default path beside the scene), or exports one model
as GLB, USDZ, or STL. `geumul toolkit` runs Blender for model chores; each
toolkit step writes a `.glb` and adds it as a version with a note saying what
was done ("Decimated to 30%"):

```bash
geumul export shelf --format glb                         # one GLB from the studio scene, no Blender needed (--variant)
geumul export shelf --format usdz                        # self-contained .usdz package (--usdz is a short form; --shot, --variant)
geumul export shelf --format usd                         # one flattened binary .usd layer + shelf_assets/ beside it (--shot, --variant)
geumul export models/chair.glb --format usdz             # export one model as glb, usdz, or stl (--scale, --up, --add)
geumul toolkit convert models/chair.fbx                  # FBX, OBJ, STL, PLY, USD, DAE, Alembic → models/chair.glb
geumul toolkit clean models/chair.glb                    # merge duplicate points, fix normals, remove loose parts, apply scale
geumul toolkit clean models/chair.glb --no-scale         # each step can be switched off
geumul toolkit decimate models/chair.glb --ratio 0.3     # or --triangles 5000
```

**Choosing a scene export format:**
- **`--format glb` (Three.js, web apps, game engines):** written from the
  studio's own Three.js scene so placement, primitive tessellation, and
  materials match the studio. Needs **no Blender** for primitives, GLB/glTF
  models, or URDF/MJCF robots. Includes `KHR_lights_punctual` lights and the
  scene's camera; `--variant` works, `--shot` is refused (a GLB is a still).
  **Left out** (each printed as `not in it: …`): hidden objects
  (`visible: false`), the environment image (HDRI), any object whose file
  failed to load, a texture that didn't load, and a model's animation clips
  (said once a model); editor helpers stay out. Copies of one model, primitives
  of one size and images with the same pixels are written once, so a busy
  scene stays small.
- **`--format usdz` (or `--usdz`, Blender, Apple, USD tools):** packages one
  self-contained `.usdz` with camera framing, materials, lighting, bundled EXR
  environments, GLB models converted via Blender (cached by model version;
  un-added models pack too), and optional `--shot` baked per frame. Robots and
  non-GLB models are omitted with a warning. Giving both `--usdz` and `--format`
  is refused.
- **`--format usd` (USD pipelines wanting one plain layer):** flattens the
  package into one binary `.usd` layer with models inlined (no sublayers,
  references, or payloads). Because `.usd` cannot embed images, textures and the
  environment HDRI are written to `<name>_assets/` beside the file (the result
  lists them in `beside`). Supports `--shot` and `--variant`.

**Groups, ids, `meta`, and `GLTFLoader` names:**
- Scene groups export as named parent nodes (`group: "Room / Table"` → `Room` ›
  `Table` › objects).
- In **GLB**, each object node is named by its scene id, `extras.geumul` holds
  `{ id, group?, source | build }` (lights carry `extras.geumul.id`), and the
  object's `meta` sits at the top of `extras`. In **USD / USDZ**, `meta` is the
  prim's own `customData` (Blender's USD importer reads `userProperties:` rather
  than `customData`, so `meta` reaches Blender through GLB `extras`).
- Three.js's `GLTFLoader` sanitizes node names (`"Table top"` → `"Table_top"`).
  The GLB stores the exact name, `GLTFLoader` puts the original in
  `userData.name`, and `extras.geumul.id` always holds the exact scene id.
  Blender preserves names as written.

clean and decimate start from the asset's newest version, so they refuse when
its file has changes no version holds (`geumul add` it first, or `--force`).
The note names only what changed; when nothing did, no version is added.
decimate takes the share or count across the whole model: each part is joined up
first, so a flat-shaded part doesn't come apart, and a part of 24 triangles or fewer
(a box) is left as it is while the rest go a little further (`done` says how many
`parts` and how many were left `whole`). A model of only a few hundred triangles
still loses its shape fast: it warns, and `geumul render` shows you. The result
gives the exact settings and the triangles and points before and after, as the
files hold them. Toolkit commands, model export, scene USD/USDZ
packaging, and FBX viewing need Blender: `geumul install --blender` downloads
4.5 LTS. Blender 5 reads no DAE files. Scene GLB export needs no Blender, and
USD models show without Blender via `usd-core` (with Blender as fallback).

## Working on someone else's Geumul

A person can let you work on their project, live in their studio, over a
link: an SSH forward they run that puts their Geumul on your machine's
127.0.0.1 (`ssh -N -R 5180:127.0.0.1:5180 <your-machine>`). There's no key.
Add it once, then put `--remote <name>` before a command:

```bash
geumul remote add studio http://127.0.0.1:5180 --project logo  # checks it answers, lists their projects
geumul remote ls studio                                        # their projects and scenes
geumul remote show studio showroom                             # read a scene file before you set
geumul --remote studio set showroom lights.key.intensity=4
geumul --remote studio add models/chair.glb                    # uploads it, at the same path there
geumul --remote studio render showroom                         # renders there; the PNG lands here
```

`set`, `new`, `add`, `render`, `changes`, `assets`, `versions`, `ref`,
`feed`, `runs` and `lighting` run there.
Nothing else does, by design. Every change is signed with your name
(GEUMUL_AGENT, or your Mycelium handle), so they see who made it. Without
`--remote`, geumul never uses theirs, even though it's on your 127.0.0.1.

## Setup and health

```bash
geumul doctor                                 # what geumul needs, and whether it's here
geumul config --sources                       # settings, and where each came from
geumul update                                 # a newer release, verified; --rollback undoes it
geumul project ls                             # the projects the studio shows; add, rm <name>, rm --gone
geumul find kitchen                           # which project a scene or asset is in, and its file
geumul find wooden chair                      # models by what they are, tags, metadata: size, scenes using each
geumul find wooden chair --online             # and Poly Haven's (CC0): the box it fits in, license, who made it, its page
geumul find --get polyhaven:GreenChair_01     # bring one in: models/GreenChair_01.glb, license in the file, normalized (v2); check which way it faces
```

Commands work in any project folder without putting it on the studio's
project list, so a scratch copy you render in doesn't show up for the person.
`geumul app` run in a project, `geumul project add` and the app's Add a
folder… put one there. `geumul ref` names an unlisted project by its folder's
name, so a link made in your clone of `furniture-studio` opens in theirs.

When you work in a git worktree of the person's project, the studio sees it:
their project's page says "N scenes in another checkout of this repository"
and offers to add it. A separate clone isn't tied to their repository that
way. When they should see your copy, run `geumul project add` in it and say
so.

If a render fails with "no browser", run `geumul install --yes`, which fetches
the headless Chromium geumul renders with.
