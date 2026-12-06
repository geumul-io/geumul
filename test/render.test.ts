// `geumul render` end to end: a server, a headless Chromium on the render page,
// and the PNGs it writes. Needs a browser and the built web app; without them
// these skip here, and fail in CI, where both must be present.

import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { inflateSync } from "node:zlib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { launchChromium } from "../src/render/browser.ts";
import type { RenderOptions } from "../src/render/jobs.ts";
import { main } from "../src/cli/main.ts";
import { geumulHome, registerProject } from "../src/registry.ts";
import { defaultWebDir, HOST, startAppServer, type AppServer } from "../src/server/app-server.ts";

const LOGO_GLB = fileURLToPath(new URL("../assets/logo/geumul-logo.glb", import.meta.url));
const ARM_GLB = fileURLToPath(new URL("../assets/robot-arm/robot-arm.glb", import.meta.url));

/** A WebP's canvas size, from its VP8X (extended: alpha) or VP8/VP8L header. */
function webpSize(b: Buffer): [number, number] {
  const kind = b.toString("latin1", 12, 16);
  if (kind === "VP8X") return [b.readUIntLE(24, 3) + 1, b.readUIntLE(27, 3) + 1];
  if (kind === "VP8L") {
    const bits = b.readUInt32LE(21);
    return [(bits & 0x3fff) + 1, ((bits >> 14) & 0x3fff) + 1];
  }
  return [b.readUInt16LE(26) & 0x3fff, b.readUInt16LE(28) & 0x3fff];
}
const built = existsSync(path.join(defaultWebDir(), "render.html"));
const browser = await launchChromium().then(
  async ({ browser }) => (await browser.close(), true),
  () => false,
);
if (process.env.CI && !(built && browser)) throw new Error(`CI must render: web app built ${built}, browser ${browser}`);

/** Width, height and the first pixel's RGBA of a PNG (the first pixel is the same under every PNG filter). */
function png(file: string) {
  const b = readFileSync(file);
  expect(b.subarray(1, 4).toString()).toBe("PNG");
  const width = b.readUInt32BE(16);
  const height = b.readUInt32BE(20);
  const idat: Buffer[] = [];
  for (let o = 8; o < b.length; ) {
    const len = b.readUInt32BE(o);
    if (b.toString("latin1", o + 4, o + 8) === "IDAT") idat.push(b.subarray(o + 8, o + 8 + len));
    o += 12 + len;
  }
  const raw = inflateSync(Buffer.concat(idat));
  return { width, height, first: [...raw.subarray(1, 5)] };
}

const SCENE = `// a shelf
{
  "geumul": 1, "units": "cm",
  "objects": {
    "logo": { "source": "parts/logo.glb", "at": [-11, 2, 0] },
    "plinth": { "build": { "primitive": "box", "size": [30, 2, 12] }, "at": [0, 1, 0], "material": "stone" }
  },
  "materials": { "stone": { "baseColor": "#cfc8bd", "roughness": 0.85 } },
  "lights": { "key": { "type": "directional", "intensity": 3, "direction": [-0.4, -1, -0.6], "shadow": true } },
  "environment": { "hdri": "studio", "intensity": 0.8 },
  "camera": { "view": "iso", "fit": 0.85, "fov": 30, "size": [400, 300] },
  "variants": {
    "gold": { "materials": { "stone": { "baseColor": "#d6a64f", "metallic": 1 } } },
    "dark": { "look": { "exposure": -1 } },
    "top": { "camera": { "view": "top" } }
  }
}
`;

