// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Mycelium Contributors
//
// From mycelium-frontend/screenshots/capture.ts. Changed for geumul: shotkit
// is a devDependency (github:juliarvalenti/shotkit) rather than a folder of
// the repo; every shot is taken in light and dark; the run ends with a
// contact sheet of them all; `--check` is CI's dry run; the in-progress
// story's director is held, so a shot is the same every run.

/**
 * The app's camera. Drives each entry in the shot manifest against the app
 * running in mock mode (`npm run dev:mock`, so every state renders with no
 * server, no projects and no Chromium of the app's own), optimizes the PNGs,
 * and writes committed assets into docs/screenshots/ and the site repo per
 * `targets.ts`.
 *
 *   npm run screenshots              # boot dev:mock, capture every shot, publish
 *   npm run screenshots library      # a subset, by scene id (both themes) or shot name (library-dark)
 *   npm run screenshots -- --keep    # attach to a dev:mock already running on $PORT
 *   npm run screenshots -- --offline # don't wait on anything off this machine
 *   npm run screenshots -- --check   # CI: capture every shot into a temp folder, publish nothing,
 *                                    # and fail on a shot that can't be taken, one that isn't
 *                                    # committed, or a committed PNG oxipng would shrink >10%
 *
 * The browser work belongs to shotkit, Julia's screenshot utility: booting the
 * mock server, finding a usable Chromium, waiting for a populated frame and
 * driving the page are the same problems whether the caller is this pipeline
 * or an agent at a terminal. What stays here is what is genuinely
 * publication's business: which shots exist, how they are optimized
 * (`optimize.ts`), and where the files land.
 */

import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp, { type OverlayOptions } from "sharp";
import { capture, shutdown } from "shotkit";
// Not among shotkit's exports: its mock-server half, reached by path.
import { ensureMockServer, stopMockServer } from "../../node_modules/shotkit/src/app.mjs";
import { savedLayoutKeys } from "../src/lib/panel-layout.ts";
import { buildSamples } from "../samples/samples.ts";
import { optimizePng } from "./optimize.ts";
import { SCENES, SHOTS, VIEWPORTS, type Shot } from "./shots.ts";
import { DOCS_DIR, SHEET, TARGETS, hasSite, type Target } from "./targets.ts";

function log(msg: string): void {
  process.stdout.write(`[screenshots] ${msg}\n`);
}

/** Raw PNG buffer -> optimized 1x + optional @2x, written to every target. */
async function publish(shot: Shot, raw: Buffer, targets: Target[]): Promise<{ written: string[]; oneX: Buffer }> {
  const scale = VIEWPORTS[shot.viewport].scale;
  const written: string[] = [];
  // The raw capture is at deviceScaleFactor pixel density: that IS the @2x asset.
  // The 1x is it scaled down by that factor. sharp quantizes to a palette;
  // oxipng then shrinks the encoding losslessly.
  const { width = VIEWPORTS[shot.viewport].width * scale } = await sharp(raw).metadata();
  const oneX = await optimizePng(
    await sharp(raw)
      .resize({ width: Math.round(width / scale) })
      .png({ compressionLevel: 9, palette: true })
      .toBuffer(),
  );
  const twoX = targets.some((t) => t.retina) ? await optimizePng(await sharp(raw).png({ compressionLevel: 9, palette: true }).toBuffer()) : undefined;

  for (const t of targets) {
    if (t.optional && !hasSite()) continue;
    await mkdir(t.dir, { recursive: true });
    const base = join(t.dir, `${t.name}.png`);
    await writeFile(base, oneX);
    written.push(base);
    if (t.retina && twoX) {
      const hi = join(t.dir, `${t.name}@2x.png`);
      await writeFile(hi, twoX);
      written.push(hi);
    }
  }
  return { written, oneX };
}

/** One manifest entry -> one shotkit spec. */
function specFor(shot: Shot, baseUrl: string, offline: boolean) {
  const vp = VIEWPORTS[shot.viewport];
  return {
    op: "app",
    baseUrl,
    route: shot.route,
    theme: shot.theme,
    width: vp.width,
    height: vp.height,
    scale: vp.scale,
    // Deterministic fixtures mean the wait can gate on content rather than a
    // timeout; `full` waits out every "rendering…" thumbnail and the socket.
    settle: "full",
    waitFor: shot.waitFor,
    do: shot.actions ?? [],
    // The capture boots a cold dev server: a view's first open compiles it on
    // demand, which can outlast shotkit's 15s default on a runner.
    actionTimeout: 45_000,
    // The theme is read from localStorage before first paint; seed it. Shots
    // share a browser's storage, so each says everything it depends on: the
    // rail open, no folders, no remembered panels or recent commands. A
    // panel group's dragged widths are under the library's own key, not its
    // group id: left in, the studio would start from the last shot's widths.
    storage: {
      ...Object.fromEntries(savedLayoutKeys().map((key) => [key, ""])),
      "geumul:theme": shot.theme,
      "geumul:rail-open": "",
      "geumul:project-folders": "",
      "geumul:palette-recent": "",
      "geumul:studio-docks": "",
    },
    offline,
    stdout: true,
  };
}

