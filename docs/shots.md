# Shots

A shot is a camera move, or any change over time, written in the scene file:
keys on the scene's own fields, by the path `geumul set` names them with. The
studio's Shots tab, `geumul shot` and a render all read the same section, and
all play it with the same function (`sceneAt` in web/src/scene/shots.ts,
`scene_at_time` in geumul-cli's scene/shots.py), held to the same cases in
`schema/shots.json`.

## The camera's place

A scene's camera frames the scene by `view` and `fit`, or stands somewhere:

```jsonc
"camera": { "at": [1.2, 0.9, 2], "target": [0, 0.4, 0], "fov": 35 }
```

`at` and `target` are lengths, in the file's units or with their own (`"44cm"`).
With `at`, `geumul render <scene>` draws from there, looking at `target`, or
at the middle of the scene when there's none. `view` and `fit` still frame
what's drawn by angle: `--view`, a sheet, a turntable and a variants lineup.
They're the same numbers a message's `mycelium-context` block gives as
`view: from … to … at …°`, so `geumul shot … key camera <t> --from <message id>`
(or `--from studio`) keys a view someone sent.

## In OpenUSD (`.scene.usda`)

In 0.1.4+, shots live in the scene's entry layer (`scenes/<name>.scene.usda`)
as a `variantSet "shot"` on `/World`, referencing `base.usda`:

```usda
over "World" (
    prepend references = @./demo/base.usda@
    prepend variantSets = "shot"
)
{
    variantSet "shot" = {
        "push-in" (
            customData = {
                dictionary geumul = {
                    string shot = '{"duration":8.0,"tracks":{"camera.at":[{"t":0.0,"value":[-0.95,0.16,1.55]},{"t":8.0,"value":[0,0.2,0.4]}]}}'
                }
            }
        ) {
            over "Camera"
            {
                custom double3 xformOp:translate
                double3 xformOp:translate.timeSamples = {
                    0: (-0.95, 0.16, 1.55),
                    192: (0, 0.2, 0.4),
                }
            }
        }
    }
}
```

**Editing shot keys in other USD tools.** Keyframes edited in another USD tool
(transforms, lights, materials, camera `fov`, environment, and shot time
samples) read back into Geumul automatically. Camera or spot light `target` and
directional light `direction` stay as written, since USD stores them as
rotations.

**Baking a shot to `.usdz`.** `geumul export <scene> --usdz --shot <name>`
bakes the shot's curves into per-frame USD time samples inside one portable
`.usdz` file.

## The logical schema (`shots`)

`geumul set`, `geumul shot`, the studio API, and legacy 0.1.3 `.scene.json`
scenes address shots with the same field structure:

```jsonc
"shots": {
  "push-in": {
    "duration": 8,                    // seconds, more than 0, up to 3600
    "fps": 24,                        // a whole number from 1 to 120; 24 when left out
    "markers": [{ "t": 0.8, "label": "logo lands" }],
    "tracks": {
      "camera.at":            [{ "t": 0, "value": [-0.95, 0.16, 1.55] }, { "t": 8, "value": [0, 0.2, 0.4] }],
      "objects.chair.rotate": [{ "t": 2, "value": [0, 0, 0] }, { "t": 6, "value": [0, 90, 0] }],
      "lights.key.intensity": [{ "t": 0, "value": 40 }]
    }
  }
}
```

- **Names** follow a scene's: letters, digits, `-` and `_`, starting with a
  letter or digit, since they go in links and file names. `add`, `ls`, `rm`,
  `key` and `unkey` are `geumul shot`'s own words, so no shot is called that.
- **A track** is the whole field at a path, never one part of it:

  | Owner | Fields |
  | --- | --- |
  | `camera` | `at`, `target`, `fov`, `background` |
  | `objects.<name>` | `at`, `rotate`, `scale`, `visible`, `material` |
  | `lights.<name>` | `color`, `intensity`, `at`, `direction`, `target`, `angle` |
  | `materials.<name>` | `baseColor`, `roughness`, `metallic`, `emissive`, `emissiveStrength`, `opacity` |
  | `environment` | `intensity`, `rotate` |
  | `look` | `exposure` |

  Not what changes what's loaded (a `source`, a `build`) or the frame's size.
  The object, light or material has to be in the scene.
- **A key's value** is read as its field is: a length may carry its unit, a
  color is hex, and a value out of the field's range is an error at the key.
- **Times** are seconds from the shot's start, the same seconds as
  `render --at`, and keys come in time order. A key or a marker past the end
  only warns, so a shot can be made shorter.
- **Variants** can't hold shots.

Each problem is one line, at its path: `shots.push-in.tracks["camera.at"].1.value: must be a list of three: [x, y, z]`.

## How a track moves

Numbers, lists of numbers (each part on its own) and colors (in linear light)
move on one smooth curve through all of a track's keys: a cubic that never
overshoots a key (Fritsch–Butland), so an intensity never dips below 0 and a
fov stays in its range. It eases out of the first key and into the last, and
goes through the ones between without stopping when the move carries on past
them. One curve per track, not an ease per key: easing at every key stops the
camera dead at each one.

`true`/`false`, names (a material, a spot light's target object) and anything
mixed hold until the next key. Before the first key and after the last, a track
holds that key's value; a field with no track is the scene's own.

A rotation is plain degrees on each axis: from 350 to 10 turns the long way
round (340°), and 0 to 360 is a full turn.

## From the command line

```bash
geumul shot demo                                    # its shots (--json too)
geumul shot demo add push-in --duration 8 [--fps 24]
geumul shot demo rm push-in
geumul shot demo push-in                            # its tracks and keys
geumul shot demo push-in key camera.at 2.5 '[1,0.5,2]'
geumul shot demo push-in key camera.at 2.5          # no value: the scene's own camera.at now
geumul shot demo push-in key camera 2.5 --from studio   # at, target and fov from the studio's camera
geumul shot demo push-in unkey camera.at 2.5        # one key; without a time, the whole track
geumul set demo shots.push-in.duration=8            # set works on any of it
```

Each write is one scene change, numbered and signed, like `set`'s, and the
studio shows it at once. A key at a time that has one replaces it. `--from
studio` asks the running `geumul app` for the camera the studio has open on
the scene, and says so when it isn't open there. Over `--remote`, it's theirs.

## For the page

The studio sends each gesture as one edit on the scene's set route, so it's one
change, the same one `geumul shot … key` makes:

- a key added, moved or removed: `{ path: 'shots.push-in.tracks["camera.at"]', value: <the whole key list, in time order> }`
- the length: `{ path: "shots.push-in.duration", value: 8 }`
- a track's last key removed: `{ path: 'shots.push-in.tracks["camera.at"]', remove: true }`

`GET /api/projects` lists each scene's shots with its project (`shots`: by
scene name, each shot's `name` and `duration`), for Home, the scene list and the
project's Shots view.

## In the studio

The outliner lists a scene's shots, and **New shot** starts one (5 s, 24 fps).
Opening one (`?shot=push-in`) puts its timeline under the viewport and draws the
scene as `sceneAt` has it at the playhead, through the shot's camera.

- **The camera.** Orbiting by hand leaves the shot's camera for **Free view**.
  **Key this view** keys `camera.at`, `target` and `fov` at the playhead and
  goes back to the shot's camera, now through the new key; **Back to shot
  camera** goes back without keying.
- **Key** keys a field of what's selected, an object's or a light's, with the
  value it has at the playhead.
- **An edit to a field the shot keys** (a handle, a field in Properties) sets
  its key at the playhead, rather than the scene's own value, which the shot
  would hide. A field the shot doesn't key is edited as always.
- **Keys** move by dragging, snapped to frames, and go with Delete; the last
  key of a track takes the track with it. **Length** is the shot's `duration`.
- A message sent with a shot open says `shot: push-in at 2.5 s` in its context block.

## Rendering a shot

```bash
geumul render arm --shot push-in              # a tile at each key's time, one sheet: .geumul/renders/arm.push-in.keys.png
geumul render arm --shot push-in --at 2.5     # one frame, from the shot's camera
geumul render arm --shot push-in --video      # the shot as an MP4 (--gif for a GIF)
geumul render 28853885                        # the frame a message names (its id, or its context block)
```

A frame is the scene as the shot has it then, seen from the shot's camera
(`camera.at` and `camera.target` at that time), unless `--view` says otherwise.

`--video` and `--gif` draw a frame every 1/fps s of the shot: all of it, or
`--from 1 --to 3` for part of it, with `--draft` for half size. Each frame's
time goes to stderr as it's drawn. The file is `renders/<scene>/<shot>.mp4` in
the project, added as its next version, as `geumul add` would: the note says
the scene change it was made at ("Rendered at change 14 · 1 to 3 s of 8 s"),
`--note` gives another, and `--thread` (or `GEUMUL_THREAD`) ties it to a task.
The studio's Render button, on an open shot, does the same: a draft, unless
Full size is picked. Sheets and frames are for looking, and stay in
`.geumul/renders`.