describe.skipIf(!(built && browser))("geumul render", () => {
  let server: AppServer;
  let root: string;
  let slug: string;
  const base: RenderOptions = { views: [], camera: "scene", background: "theme", theme: "dark", clean: false, unique: false };

  beforeAll(async () => {
    root = mkdtempSync(path.join(tmpdir(), "geumul-render-"));
    mkdirSync(path.join(root, ".git"));
    mkdirSync(path.join(root, "scenes"));
    mkdirSync(path.join(root, "parts"));
    copyFileSync(LOGO_GLB, path.join(root, "parts", "logo.glb"));
    writeFileSync(path.join(root, "scenes", "shelf.scene.json"), SCENE);
    slug = registerProject(root)!.slug;
    server = await startAppServer({ port: 0 });
  });
  afterAll(async () => {
    await server?.close();
  });

  const render = async (target: string, options: Partial<RenderOptions> = {}, headers: Record<string, string> = {}) => {
    const res = await fetch(new URL("/api/render", server.url), {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify({ root, target, cwd: root, options: { ...base, ...options } }),
    });
    return { status: res.status, body: (await res.json()) as { paths: string[]; cold: boolean; ms: number; warnings: string[]; error?: string } };
  };

  it("is cold the first time and warm after, and writes the PNG under .geumul/renders", async () => {
    const first = await render("shelf");
    expect(first.status).toBe(200);
    expect(first.body.cold).toBe(true);
    expect(first.body.paths).toEqual([path.join(root, ".geumul", "renders", "shelf.iso.png")]);
    const second = await render("shelf");
    expect(second.body.cold).toBe(false);
    console.log(`render 400x300: cold ${first.body.ms} ms, warm ${second.body.ms} ms`);
    const p = png(second.body.paths[0]);
    expect([p.width, p.height]).toEqual([400, 300]);
    // A working render sits on the theme's viewport colour, opaque.
    expect(p.first[3]).toBe(255);
  }, 60_000);

  it("lays the background under the picture after tone mapping, exactly", async () => {
    const red = await render("shelf", { clean: true, background: "#ff0000", size: [64, 48] });
    expect(png(red.body.paths[0]).first).toEqual([255, 0, 0, 255]);
    const clear = await render("shelf", { clean: true, background: "transparent", size: [64, 48] });
    expect(png(clear.body.paths[0]).first[3]).toBe(0);
  }, 60_000);

  it("makes a sheet of four views in light and dark at one scale", async () => {
    const { body } = await render("shelf", { sheet: ["light", "dark"], size: [200, 150] });
    expect(body.paths).toEqual([path.join(root, ".geumul", "renders", "shelf.sheet.png")]);
    const p = png(body.paths[0]);
    expect([p.width, p.height]).toEqual([4 * 200 + 3 * 2, 2 * 150 + 2]);
  }, 60_000);

  it("renders each named view, and a lineup of the variants", async () => {
    const views = await render("shelf", { views: ["front", [30, 20]], size: [120, 90] });
    expect(views.body.paths.map((p) => path.basename(p))).toEqual(["shelf.front.png", "shelf.az30el20.png"]);
    const lineup = await render("shelf", { variants: [], size: [120, 90] });
    expect(lineup.body.paths.map((p) => path.basename(p))).toEqual(["shelf.variants.png", "shelf.gold.png", "shelf.dark.png", "shelf.top.png"]);
    expect(png(lineup.body.paths[0]).width).toBe(3 * 120 + 2 * 2);
    const one = await render("shelf", { variant: "gold", size: [120, 90] });
    expect(one.body.paths.map((p) => path.basename(p))).toEqual(["shelf.gold.iso.png"]);
    const missing = await render("shelf", { variant: "silver" });
    expect(missing).toEqual({ status: 422, body: { error: "shelf.scene.json has no variant \"silver\"; it has gold, dark, top" } });
  }, 60_000);

  it("renders from the scene's own camera when no --view is given, and a variant from its own", async () => {
    const own = mkdtempSync(path.join(tmpdir(), "geumul-render-cam-"));
    mkdirSync(path.join(own, ".git"));
    mkdirSync(path.join(own, "scenes"));
    writeFileSync(
      path.join(own, "scenes", "box.scene.json"),
      `{ "geumul": 1, "objects": { "a": { "build": { "primitive": "box", "size": [2, 1, 0.2] } } },
         "camera": { "view": [20, 12] }, "variants": { "plan": { "camera": { "view": "top" } } } }`,
    );
    const ask = async (options: Partial<RenderOptions>) => {
      const res = await fetch(new URL("/api/render", server.url), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ root: own, target: "box", cwd: own, options: { ...base, size: [96, 72], ...options } }),
      });
      return ((await res.json()) as { paths: string[]; what: string }).paths.map((p) => path.basename(p));
    };
    expect(await ask({})).toEqual(["box.az20el12.png"]);
    expect(await ask({ views: ["front"] })).toEqual(["box.front.png"]);
    expect(await ask({ variant: "plan" })).toEqual(["box.plan.top.png"]);
    expect(await ask({ variant: "plan", views: ["iso"] })).toEqual(["box.plan.iso.png"]);
  }, 60_000);

  it("makes a turntable GIF, swinging either side of the view", async () => {
    const { body } = await render("shelf", { turntable: { frames: 4, swing: 35, gif: true }, size: [96, 72] });
    const gif = readFileSync(body.paths[0]);
    expect(path.basename(body.paths[0])).toBe("shelf.turntable.gif");
    expect(gif.subarray(0, 6).toString()).toBe("GIF89a");
    expect([gif.readUInt16LE(6), gif.readUInt16LE(8)]).toEqual([96, 72]);
  }, 60_000);

  it("renders a model on its own, and from the camera Julia has open in the studio", async () => {
    const model = await render("parts/logo.glb", { size: [100, 100] });
    expect(model.body.paths.map((p) => path.basename(p))).toEqual(["logo.iso.png"]);

    const none = await render("shelf", { camera: "studio" });
    expect(none.status).toBe(422);
    expect(none.body.error).toMatch(/the studio doesn't have shelf open/);

    const own = server.url.replace(/\/$/, "");
    const ws = new WebSocket(`ws://${HOST}:${server.port}/api/live`, { origin: own });
    await new Promise((r) => ws.once("open", r));
    ws.send(JSON.stringify({ type: "camera", project: slug, scene: "shelf", position: [0.3, 0.2, 0.3], target: [0, 0.05, 0], fov: 30 }));
    await new Promise((r) => setTimeout(r, 50));
    const studio = await render("shelf", { camera: "studio", size: [100, 75] });
    ws.close();
    expect(studio.status).toBe(200);
    expect(studio.body.paths.map((p) => path.basename(p))).toEqual(["shelf.studio.png"]);
  }, 60_000);

  it("is asked for by the CLI or the app, never by another site", async () => {
    expect((await render("shelf", {}, { origin: "https://evil.example" })).status).toBe(403);
    const res = await fetch(new URL("/api/render", server.url), { method: "POST", headers: { "content-type": "text/plain" }, body: "{}" });
    expect(res.status).toBe(415);
    // Only a background server stops on request.
    expect((await fetch(new URL("/api/stop", server.url), { method: "POST" })).status).toBe(403);
  }, 60_000);

  it("renders with a private server when the one on the port runs other code, and leaves that one alone", async () => {
    // Julia's `geumul app` from another worktree, older than render: it must not be stopped.
    let stopAsked = false;
    const theirs = http
      .createServer((q, r) => {
        if (q.url === "/api/stop") stopAsked = true;
        r.end(JSON.stringify({ ok: true, name: "geumul", version: "0.0.1" }));
      })
      .listen(0, HOST);
    await new Promise((r) => theirs.once("listening", r));
    const port = (theirs.address() as { port: number }).port;
    const out: string[] = [];
    const err: string[] = [];
    const io = { out: (l: string) => out.push(l), err: (l: string) => err.push(l) };
    let privatePort = 0;
    try {
      expect(await main(["render", "shelf", "--size", "64x48", "--port", String(port)], { io, cwd: root })).toBe(0);
      expect(out).toEqual([path.join(root, ".geumul", "renders", "shelf.iso.png")]);
      privatePort = (JSON.parse(readFileSync(path.join(geumulHome(), "render-server.json"), "utf8")) as { port: number }).port;
      expect(privatePort).not.toBe(port);
      expect(err[0]).toMatch(/^\[geumul\] render · \d+ms · cold · /);
      expect(err[1]).toBe(
        `[geumul] note: the geumul server on port ${port} runs other code (another worktree or an older build); started a private server on port ${privatePort}`,
      );
      // The next render finds the private server warm.
      err.length = 0;
      expect(await main(["render", "shelf", "--size", "64x48", "--port", String(port)], { io, cwd: root })).toBe(0);
      expect(err[0]).toMatch(/ · warm · /);
      expect(err[1]).toMatch(new RegExp(`used a private server on port ${privatePort}$`));
      expect(stopAsked).toBe(false);
    } finally {
      theirs.close();
      if (privatePort) await fetch(`http://${HOST}:${privatePort}/api/stop`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }).catch(() => {});
    }
  }, 90_000);
});

