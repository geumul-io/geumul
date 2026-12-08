// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Mycelium Contributors
//
// From mycelium-desktop/scripts/app-icon.mjs (mycelium-io/mycelium#1770). Changed for
// geumul: the plate is geumul's, the glyph is 그 from the 3D mark, Playwright and
// optimize-png are the repository's own, and the files kept are those geumul's
// tauri.conf.json bundles.

// Build the app icon on Apple's macOS template, then every size the app ships.
//
//   cd geumul-desktop && npm ci && node scripts/app-icon.mjs
//   node scripts/app-icon.mjs --plate dark --out /some/where.png   (a look at another plate, nothing else written)
//
// macOS 26 puts an icon that isn't Apple's rounded-square shape on a gray plate. So
// the icon is the glyph (src-tauri/icons/source/glyph.png: 그, cut from the 3D 그물
// render with transparency, 물's thin lines being too fine at icon sizes) on its own plate: a 1024 canvas, the plate a continuous-corner rounded
// square 824 wide inset 100, the glyph centered on it. This writes the plate as
// source/icon.svg, renders it at 1024, runs `tauri icon` on that and keeps the files
// tauri.conf.json bundles (the .icns and the PNGs). The tray icon is its own, and isn't
// touched.

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DESKTOP = path.resolve(HERE, "..");
const ROOT = path.resolve(DESKTOP, "..");
const ICONS = path.join(DESKTOP, "src-tauri/icons");
const SOURCE = path.join(ICONS, "source");
const { chromium } = await import(path.join(ROOT, "node_modules/playwright/index.mjs"));

/** Plates: a soft light from the top, and a faint rim so a plate holds on a desktop of its colour. */
const PLATES = {
  /** Hanji paper, the warm white of the 조각보 cloth the mark is made of (the one shipped). */
  paper: { stops: [[0, "#fbf8f1"], [0.6, "#f1ebdf"], [1, "#e3dac9"]], rim: "rgba(60,45,20,0.16)" },
  /** The logo's ink. */
  dark: { stops: [[0, "#2a2e36"], [0.6, "#1b1e24"], [1, "#101216"]], rim: "rgba(255,255,255,0.14)" },
  /** The logo's indigo, deepened. */
  indigo: { stops: [[0, "#4a6fc4"], [0.6, "#2c4a92"], [1, "#1a2f66"]], rim: "rgba(190,210,255,0.22)" },
};
const SHIPPED = "paper";

/** Apple's grid on a 1024 canvas. */
const CANVAS = 1024;
const INSET = 100;
const SIZE = CANVAS - INSET * 2;
/** The glyph (335 × 461, cut to its edges) centered, 500 tall: about 60% of the plate. */
const GLYPH = { width: 364, height: 500 };
GLYPH.x = (CANVAS - GLYPH.width) / 2;
GLYPH.y = (CANVAS - GLYPH.height) / 2;

/** A superellipse (n = 5), close to Apple's continuous corner, as a path. */
function squircle(x, y, size, n = 5, steps = 360) {
  const r = size / 2;
  const points = [];
  for (let i = 0; i < steps; i++) {
    const t = (i / steps) * Math.PI * 2;
    const c = Math.cos(t);
    const s = Math.sin(t);
    points.push([x + r + r * Math.sign(c) * Math.abs(c) ** (2 / n), y + r + r * Math.sign(s) * Math.abs(s) ** (2 / n)]);
  }
  return "M" + points.map((p) => p.map((v) => v.toFixed(2)).join(",")).join("L") + "Z";
}

function plateSvg(glyphHref, plate) {
  const shape = squircle(INSET, INSET, SIZE);
  const stops = plate.stops.map(([at, color]) => `<stop offset="${at}" stop-color="${color}"/>`).join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${CANVAS}" height="${CANVAS}" viewBox="0 0 ${CANVAS} ${CANVAS}">
  <defs>
    <radialGradient id="plate" cx="0.5" cy="0.2" r="0.95">${stops}</radialGradient>
    <linearGradient id="sheen" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fff" stop-opacity="0.10"/><stop offset="0.45" stop-color="#fff" stop-opacity="0"/></linearGradient>
    <clipPath id="shape"><path d="${shape}"/></clipPath>
  </defs>
  <path d="${shape}" fill="url(#plate)"/>
  <path d="${shape}" fill="url(#sheen)"/>
  <g clip-path="url(#shape)"><image href="${glyphHref}" x="${GLYPH.x}" y="${GLYPH.y}" width="${GLYPH.width}" height="${GLYPH.height}"/></g>
  <path d="${shape}" fill="none" stroke="${plate.rim}" stroke-width="3"/>
</svg>
`;
}

async function render(plate, png) {
  // The glyph inlined, so the page needs no file access.
  const glyph = "data:image/png;base64," + fs.readFileSync(path.join(SOURCE, "glyph.png")).toString("base64");
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: CANVAS, height: CANVAS } });
  await page.setContent(`<html><body style="margin:0">${plateSvg(glyph, plate)}</body></html>`);
  await page.screenshot({ path: png, omitBackground: true, clip: { x: 0, y: 0, width: CANVAS, height: CANVAS } });
  await browser.close();
}

const args = process.argv.slice(2);
const opt = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const look = opt("--plate");
if (look) {
  if (!PLATES[look]) throw new Error(`--plate is one of ${Object.keys(PLATES).join(", ")}`);
  const png = opt("--out") ?? path.resolve(`icon-${look}.png`);
  await render(PLATES[look], png);
  console.log(png);
  process.exit(0);
}

// The SVG as a source anyone can open, beside the glyph it points at.
fs.writeFileSync(path.join(SOURCE, "icon.svg"), plateSvg("glyph.png", PLATES[SHIPPED]));

// The 1024 PNG is only the input to `tauri icon`, so it isn't kept.
const out = fs.mkdtempSync(path.join(os.tmpdir(), "geumul-icon-"));
const png = path.join(out, "icon-1024.png");
await render(PLATES[SHIPPED], png);

// Every size, then only the ones the app bundles.
execFileSync("npx", ["tauri", "icon", png, "--output", out], { cwd: DESKTOP, stdio: "inherit" });
const PNGS = ["32x32.png", "128x128.png", "128x128@2x.png", "icon.png"];
for (const name of [...PNGS, "icon.icns"]) {
  fs.copyFileSync(path.join(out, name), path.join(ICONS, name));
}
fs.rmSync(out, { recursive: true, force: true });

// Losslessly smaller, as every committed PNG should be.
execFileSync("npm", ["run", "optimize-png", "--", ...PNGS.map((name) => path.join(ICONS, name))], {
  cwd: ROOT,
  stdio: "inherit",
});
console.log(`Wrote ${path.relative(process.cwd(), ICONS)}: the .icns and the PNGs, from source/icon.svg`);
