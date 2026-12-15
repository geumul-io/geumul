# Spike: how fast can an agent render?

Throwaway code to answer one question before geumul is built: is rendering
fast enough for an agent's loop of change, render, look? It times Blender
headless (cold and kept warm) and three.js in headless Chromium on the same
scene. None of this is the product.

- `blender/`: `render.py` renders a GLB or a scene built in code;
  `server.py` keeps one Blender up and takes jobs over a Unix socket;
  `export.py` writes a GLB for the web side; `bench.py` times it all;
  `test_server.py` is a smoke test for the warm server.
- `three/`: the same net scene in three.js, rendered by Playwright in
  headless Chromium (`render.mjs`), timed by `bench.mjs`. It can also load a
  GLB that Blender exported.

## Setup

Blender 5.2.5 LTS, the official Linux tarball, checked against its sha256 and
unpacked into `~/opt`. Nothing is installed system-wide:

```sh
cd ~/opt
curl -LO https://download.blender.org/release/Blender5.2/blender-5.2.5-linux-x64.tar.xz
tar xf blender-5.2.5-linux-x64.tar.xz
export BLENDER=~/opt/blender-5.2.5-linux-x64/blender
```

three.js 0.187 and Playwright 1.65.2 (`cd three && npm install`). Playwright
1.65.2 uses Chromium build 1255; `npx playwright install chromium` fetches it if
it's missing.

Machine: Ryzen 5 5600X (6 cores, 12 threads), 62 GB RAM, **no GPU**. Every
number below is a CPU number. Blender's Workbench and Eevee draw through Mesa's
llvmpipe; Chromium's WebGL runs on SwiftShader. A real GPU would make Eevee and
three.js much faster and Cycles somewhat faster.

## Run it

```sh
# Blender, cold: one process per render
$BLENDER -b --factory-startup --python blender/render.py -- model.glb out.png --engine cycles
$BLENDER -b --factory-startup --python blender/render.py -- builtin:net out.png --engine eevee --transparent

# Blender, warm: one server, many jobs
$BLENDER -b --factory-startup --python blender/server.py -- /tmp/geumul.sock &
python3 blender/client.py /tmp/geumul.sock '{"model": "builtin:net", "out": "/tmp/net.png", "engine": "cycles", "transparent": true}'

# Blender -> GLB -> three.js
$BLENDER -b --factory-startup --python blender/export.py -- builtin:net /tmp/net.glb
node three/render.mjs /tmp/net-three.png --glb /tmp/net.glb

# Benchmarks and the smoke test
python3 blender/bench.py model.glb outdir
python3 blender/bench.py builtin:net outdir --transparent
node three/bench.mjs outdir [--glb /tmp/net.glb]
python3 blender/test_server.py model.glb
```

## Results

How each column is timed:

- **Cold** runs from spawning the process until it exits.
- **Warm** runs from sending a job until the reply comes back, on a server or
  page that is already up.
- **Warm later** is the median of the 2nd to 6th warm jobs (2nd and 3rd for
  Blender).
- Blender uses 16 samples for Eevee and Cycles, and Cycles adds
  OpenImageDenoise.
- A **sheet** is an 8-view turntable: 8 tiles of 512px, saved as one
  2048×1024 PNG.

### The logo scene: a net built in code, 1024px, transparent background

| renderer | cold | warm, 1st job | warm, later |
|---|---:|---:|---:|
| three.js, built in code | 1.73 s | 1.32 s | **0.14 s** |
| three.js, loading Blender's GLB | 1.78 s | 1.35 s | **0.16 s** |
| Blender Workbench | 0.96 s | 0.48 s | 0.31 s |
| Blender Eevee | 3.12 s | 2.46 s | 3.35 s |
| Blender Cycles | 5.45 s | 4.90 s | 4.90 s |
| Blender Workbench, sheet | 1.45 s | 0.80 s | 0.78 s |
| Blender Eevee, sheet | 19.30 s | 19.60 s | 19.32 s |
| Blender Cycles, sheet | 10.75 s | 10.11 s | 10.13 s |

Blender builds the net in 0.12 s and exports it as a 318 KB GLB in 0.19 s.

### A real model: Spot robot GLB (3d-playground), 1024px, grey background

| renderer | cold | warm, 1st job | warm, later |
|---|---:|---:|---:|
| Blender Workbench | 1.01 s | 0.47 s | 0.30 s |
| Blender Eevee | 2.58 s | 1.96 s | 2.84 s |
| Blender Cycles | 4.77 s | 4.33 s | 4.35 s |
| Blender Workbench, sheet | 1.66 s | 1.01 s | 0.99 s |
| Blender Eevee, sheet | 18.52 s | 18.62 s | 18.46 s |
| Blender Cycles, sheet | 9.47 s | 8.78 s | 8.80 s |

