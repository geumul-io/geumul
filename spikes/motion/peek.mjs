// Render single frames for a quick look: node peek.mjs out/peek 0 4 7.9
import { chromium } from "playwright";
import { writeFileSync, mkdirSync } from "node:fs";
const [out, ...ts] = process.argv.slice(2);
mkdirSync(out, { recursive: true });
const b = await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
const p = await b.newPage({ viewport: { width: 1920, height: 1080 } });
p.on("pageerror", (e) => console.error(e.message));
await p.goto("http://127.0.0.1:5196/render.html");
await p.waitForFunction(() => window.ready === true);
for (const t of ts) writeFileSync(`${out}/t${t}.png`, Buffer.from((await p.evaluate((t) => window.grab(Number(t)), t)).split(",")[1], "base64"));
await b.close();
