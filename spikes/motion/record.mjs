// Record the stage on a virtual clock: frame n is drawn at t = n / fps, then
// read back as a PNG. Real time doesn't enter into it, so a slow frame is
// just slow, never dropped.
//
//   node record.mjs [stage url] [out dir] [--from s --to s] [--sheet t]
import { chromium } from "playwright";
import { mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const flag = (n, d) => { const i = args.indexOf(n); return i < 0 ? d : Number(args[i + 1]); };
const pos = args.filter((a, i) => !a.startsWith("--") && !args[i - 1]?.startsWith("--"));
const url = pos[0] ?? "http://127.0.0.1:5196/render.html";
const out = resolve(pos[1] ?? resolve(here, "out"));
const graph = JSON.parse(readFileSync(resolve(here, "graph.json"), "utf8"));
const { fps, duration, size } = graph.clock;
const sheetAt = flag("--sheet", null);

mkdirSync(out, { recursive: true });
const browser = await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"] });
const page = await browser.newPage({ viewport: { width: size[0], height: size[1] } });
page.on("console", (m) => m.type() === "error" && console.error("[page]", m.text()));
page.on("pageerror", (e) => console.error("[page]", e.message));
await page.goto(url);
await page.waitForFunction(() => window.ready === true, null, { timeout: 120000 });

const save = (file, dataUrl) => writeFileSync(file, Buffer.from(dataUrl.split(",")[1], "base64"));
const times = [];
if (sheetAt !== null) {
  for (const p of ["scene", "depth", "coc", "dof", "bloom", "final"]) {
    const t0 = performance.now();
    save(resolve(out, `pass-${p}.png`), await page.evaluate(([t, p]) => window.grab(t, p), [sheetAt, p]));
    console.error(`[record] pass ${p} · ${Math.round(performance.now() - t0)}ms`);
  }
} else {
  const from = Math.round(flag("--from", 0) * fps), to = Math.round(flag("--to", duration) * fps);
  for (let n = from; n < to; n++) {
    const t0 = performance.now();
    save(resolve(out, `f${String(n).padStart(4, "0")}.png`), await page.evaluate((t) => window.grab(t), n / fps));
    times.push(performance.now() - t0);
    if (n % 12 === 0) console.error(`[record] frame ${n} · ${Math.round(times.at(-1))}ms`);
  }
  const s = [...times].sort((a, b) => a - b);
  console.error(`[record] ${times.length} frames · median ${Math.round(s[s.length >> 1])}ms · total ${Math.round(times.reduce((a, b) => a + b, 0) / 1000)}s`);
}
await browser.close();
console.log(out);