Importing the GLB takes 70–85 ms.

### Fixed costs

| | |
|---|---:|
| Blender, start and exit with no work | 0.42 s |
| Blender server, spawn to ready | 0.41 s |
| Chromium + page, launch to ready | 0.15 s |
| three.js first frame (shader compile, environment map) | ~1.2 s |
| Eevee's very first render on a machine (shader compile, cached on disk after) | ~12 s |

## What it says

1. **For Blender, keeping it warm barely matters.** Blender starts in
   0.4 s, and the render is 95–100% of a warm job. A daemon still helps an
   agent in other ways (one place for errors, a loaded scene to edit), but
   not for speed. Speed comes from the engine and the sample count.
2. **Keeping three.js warm matters a lot: 0.14 s instead of 1.7 s.** Most
   of the cold cost is compiling shaders and building the environment map on
   the first frame. A studio page that stays open pays that once.
3. **Without a GPU, Cycles beats Eevee.** Eevee runs on a software
   rasteriser here, so Cycles at 16 samples with denoising is quicker and
   looks better. On a machine with a GPU, expect the opposite.
4. **What a turntable sheet costs depends on the engine.** Cycles' cost
   follows pixel count: 8 tiles of 512px are twice the pixels of one 1024px
   still, and take about twice as long (~10 s). Eevee pays about 2.4 s for
   every view whatever its size, so 8 views take 19 s. Workbench does all 8
   in under 1 s.
5. **The hybrid round trip works.** Blender builds the net, exports it as a
   GLB with modifiers applied, and three.js loads and renders it in 0.16 s
   warm, with the same materials and framing.

![The net at 1024px in Workbench, Eevee, Cycles and three.js](net-compare.png)

*Left to right: Blender Workbench, Eevee, Cycles, then three.js (built in
code). Transparent backgrounds are shown on grey. Workbench's flat studio
light makes it darker. three.js turns the icosphere to a slightly different
angle, because its icosahedron starts in a different orientation from
Blender's.*

For the split: three.js is fast enough for every edit and live preview
(about 7 frames a second even on CPU). Workbench is the quick check on the
Blender side. Cycles is the final render the agent waits a few seconds for.
Eevee is only worth it with a GPU.

## What broke, and the fixes

- **Workbench drew glTF models grey.** The glTF importer wires color into
  the Principled BSDF, which Workbench ignores; it uses the material's viewport
  color, a vertex color layer or a texture, one for the whole scene.
  `render.py` copies base colors across and picks the Workbench color mode
  from how the materials are wired (Spot uses vertex colors).
- **Framing to the bounding box left round subjects small.** It now frames
  to the farthest vertex, with 15% padding.
- **The front-on still hid the shape.** Stills now use a three-quarter view
  (-35°, 20° up).
- **three.js looked slow (1 s per frame) until the environment map was
  cached.** It was being rebuilt for every job, on SwiftShader.
- **WebGL timings lie unless you force a sync.** `gl.finish()` returns
  before SwiftShader has drawn anything, so the render showed up in the PNG
  encode time. Reading back one pixel fixes it.
- **Eevee's later warm jobs are slower than its first** (2.8–3.4 s against
  2.0–2.5 s), on both scenes. Not explained yet. A guess: shader recompiles,
  because each job removes and rebuilds the materials.
- Headless Chromium needs `--enable-unsafe-swiftshader` for WebGL without a
  GPU.
- Cycles prints `CUEW initialization failed` because there's no CUDA. It's
  harmless.

## Carry into the real code

The spike stays a draft for reference. These parts go into geumul when the
renderer is built:

- **The Blender job server** (`blender/server.py`): one warm Blender taking
  jobs over a Unix socket, resetting the scene between jobs (the leak check
  fails without the reset).
- **Framing to the farthest vertex**, with 15% padding, from a
  three-quarter view (-35°, 20° up).
- **The cached environment map** in three.js: built once per page, not per
  job. It's most of the 1 s → 0.14 s.
- **The grey-Workbench fix**: copy glTF base colours to the viewport colour,
  and pick Workbench's colour mode from how the materials are wired.
- **Reading back one pixel** to time WebGL honestly.
- Found later, in the app shell (PR #2): SwiftShader drops a whole line
  segment that crosses behind the camera instead of clipping it. Long lines
  (grids, wireframes) have to be drawn in short pieces to render headless.

## Not checked

- Any GPU: these are CPU numbers only.
- Textured models: none of the test models use image textures, so
  Workbench's texture mode and texture handling in the GLB round trip are
  untested.
- Larger scenes: the largest test model is Spot (about 1 MB).
- Whether three.js and Cycles can be made to look closer. They are near
  enough here: the same colors and framing, with three.js lighting as an
  approximation of Blender's.
