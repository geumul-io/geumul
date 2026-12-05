// Time the three.js net scene cold and warm. Spike code.
//
//   node bench.mjs outdir [--repeat 5] [--size 1024] [--glb model.glb]
//
// Cold: `node render.mjs` per render, timed from spawn to exit (Node start,
// Chromium launch, page load, render, PNG write, browser close).
// Warm: one browser and page kept open; the first job and the median of the
// later ones, timed around renderTo().

import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { openStudio, renderTo, glInfo } from "./render.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const opt = (name, def) => (args.includes(name) ? Number(args[args.indexOf(name) + 1]) : def);
const outdir = path.resolve(args.find((a, i) => !a.startsWith("--") && !args[i - 1]?.startsWith("--")) ?? "bench-out");
const repeat = opt("--repeat", 5);
const size = opt("--size", 1024);
const glb = args.includes("--glb") ? path.resolve(args[args.indexOf("--glb") + 1]) : null;
mkdirSync(outdir, { recursive: true });

const median = (xs) => { const s = [...xs].sort((a, b) => a - b); return s[Math.floor(s.length / 2)]; };
const ms = (t) => Math.round(t);

const results = { size, transparent: true, glb, cold: [], warm: [] };

for (let i = 0; i < 3; i++) {
  const out = path.join(outdir, `cold-${i}.png`);
  const t0 = performance.now();
  const p = spawnSync(process.execPath, [path.join(HERE, "render.mjs"), out, "--size", String(size), ...(glb ? ["--glb", glb] : [])], { encoding: "utf8" });
  const wall = performance.now() - t0;
  const line = p.stdout.split("\n").find((l) => l.startsWith("GEUMUL "));
  if (p.status || !line) { results.cold.push({ ok: false, error: (p.stderr || p.stdout).slice(-800) }); break; }
  results.cold.push({ ok: true, wall_ms: ms(wall), ...JSON.parse(line.slice(7)) });
  process.stderr.write(`cold ${i}: ${ms(wall)} ms\n`);
}

const t0 = performance.now();
const { browser, page, errors } = await openStudio();
results.startup_ms = ms(performance.now() - t0);
results.renderer = await glInfo(page);
try {
  for (let i = 0; i < repeat; i++) {
    const out = path.join(outdir, `warm-${i}.png`);
    const t = performance.now();
    const r = await renderTo(page, out, { size, glb });
    results.warm.push({ ok: true, wall_ms: ms(performance.now() - t), ...r });
    process.stderr.write(`warm ${i}: ${ms(performance.now() - t)} ms\n`);
  }
} finally {
  await browser.close();
}
results.page_errors = errors;
writeFileSync(path.join(outdir, "results.json"), JSON.stringify(results, null, 2));

const cold = results.cold.filter((c) => c.ok).map((c) => c.wall_ms);
const later = results.warm.slice(1);
console.log(`| engine | mode | cold (spawn→exit), median of ${cold.length} | warm 1st job | warm later (median) | render share of warm |`);
console.log("|---|---|---:|---:|---:|---:|");
console.log(`| three.js (${results.renderer}) | ${glb ? "GLB " + path.basename(glb) : "net built in code"}, still ${size}px | ${cold.length ? (median(cold) / 1000).toFixed(2) + " s" : "FAIL"} | ` +
  `${(results.warm[0].wall_ms / 1000).toFixed(2)} s | ${(median(later.map((w) => w.wall_ms)) / 1000).toFixed(2)} s | ` +
  `${Math.round(100 * median(later.map((w) => w.ms.render / w.wall_ms)))}% |`);
console.log(`\nBrowser startup (launch → page ready): ${(results.startup_ms / 1000).toFixed(2)} s`);
