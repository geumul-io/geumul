// Screenshot the Motion mode shell at a few playhead times:
// node shot-motion.mjs out/motion 3.2 6.5
import { chromium } from "playwright";
const [out = "out/motion", ...ts] = process.argv.slice(2);
const b = await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--autoplay-policy=no-user-gesture-required"] });
const p = await b.newPage({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 2 });
p.on("pageerror", (e) => console.error("[page]", e.message));
p.on("console", (m) => m.type() === "error" && console.error("[page]", m.text()));
await p.goto("http://127.0.0.1:5196/motion.html");
await p.waitForSelector(".gnode");
await p.waitForTimeout(1500);
for (const t of ts.length ? ts : ["3.2"]) {
  // scrub by clicking the lane at t
  const box = await p.locator(".lanes").boundingBox();
  await p.mouse.click(box.x + (Number(t) / 8) * box.width, box.y + 10);
  await p.waitForTimeout(900);
  await p.screenshot({ path: `${out}-${t}.png` });
}
await b.close();