/** Every shot in one picture: a row each, light then dark, labelled. */
async function contactSheet(frames: Map<string, Buffer>): Promise<Buffer> {
  const CELL = 720;
  const LABEL = 34;
  const GAP = 16;
  const scenes = SCENES.filter((s) => frames.has(`${s.id}-light`) || frames.has(`${s.id}-dark`));
  const first = [...frames.values()][0];
  const { width = 1440, height = 900 } = await sharp(first).metadata();
  const cellH = Math.round((height * CELL) / width);
  const rowH = LABEL + cellH + GAP;
  const W = GAP + 2 * (CELL + GAP);
  const H = GAP + scenes.length * rowH;
  const esc = (t: string) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;");
  const parts: OverlayOptions[] = [];
  const labels: string[] = [];
  for (const [i, s] of scenes.entries()) {
    const y = GAP + i * rowH;
    labels.push(`<text x="${GAP}" y="${y + 22}" font-family="sans-serif" font-size="15" fill="#e6e6e6"><tspan font-weight="bold">${esc(s.id)}</tspan>  ${esc(s.route)}  ·  ${esc(s.caption)}</text>`);
    for (const [j, theme] of (["light", "dark"] as const).entries()) {
      const png = frames.get(`${s.id}-${theme}`);
      if (!png) continue;
      parts.push({ input: await sharp(png).resize({ width: CELL }).toBuffer(), left: GAP + j * (CELL + GAP), top: y + LABEL });
    }
  }
  parts.unshift({ input: Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}">${labels.join("")}</svg>`), left: 0, top: 0 });
  const sheet = await sharp({ create: { width: W, height: H, channels: 3, background: "#17181c" } })
    .composite(parts)
    .png({ compressionLevel: 9, palette: true })
    .toBuffer();
  return optimizePng(sheet);
}

/** A committed PNG oxipng could still shrink by more than this fails the check. */
const SHRINK_LIMIT = 0.1;

async function checkCommitted(): Promise<string[]> {
  const problems: string[] = [];
  for (const file of [...SHOTS.map((s) => join(DOCS_DIR, `${s.name}.png`)), SHEET]) {
    if (!existsSync(file)) {
      problems.push(`${file} isn't committed: run \`npm run screenshots\` and commit it`);
      continue;
    }
    const png = await readFile(file);
    const out = await optimizePng(png);
    if (out.byteLength < png.byteLength * (1 - SHRINK_LIMIT)) problems.push(`${file} isn't optimized: \`npm run optimize-png -- ${file}\``);
  }
  return problems;
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const keep = argv.includes("--keep");
  const offline = argv.includes("--offline");
  const check = argv.includes("--check");
  const ids = argv.filter((a) => !a.startsWith("--"));
  const shots = ids.length ? SHOTS.filter((s) => ids.includes(s.id) || ids.includes(s.name)) : SHOTS;
  if (shots.length === 0) throw new Error(`no shots matched ${JSON.stringify(ids)}`);

  // The sample models are built from their sculta scripts first: a shot never shows one missing.
  await buildSamples();

  // The in-progress story stays where it starts: a shot is the same every run.
  process.env.GEUMUL_UI_MOCK_DIRECTOR = "off";
  const baseUrl = keep ? `http://localhost:${process.env.PORT ?? 5173}` : await ensureMockServer({ log });
  log(`capturing against ${baseUrl}`);
  const scratch = check ? await mkdtemp(join(tmpdir(), "geumul-screenshots-")) : undefined;
  const frames = new Map<string, Buffer>();

  try {
    // A cold dev server compiles the app on its first page, which outlasts
    // shotkit's wait for skeletons to clear (a soft wait: it shoots anyway).
    // One capture thrown away makes the first real one as warm as the rest.
    await capture(specFor(SHOTS[0], baseUrl, offline), { log });
    for (const shot of shots) {
      const result = await capture(specFor(shot, baseUrl, offline), { log });
      const targets = scratch ? [{ dir: scratch, name: shot.name }] : (TARGETS[shot.name] ?? []);
      const { written, oneX } = await publish(shot, Buffer.from(result.base64, "base64"), targets);
      frames.set(shot.name, oneX);
      log(`captured ${shot.name} in ${result.ms.total}ms -> ${written.length} file(s)`);
    }
  } finally {
    await shutdown();
    if (!keep) stopMockServer();
  }

  // The sheet is of every shot: a run of a subset fills in the rest from what's committed.
  for (const s of SHOTS) {
    const file = join(DOCS_DIR, `${s.name}.png`);
    if (!frames.has(s.name) && existsSync(file)) frames.set(s.name, await readFile(file));
  }
  const sheet = await contactSheet(frames);
  const sheetFile = scratch ? join(scratch, "contact-sheet.png") : SHEET;
  await writeFile(sheetFile, sheet);
  log(`contact sheet -> ${sheetFile}`);
  if (!hasSite() && !scratch) log("no site checkout beside this one (GEUMUL_SITE_DIR): its shots weren't written");

  if (check) {
    const problems = await checkCommitted();
    for (const p of problems) process.stderr.write(`[screenshots] ${p}\n`);
    // A failed check keeps this run's shots to look at (CI uploads them); a clean one leaves nothing in the temp folder.
    if (problems.length) {
      process.stderr.write(`[screenshots] this run's shots are in ${scratch}\n`);
      process.exit(1);
    }
    if (scratch) await rm(scratch, { recursive: true, force: true });
    log(`check: ${shots.length} shot(s) taken, every one committed and optimized`);
    return;
  }
  log(`done: ${shots.length} shot(s)`);
}

main().catch((err) => {
  process.stderr.write(`[screenshots] failed: ${err?.stack ?? err}\n`);
  process.exit(1);
});
