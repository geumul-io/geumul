// The live studio's server side: a page watching a scene hears about every
// change to it, from an agent's save, `geumul set` or the studio itself.

import { mkdirSync, mkdtempSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { main } from "../src/cli/main.ts";
import { registerProject } from "../src/registry.ts";
import { readLog, resolveScene } from "../src/scene/files.ts";
import { HOST, startAppServer, type AppServer } from "../src/server/app-server.ts";
import type { HubMessage, ScenePush } from "../src/server/scene-hub.ts";

let webDir: string;
let server: AppServer | undefined;
const sockets: WebSocket[] = [];

beforeAll(() => {
  webDir = mkdtempSync(path.join(tmpdir(), "geumul-web-"));
  writeFileSync(path.join(webDir, "index.html"), "<!doctype html><title>geumul</title>");
});

afterEach(async () => {
  for (const s of sockets.splice(0)) s.close();
  await server?.close();
  server = undefined;
});

const SCENE = `// the test scene
{
  "geumul": 1,
  "objects": {
    "net": { "source": "parts/net.glb", "at": [0, "10cm", 0] },
    "cube": { "build": { "primitive": "box", "size": "20cm" }, "material": "clay" }
  },
  "materials": { "clay": { "baseColor": "#d9d9d9", "roughness": 0.6 } },
  "lights": { "key": { "type": "directional", "intensity": 3 } }
}
`;

/** A registered project with one scene, and the scene file's path. */
function project() {
  const root = mkdtempSync(path.join(tmpdir(), "geumul-live-"));
  mkdirSync(path.join(root, ".git"));
  mkdirSync(path.join(root, "scenes"));
  mkdirSync(path.join(root, "parts"));
  writeFileSync(path.join(root, "parts", "net.glb"), "glTF one");
  const file = path.join(root, "scenes", "logo.scene.json");
  writeFileSync(file, SCENE);
  const { slug } = registerProject(root)!;
  return { root, file, slug };
}

/** A socket watching the scene, with every message it gets, and a way to wait for the next match. */
async function watchScene(slug: string, scene = "logo") {
  const own = server!.url.replace(/\/$/, "");
  const ws = new WebSocket(`ws://${HOST}:${server!.port}/api/live`, { origin: own });
  sockets.push(ws);
  const messages: (HubMessage & { at: number })[] = [];
  const waiters: { test: (m: HubMessage) => boolean; resolve: (m: HubMessage) => void }[] = [];
  ws.on("message", (data) => {
    const m = JSON.parse(String(data)) as HubMessage;
    messages.push({ ...m, at: performance.now() });
    for (const w of waiters.splice(0)) {
      if (w.test(m)) w.resolve(m);
      else waiters.push(w);
    }
  });
  await new Promise((r) => ws.once("open", r));
  const next = <T extends HubMessage>(test: (m: HubMessage) => boolean, ms = 2000) =>
    new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`no matching message in ${ms}ms; got ${messages.map((m) => m.type).join(", ")}`)), ms);
      waiters.push({ test, resolve: (m) => (clearTimeout(timer), resolve(m as T)) });
    });
  const first = next<ScenePush>((m) => m.type === "scene");
  ws.send(JSON.stringify({ type: "watch", project: slug, scene }));
  return { ws, messages, next, first: await first };
}

const post = (pathname: string, body: unknown, origin = server!.url.replace(/\/$/, "")) =>
  fetch(new URL(pathname, server!.url), { method: "POST", headers: { origin, "content-type": "application/json" }, body: JSON.stringify(body) });

