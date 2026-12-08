# App icon source

The app icon is the glyph (`glyph.png`: 그, cut from the 3D 그물 render with
transparency) on its own plate of hanji paper, the warm white of the 조각보
cloth the mark is made of. It's drawn to Apple's macOS template: a 1024
canvas, the plate a continuous-corner rounded square 824 wide, inset 100,
with the glyph centered on it. `icon.svg` is that plate, written by the script
below.

macOS 26 puts any app icon that isn't that rounded-square shape on a gray
plate of its own. An icon whose corners are transparent, like the bare 그물
the app used to ship, gets one. Drawing our own plate is what keeps it off.

The approach, and the script, are Mycelium's (mycelium-io/mycelium#1770).

Only 그 is on the icon: 물's thin wireframe blurs into texture below about
64 px, where most icons are seen. 그 alone is the small mark already (the
favicon, the title bar); 그물 together stays where there's room.

## Rebuilding the icons

```bash
cd geumul-desktop
npm ci
node scripts/app-icon.mjs
```

It writes `icon.svg`, renders it at 1024, runs `tauri icon` on that, and keeps
the files `tauri.conf.json` bundles: `icon.icns` and the PNGs. It compresses
the PNGs with the repository's `npm run optimize-png`. The tray icon
(`tray-template.png`) is separate and isn't touched.

`node scripts/app-icon.mjs --plate dark --out /some/where.png` renders one of
the other plates in the script (`dark`, `indigo`) to look at, and writes
nothing else.
