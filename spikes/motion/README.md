# Spike: a UI trailer, Rex-style

Throwaway code. It answers one question: can geumul film its own UI the way
almonk's Rex trailer did? That means a screenshot on a 3D display with real
subpixels and glass, a camera move, lens passes, and frames rendered on a
virtual clock to video. Nothing here is product code.

The result is an 8 s, 1920 × 1080, 24 fps clip. It pushes in on geumul's
studio with the logo scene open, an agent's `geumul set` lands in the log,
and the camera ends close enough to see the RGB stripes in "2.5 → 6".

## How it works

| File | What it does |
|---|---|
| `capture.mjs` | Takes the twin: two 2880 × 1800 stills of the studio, before and after `geumul set logo lights.key.intensity=6`, through Playwright. It also finds where the log line landed. |
| `graph.json` | The whole trailer as data: the display material's nodes, the camera keys and the post passes, each with its params. |
| `src/stage.js` | three.js. It puts the twin on a 16:10 plane under one fixed display shader whose uniforms come from the material nodes. Then it runs the passes. |
| `render.html`, `record.mjs` | The renderer page, and the recorder that steps it on a virtual clock. Frame *n* is drawn at *t = n / 24* and read back as a PNG. |
| `index.html`, `src/editor.jsx` | The graph in React Flow: every param editable, the preview and per-pass thumbnails re-rendering as you type. |
| `sheet.py` | Lays the six passes out as one sheet. |
| `motion.html`, `src/motion.jsx`, `src/tracks.js` | **Motion mode, a shell:** the studio's frame with a fourth mode. It has a shot's timeline of keyframes (camera rig, twin frames, pass params), the pass graph with keyed params moving as you scrub, the camera rig from above and from the side, and a property panel with the keys, the eases and the scene-file JSON. The preview is the trailer's own MP4, scrubbed in sync. Space plays, ← → step a frame. The data is mock data; nothing is wired to geumul. |

**The display.** Each display pixel is `floor(uv · 2880×1800) + 0.5`, and it is
split into R, G and B stripes with a gap and lit rows. The stripes fade out as
a display pixel gets small on screen (`1 − smoothstep(0.06, 0.18, fwidth(px))`),
so the mask shows close up and never shimmers further out. A cursor blinks on
the virtual clock after the log line lands. On top of that is glass: sheen, a
rim, a Gaussian pool of warm light, and Fresnel `pow(1 − N·V, 4)`. The display
writes linear light to a half-float target, with each pixel's distance from the
lens in alpha.

**The passes** are scene, circle of confusion (from the distance in alpha),
depth of field (a disc gathered on a golden-angle spiral, 96 taps, where a
sample only spills as far as its own disc reaches), bloom (per channel, ¼ size,
three blurs), and final (exposure, shoulder, vignette, sRGB, grain).

**The camera** is a Catmull-Rom spline through four keys, with the whole move
eased in and out. The focus point moves with it, from the logo to the log line.

## Run it

```sh
npm install                                  # in spikes/motion
npx vite &                                   # serves the pages on 127.0.0.1:5196
node capture.mjs http://127.0.0.1:5190/ <project with scenes/logo.scene.json>
node record.mjs                              # 192 frames into out/
ffmpeg -framerate 24 -i out/f%04d.png -c:v libx264 -pix_fmt yuv420p -crf 23 trailer.mp4
node record.mjs http://127.0.0.1:5196/render.html out/sheet --sheet 5.0
uv run --with pillow --with fonttools --with brotli python3 sheet.py out/sheet out/passes.png
# the graph editor: http://127.0.0.1:5196/
# Motion mode, the shell: http://127.0.0.1:5196/motion.html
```

`capture.mjs` needs a geumul server (`geumul app --port 5190`), and runs
`geumul set` on the project you give it. Use a scratch copy.

## What it cost, on this box (Ryzen 5600X, no GPU: Chromium on SwiftShader)

| | |
|---|---|
| a frame, 1920 × 1080, all passes, 96 DoF taps | **~1.0 s** of GPU work, plus ~0.1 s to encode the PNG |
| the whole clip, 192 frames | 3 min 36 s |
| capture, two stills at 2880 × 1800 | 8 s, most of it waiting for the studio to load |
| encode, x264 CRF 23 | ~5 s |

- **The cost is in the GPU work, not in the calls.** `renderFrame` returns
  in 1 ms. The frame is only really drawn when something reads it back, so
  `readPixels` is where the second goes.
- **Timing a WebGL render without a readback measures nothing.** The
  editor's first timing said 171 ms for seven renders; with a one-pixel
  readback it says 7.9 s.
- **A real GPU** would make all of this near real time.

## Notes for `geumul render` (@coder)

- **The virtual clock is just a parameter.** `renderFrame(t)` is a pure
  function of the graph and *t*, with no `requestAnimationFrame` and no
  `Date.now()`, so frames come out identical however slow they are. Keep
  scene state a function of time and recording is a loop.
- **Read frames back with `canvas.toDataURL`**, with `preserveDrawingBuffer`
  set. It costs 70-150 ms at 1080p. A Playwright screenshot of the page costs
  about the same, but it also captures whatever else is on the page.
- **three r187 and `glslVersion: GLSL3`.** With it set, three declares no
  fragment output, so `gl_FragColor` is undefined. Leave it unset: three
  compiles as GLSL ES 3.00 anyway and still defines it.
- **The `fwidth` trick** keeps any texture-space pattern (grids, masks,
  wireframes) from shimmering as the camera moves. It's useful well beyond
  displays.