describe.skipIf(!(built && browser))("asset thumbnails", () => {
  it("are rendered as WebP the first time they're asked for, from the stored bytes, then served from .geumul/thumbs", async () => {
    const { AssetStore } = await import("../src/assets/store.ts");
    const root = mkdtempSync(path.join(tmpdir(), "geumul-thumb-"));
    mkdirSync(path.join(root, ".git"));
    mkdirSync(path.join(root, "models"));
    copyFileSync(LOGO_GLB, path.join(root, "models", "logo.glb"));
    const { slug } = registerProject(root)!;
    const [a] = await new AssetStore(root).add([path.join(root, "models", "logo.glb")], { by: "agent:tester" });
    const server = await startAppServer({ webDir: defaultWebDir(), port: 0 });
    try {
      const { assets } = (await (await fetch(new URL(`/api/projects/${slug}/assets`, server.url))).json()) as { assets: { thumb: string }[] };
      const t0 = performance.now();
      const res = await fetch(new URL(assets[0].thumb, server.url));
      const coldMs = performance.now() - t0;
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toBe("image/webp");
      const b = Buffer.from(await res.arrayBuffer());
      expect(b.toString("latin1", 0, 4)).toBe("RIFF");
      expect(b.toString("latin1", 8, 12)).toBe("WEBP");
      const cached = path.join(root, ".geumul", "thumbs", `${a.hash}.r3.webp`);
      expect(readFileSync(cached).equals(b)).toBe(true);
      const t1 = performance.now();
      expect((await fetch(new URL(assets[0].thumb, server.url))).status).toBe(200);
      console.log(`[assets] thumbnail: ${Math.round(coldMs)}ms to render (browser start included), ${Math.round(performance.now() - t1)}ms from the cache`);
    } finally {
      await server.close();
    }
  }, 60_000);

  it("give an animated model a hover strip of one clip, 24 frames left to right, and a still one none", async () => {
    const { AssetStore } = await import("../src/assets/store.ts");
    const root = mkdtempSync(path.join(tmpdir(), "geumul-strip-"));
    mkdirSync(path.join(root, ".git"));
    mkdirSync(path.join(root, "models"));
    copyFileSync(ARM_GLB, path.join(root, "models", "arm.glb"));
    copyFileSync(LOGO_GLB, path.join(root, "models", "logo.glb"));
    const { slug } = registerProject(root)!;
    const added = await new AssetStore(root).add([path.join(root, "models", "arm.glb"), path.join(root, "models", "logo.glb")], { by: "agent:tester" });
    const server = await startAppServer({ webDir: defaultWebDir(), port: 0 });
    try {
      type Strip = { src: string; frames: number; clip: string; duration: number } | null;
      const { assets } = (await (await fetch(new URL(`/api/projects/${slug}/assets`, server.url))).json()) as { assets: { name: string; strip: Strip }[] };
      const arm = assets.find((a) => a.name === "arm.glb")!;
      // Idle shows little on a card: the first clip that isn't a rest pose
      expect(arm.strip).toMatchObject({ frames: 24, clip: "Wave" });
      expect(arm.strip!.duration).toBeGreaterThan(1);
      expect(assets.find((a) => a.name === "logo.glb")!.strip).toBeNull();

      const t0 = performance.now();
      const res = await fetch(new URL(arm.strip!.src, server.url));
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toBe("image/webp");
      const b = Buffer.from(await res.arrayBuffer());
      expect(b.toString("latin1", 8, 12)).toBe("WEBP");
      expect(webpSize(b)).toEqual([192 * 24, 192]);
      expect(existsSync(path.join(root, ".geumul", "thumbs", `${added[0].hash}.strip.r3.webp`))).toBe(true);
      console.log(`[assets] strip: ${Math.round(performance.now() - t0)}ms to render 24 frames, ${(b.length / 1024).toFixed(0)} KB`);
      // its still is the strip's first frame, at the still's size
      const still = Buffer.from(await (await fetch(new URL(`/api/projects/${slug}/thumbs/${added[0].hash}.webp`, server.url))).arrayBuffer());
      expect(webpSize(still)).toEqual([256, 256]);
            // a model with no clips has no strip to make
      expect((await fetch(new URL(`/api/projects/${slug}/thumbs/${added[1].hash}.strip.webp`, server.url))).status).toBe(404);
    } finally {
      await server.close();
    }
  }, 120_000);
});
