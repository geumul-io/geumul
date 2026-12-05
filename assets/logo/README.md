# The 3D logo

그물 ("net"): 그 as translucent bojagi cloth, 물 as a wireframe mesh. It is the
same geometry as the 2D mark (`docs/brand/`, `web/src/assets/brand/`), built in
Blender from `build.py` and rendered in Cycles.

| File | What |
|---|---|
| `geumul-logo-3d.png` | 1024 px, transparent background |
| `geumul-banner.png` | 2400 × 600, the README header: the mark and the name over a 3D net (`banner_bg.py`) |
| `geumul-logo-turntable.gif`, `-dark.gif` | 8 frames, swinging 35° either side of the hero angle |
| `geumul-logo.glb` | the scene's geometry and materials, for the studio |

Rebuild everything (about a minute on a 6-core CPU, no GPU needed). It needs
Blender, `npm ci` (for the banner's IBM Plex Sans), and either `uv` or Pillow,
fontTools and brotli for `python3`, and says so before rendering
if neither is there. Renders vary slightly from run to run (sampling noise), so
a rebuild won't be byte-identical.

```sh
BLENDER=~/opt/blender-5.2.5-linux-x64/blender assets/logo/make.sh
```

One render:

```sh
blender -b --factory-startup --python assets/logo/build.py -- --out /tmp/logo.png --size 512 --samples 32
```

`--variant` takes `base` (the pick), `sag` (panels that sag in the middle), `fade` (cloth dissolving
into wire from 그 to 물, render only) and `ink` (black wire, red knots).

**What the GLB can't carry:** the cloth's translucency and weave bump are
Cycles shader nodes, so the GLB has plain alpha-blended patches. The fade
variant exists only in renders.

`build.py` imports Blender's `bpy`, so like every Blender script it stays apart
from the TypeScript code.
