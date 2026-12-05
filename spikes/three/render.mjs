// Render the net scene with three.js in headless Chromium. Spike code.
//
//   node render.mjs out.png [--size 1024] [--opaque]
//
// One process per render is the cold path. bench.mjs keeps one browser and
// page open and calls renderTo() again for the warm path, the way shotkit
// keeps its browser up.

import { chromium } from "playwright";
import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ORIGIN = "http://geumul.local";
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript" };

// Without a GPU, Chromium's WebGL runs on SwiftShader (a CPU renderer).
// Recent Chromium only allows that with this flag.
export const LAUNCH = { args: ["--enable-unsafe-swiftshader", "--use-angle=swiftshader"] };

export async function openStudio({ launch = LAUNCH } = {}) {
  const browser = await chromium.launch(launch);
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  // Serve this folder from a fake origin, so ES modules load without a server.
  await page.route(`${ORIGIN}/**`, async (route) => {
    const rel = new URL(route.request().url()).pathname.slice(1) || "page.html";
    const file = path.join(HERE, rel);
    if (!file.startsWith(HERE)) return route.abort();
    try {
      await route.fulfill({ body: await readFile(file), contentType: TYPES[path.extname(file)] ?? "application/octet-stream" });
    } catch {
      await route.fulfill({ status: 404 });
    }
  });
  await page.goto(`${ORIGIN}/page.html`);
  try {
    await page.waitForFunction(() => window.geumulReady === true, null, { timeout: 15000 });
  } catch (e) {
    throw new Error(`page did not load: ${errors.join("; ") || e.message}`);
  }
  return { browser, page, errors };
}

export async function renderTo(page, out, { size = 1024, transparent = true } = {}) {
  const r = await page.evaluate((opts) => window.renderJob(opts), { size, transparent });
  const t0 = performance.now();
  await writeFile(out, Buffer.from(r.png.split(",")[1], "base64"));
  r.ms.write = +(performance.now() - t0).toFixed(1);
  return { out: path.resolve(out), ms: r.ms };
}

export async function glInfo(page) {
  return page.evaluate(() => {
    const gl = document.createElement("canvas").getContext("webgl2");
    if (!gl) return null;
    const ext = gl.getExtension("WEBGL_debug_renderer_info");
    return ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const out = args.find((a) => !a.startsWith("--") && args[args.indexOf(a) - 1] !== "--size") ?? "net.png";
  const size = args.includes("--size") ? Number(args[args.indexOf("--size") + 1]) : 1024;
  const transparent = !args.includes("--opaque");
  const { browser, page } = await openStudio();
  try {
    console.log("GEUMUL " + JSON.stringify(await renderTo(page, out, { size, transparent })));
  } finally {
    await browser.close();
  }
}