describe("a watched scene", () => {
  it("arrives on watch, with its files' URLs", async () => {
    const { slug } = project();
    server = await startAppServer({ webDir, port: 0 });
    const { first } = await watchScene(slug);
    expect(first.data!.objects.net.at[1]).toBeCloseTo(0.1);
    expect(first.errors).toEqual([]);
    expect(first.file).toBe("scenes/logo.scene.json");
    expect(first.files["parts/net.glb"].url).toBe(`/api/projects/${slug}/files/parts/net.glb`);
    const glb = await fetch(new URL(first.files["parts/net.glb"].url, server.url));
    expect(await glb.text()).toBe("glTF one");
  });

  it("comes again within 100 ms of an agent's save, logged as the agent's", async () => {
    const { slug, file, root } = project();
    server = await startAppServer({ webDir, port: 0 });
    const { next } = await watchScene(slug);
    const pushed = next<ScenePush>((m) => m.type === "scene");
    const t0 = performance.now();
    writeFileSync(file, SCENE.replace('"roughness": 0.6', '"roughness": 0.2'));
    const push = await pushed;
    const ms = performance.now() - t0;
    console.log(`save to push: ${ms.toFixed(1)} ms`);
    expect(ms).toBeLessThan(100);
    expect(push.changed).toEqual(["materials.clay.roughness"]);
    expect(push.data!.materials.clay.roughness).toBe(0.2);
    expect(readLog(root, resolveScene(root, "logo")!)).toEqual([expect.objectContaining({ who: "agent", path: "materials.clay.roughness", from: 0.6, to: 0.2 })]);
  });

  it("keeps the last good scene, with the error, when a save doesn't parse", async () => {
    const { slug, file } = project();
    server = await startAppServer({ webDir, port: 0 });
    const { next } = await watchScene(slug);
    const pushed = next<ScenePush>((m) => m.type === "scene");
    writeFileSync(file, SCENE.replace('"roughness": 0.6', '"roughness": '));
    const push = await pushed;
    expect(push.data!.materials.clay.roughness).toBe(0.6);
    expect(push.errors).toEqual([expect.stringMatching(/^scenes\/logo\.scene\.json: line 8, column \d+: expected a value$/)]);
    // And the fix clears it.
    const fixed = next<ScenePush>((m) => m.type === "scene");
    writeFileSync(file, SCENE);
    expect((await fixed).errors).toEqual([]);
  });

  it("sees a save made by writing a new file and renaming it over the old one", async () => {
    const { slug, file } = project();
    server = await startAppServer({ webDir, port: 0 });
    const { next } = await watchScene(slug);
    const pushed = next<ScenePush>((m) => m.type === "scene" && m.changed.includes("lights.key.intensity"));
    writeFileSync(`${file}.tmp`, SCENE.replace('"intensity": 3', '"intensity": 5'));
    renameSync(`${file}.tmp`, file);
    expect((await pushed).data!.lights.key.intensity).toBe(5);
    // Still watching after the swap.
    const again = next<ScenePush>((m) => m.type === "scene" && m.changed.includes("lights.key.intensity"));
    writeFileSync(file, SCENE.replace('"intensity": 3', '"intensity": 7'));
    expect((await again).data!.lights.key.intensity).toBe(7);
  });

  it("comes again when a file it names changes, with a new modification time", async () => {
    const { slug, root } = project();
    server = await startAppServer({ webDir, port: 0 });
    const { first, next } = await watchScene(slug);
    const pushed = next<ScenePush>((m) => m.type === "scene");
    await new Promise((r) => setTimeout(r, 20)); // a different mtime
    writeFileSync(path.join(root, "parts", "net.glb"), "glTF two");
    const push = await pushed;
    expect(push.changed).toEqual(["file:parts/net.glb"]);
    expect(push.files["parts/net.glb"].mtime).toBeGreaterThan(first.files["parts/net.glb"].mtime);
  });

  it("tells the page when there's no such scene", async () => {
    const { slug } = project();
    server = await startAppServer({ webDir, port: 0 });
    const own = server.url.replace(/\/$/, "");
    const ws = new WebSocket(`ws://${HOST}:${server.port}/api/live`, { origin: own });
    sockets.push(ws);
    await new Promise((r) => ws.once("open", r));
    const missing = new Promise<{ type: string; error: string }>((resolve) =>
      ws.on("message", (d) => {
        const m = JSON.parse(String(d));
        if (m.type === "scene-missing") resolve(m);
      }),
    );
    ws.send(JSON.stringify({ type: "watch", project: slug, scene: "nope" }));
    expect((await missing).error).toBe(`no scene "nope" in ${slug}`);
  });
});

