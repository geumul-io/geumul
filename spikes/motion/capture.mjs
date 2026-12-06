// Capture the "twin": stills of geumul's own studio, before and after an
// agent's `geumul set`, at 1440x900 CSS px and 2x (2880x1800 device pixels,
// the same density as the Rex trailer's display).
//
//   node capture.mjs <app url> <project dir> [out dir]
//
// The project must hold scenes/logo.scene.json. The script edits it with
// `geumul set` between shots and puts the old value back at the end.

import { chromium } from "playwright";
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve, dirname, basename } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const [url = "http://127.0.0.1:5190", project, out = resolve(here, "public/frames")] = process.argv.slice(2);
if (!project) {
  console.error("usage: node capture.mjs <app url> <project dir> [out dir]");
  process.exit(2);
}
const geumul = resolve(here, "../../bin/geumul.mjs");
const set = (kv) => execFileSync("node", [geumul, "set", "logo", kv], { cwd: project, stdio: ["ignore", "ignore", "inherit"] });

mkdirSync(out, { recursive: true });
const browser = await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2, colorScheme: "dark" });
await page.addInitScript(() => localStorage.setItem("geumul:theme", "dark"));
const slug = basename(resolve(project));
await page.goto(`${url}studio/${slug}/logo`);
await page.waitForTimeout(4000); // the GLB, the HDRI and the first frame

const keys = [];
const shot = async (name, note) => {
  const t0 = Date.now();
  await page.screenshot({ path: resolve(out, `${name}.png`) });
  keys.push({ name, file: `${name}.png`, note, ms: Date.now() - t0 });
};

set("lights.key.intensity=2.5");
await page.waitForTimeout(1500);
await shot("before", "key light 2.5");
set("lights.key.intensity=6");
await page.waitForTimeout(1500); // live push, reload, redraw
await shot("after", "agent: key light 2.5 -> 6");

// where the log line landed, in device pixels, for the camera to end on
const log = await page.evaluate(() => {
  const rows = [...document.querySelectorAll("*")].filter((e) => e.children.length === 0 && /2\.5\s*→\s*6/.test(e.textContent || ""));
  const r = rows.at(-1)?.getBoundingClientRect();
  return r ? { x: r.x, y: r.y, w: r.width, h: r.height } : null;
});
writeFileSync(resolve(out, "keys.json"), JSON.stringify({ size: [2880, 1800], dpr: 2, keys, log }, null, 2));
await browser.close();
console.log(resolve(out, "keys.json"));
