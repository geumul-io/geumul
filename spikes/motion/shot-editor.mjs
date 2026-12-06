// Screenshot the graph editor, and one edit landing: node shot-editor.mjs out/editor.png
import { chromium } from "playwright";
const out = process.argv[2] ?? "out/editor.png";
const b = await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
const p = await b.newPage({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 1 });
p.on("pageerror", (e) => console.error("[page]", e.message));
p.on("console", (m) => m.type() === "error" && console.error("[page]", m.text()));
await p.goto("http://127.0.0.1:5196/");
await p.waitForFunction(() => /ms for/.test(document.querySelector("header .ro")?.textContent ?? ""), null, { timeout: 120000 });
await p.screenshot({ path: out });
console.log(await p.textContent("header .ro"));
await b.close();