describe("edits from the studio", () => {
  it("are written as Julia's, pushed at once, and keep the file's comments", async () => {
    const { slug, file, root } = project();
    server = await startAppServer({ webDir, port: 0 });
    const { next } = await watchScene(slug);
    const pushed = next<ScenePush>((m) => m.type === "scene" && m.changed.length > 0);
    const logged = next((m) => m.type === "log");
    const res = await post(`/api/projects/${slug}/scenes/logo/set`, { edits: [{ path: "lights.key.intensity", value: 5 }] });
    expect(res.status).toBe(200);
    expect((await pushed).data!.lights.key.intensity).toBe(5);
    expect(await logged).toMatchObject({ entries: [{ who: "julia", path: "lights.key.intensity", from: 3, to: 5 }] });
    expect(readFileSync(file, "utf8")).toBe(SCENE.replace('"intensity": 3', '"intensity": 5'));
    // The watcher's echo of that write isn't logged again.
    await new Promise((r) => setTimeout(r, 100));
    expect(readLog(root, resolveScene(root, "logo")!)).toHaveLength(1);
  });

  it("are refused from another origin, or when they'd break the scene", async () => {
    const { slug, file } = project();
    server = await startAppServer({ webDir, port: 0 });
    expect((await post(`/api/projects/${slug}/scenes/logo/set`, { edits: [{ path: "look.exposure", value: 1 }] }, "https://evil.example")).status).toBe(403);
    const bad = await post(`/api/projects/${slug}/scenes/logo/set`, { edits: [{ path: "materials.clay.roughness", value: 3 }] });
    expect(bad.status).toBe(422);
    expect(await bad.json()).toEqual({ errors: ["scenes/logo.scene.json materials.clay.roughness: must be between 0 and 1"] });
    expect((await post(`/api/projects/${slug}/scenes/logo/set`, { edits: [] })).status).toBe(400);
    expect(readFileSync(file, "utf8")).toBe(SCENE);
  });
});

describe("geumul set while the studio is open", () => {
  it("lands on the page, and is logged once", async () => {
    const { slug, root } = project();
    server = await startAppServer({ webDir, port: 0 });
    const { next } = await watchScene(slug);
    const pushed = next<ScenePush>((m) => m.type === "scene" && m.changed.includes("objects.net.at"));
    const io = { out: () => {}, err: () => {} };
    expect(await main(["set", "logo", "objects.net.at.1=50cm"], { io, cwd: root })).toBe(0);
    expect((await pushed).data!.objects.net.at[1]).toBeCloseTo(0.5);
    await new Promise((r) => setTimeout(r, 50));
    expect(readLog(root, resolveScene(root, "logo")!).map((e) => `${e.who} ${e.path}`)).toEqual(["agent objects.net.at"]);
  });
});

describe("project files", () => {
  it("serves what a scene can name, and nothing hidden, outside or of another kind", async () => {
    const { slug, root } = project();
    mkdirSync(path.join(root, ".git"), { recursive: true });
    writeFileSync(path.join(root, ".git", "config.png"), "secret");
    writeFileSync(path.join(root, "notes.txt"), "secret");
    server = await startAppServer({ webDir, port: 0 });
    const get = (rel: string) => fetch(new URL(`/api/projects/${slug}/files/${rel}`, server!.url)).then((r) => r.status);
    expect(await get("parts/net.glb")).toBe(200);
    expect(await get("parts/missing.glb")).toBe(404);
    expect(await get(".git/config.png")).toBe(403);
    expect(await get("notes.txt")).toBe(403);
    expect(await get("parts/..%2F..%2Fetc%2Fpasswd.png")).toBe(403);
    expect(await get("scenes/logo.scene.json")).toBe(403);
    expect(await fetch(new URL(`/api/projects/nope/files/a.glb`, server.url)).then((r) => r.status)).toBe(404);
  });
});
