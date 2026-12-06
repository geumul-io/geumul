// The asset routes: the server writes for the CLI, lists and serves versions,
// and pushes a change to a watching page, its own or one appended from outside.

import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { main } from "../src/cli/main.ts";
import type { Io } from "../src/cli/output.ts";
import { eventLine, logPath } from "../src/assets/log.ts";
import { registerProject, geumulHome } from "../src/registry.ts";
import { HOST, startAppServer, type AppServer } from "../src/server/app-server.ts";
import type { AssetPush } from "../src/server/asset-routes.ts";
import type { Row, VersionRow } from "../src/assets/store.ts";

let webDir: string;
let server: AppServer | undefined;
const sockets: WebSocket[] = [];

beforeAll(() => {
  webDir = mkdtempSync(path.join(tmpdir(), "geumul-web-"));
  writeFileSync(path.join(webDir, "index.html"), "<!doctype html>");
});

afterEach(async () => {
  for (const s of sockets.splice(0)) s.close();
  await server?.close();
  server = undefined;
  process.env.GEUMUL_WRITER = "local";
  delete process.env.GEUMUL_WEB_DIR;
});

function project() {
  const root = mkdtempSync(path.join(tmpdir(), "geumul-asrv-"));
  mkdirSync(path.join(root, ".git"));
  mkdirSync(path.join(root, "models"));
  const { slug } = registerProject(root)!;
  return { root, slug };
}

function capture(): Io & { stdout: string[]; stderr: string[] } {
  const stdout: string[] = [];
  const stderr: string[] = [];
  return { stdout, stderr, out: (l) => stdout.push(l), err: (l) => stderr.push(l) };
}

/** A server the CLI will use: the stamp matches, so it's taken as running this code. */
async function serve() {
  process.env.GEUMUL_WEB_DIR = webDir;
  server = await startAppServer({ webDir, port: 0 });
  delete process.env.GEUMUL_WRITER;
  return server;
}

const api = (p: string, init?: RequestInit) => fetch(new URL(p, server!.url), init);
type Listed = { assets: (Row & { url: string; thumb: string | null })[] };
type Versions = { versions: (VersionRow & { url: string | null })[] };

async function watchAssets(slug: string, projects?: string[] | "*") {
  const ws = new WebSocket(`ws://${HOST}:${server!.port}/api/live`, { origin: server!.url.replace(/\/$/, "") });
  sockets.push(ws);
  const pushes: AssetPush[] = [];
  ws.on("message", (d) => {
    const m = JSON.parse(String(d));
    if (m.type === "assets") pushes.push(m);
  });
  await new Promise((r) => ws.once("open", r));
  ws.send(JSON.stringify(projects ? { type: "watch-assets", projects } : { type: "watch-assets", project: slug }));
  await new Promise((r) => setTimeout(r, 50));
  const next = async (ms = 4000) => {
    const until = Date.now() + ms;
    const seen = pushes.length;
    while (pushes.length === seen) {
      if (Date.now() > until) throw new Error("no assets push");
      await new Promise((r) => setTimeout(r, 20));
    }
    return pushes.at(-1)!;
  };
  return { pushes, next };
}

describe("watching assets", () => {
  it('pushes every project\'s changes to a page watching "*", and a list\'s to a page watching a list', async () => {
    const one = project();
    const two = project();
    const other = project();
    await serve();
    const all = await watchAssets("", "*");
    const some = await watchAssets("", [one.slug, two.slug]);
    for (const [p, name] of [[one, "a"], [two, "b"], [other, "c"]] as const) {
      writeFileSync(path.join(p.root, "models", `${name}.glb`), name);
      expect(await main(["add", `models/${name}.glb`, "--port", String(server!.port)], { io: capture(), cwd: p.root })).toBe(0);
    }
    const until = Date.now() + 4000;
    while (all.pushes.length < 3 && Date.now() < until) await new Promise((r) => setTimeout(r, 20));
    expect(new Set(all.pushes.map((m) => m.project))).toEqual(new Set([one.slug, two.slug, other.slug]));
    expect(new Set(some.pushes.map((m) => m.project))).toEqual(new Set([one.slug, two.slug]));
  });
});

describe("watching every project", () => {
  it('a "*" watch hears a project whose log appears after the watch began', async () => {
    const late = project();
    await serve();
    const all = await watchAssets("", "*");
    // Its first asset, added without the server: no store, so nothing polls it yet.
    writeFileSync(path.join(late.root, "models", "late.glb"), "late");
    const pushed = all.next(8000);
    process.env.GEUMUL_WRITER = "local";
    expect(await main(["add", "models/late.glb"], { io: capture(), cwd: late.root })).toBe(0);
    delete process.env.GEUMUL_WRITER;
    expect(await pushed).toEqual({ type: "assets", project: late.slug, ids: null });
  }, 15_000);
});

describe("writes through the server", () => {
  it("geumul add goes to the running server, which pushes the change to a watching page", async () => {
    const { root, slug } = project();
    await serve();
    const { next } = await watchAssets(slug);
    writeFileSync(path.join(root, "models", "chair.glb"), "chair");
    const pushed = next();
    const io = capture();
    expect(await main(["add", "models/chair.glb", "--port", String(server!.port)], { io, cwd: root })).toBe(0);
    const id = io.stdout[0].split(/\s+/)[0];
    // This server, not a private one started for the CLI.
    expect(io.stderr).toEqual([expect.stringMatching(/^\[geumul\] add · \d+ms · 1 added$/)]);
    expect(await pushed).toEqual({ type: "assets", project: slug, ids: [id] });
    // The server wrote it, as the CLI's agent.
    expect(JSON.parse(readFileSync(logPath(root), "utf8").split("\n")[0])).toMatchObject({ id, op: "add", by: "agent:tester" });

    // Refusals come back as usage errors.
    const bad = capture();
    expect(await main(["restore", id, "v9", "--port", String(server!.port)], { io: bad, cwd: root })).toBe(2);
    expect(bad.stderr.at(-1)).toBe("[geumul] error: models/chair.glb has no version v9 (it has v1–v1)");
  });

  it("pushes an append made outside the server (another writer, a git pull)", async () => {
    const { root, slug } = project();
    await serve();
    writeFileSync(path.join(root, "models", "a.glb"), "a");
    expect(await main(["add", "models/a.glb", "--port", String(server!.port)], { io: capture(), cwd: root })).toBe(0);
    const { next } = await watchAssets(slug);
    const id = JSON.parse(readFileSync(logPath(root), "utf8").split("\n")[0]).id;
    appendFileSync(logPath(root), eventLine({ id, op: "tag", at: new Date().toISOString(), by: "julia", tag: "pulled" }));
    expect(await next()).toEqual({ type: "assets", project: slug, ids: [id] });
    const list = (await (await api(`/api/projects/${slug}/assets`)).json()) as Listed;
    expect(list.assets[0].tags).toEqual(["pulled"]);
  });

  it("takes writes from the CLI or the app (as the person, whatever the body says), never another site", async () => {
    const { root, slug } = project();
    await serve();
    writeFileSync(path.join(geumulHome(), "config.toml"), '[user]\nname = "julia"\n');
    writeFileSync(path.join(root, "models", "a.glb"), "a");
    const body = JSON.stringify({ files: [path.join(root, "models", "a.glb")], by: "agent:pretend" });
    const post = (headers: Record<string, string>) => api(`/api/projects/${slug}/assets/add`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body });
    expect((await post({ origin: "https://evil.example" })).status).toBe(403);
    expect((await post({ "content-type": "text/plain" })).status).toBe(415);
    expect((await post({ origin: server!.url.replace(/\/$/, "") })).status).toBe(200);
    expect(JSON.parse(readFileSync(logPath(root), "utf8").split("\n")[0]).by).toBe("julia");
    expect((await api(`/api/projects/${slug}/assets/explode`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" })).status).toBe(404);
    expect((await api(`/api/projects/${slug}/assets/add`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" })).status).toBe(400);
  });
});

describe("reading", () => {
  it("lists assets with their disk status and URLs, an asset's versions, and a version's bytes", async () => {
    const { root, slug } = project();
    await serve();
    const chair = path.join(root, "models", "chair.glb");
    writeFileSync(chair, "first version");
    await main(["add", "models/chair.glb", "--port", String(server!.port)], { io: capture(), cwd: root });
    writeFileSync(chair, "second version");
    await main(["add", "models/chair.glb", "--note", "longer", "--port", String(server!.port)], { io: capture(), cwd: root });
    writeFileSync(chair, "edited, not added");

    const { assets } = (await (await api(`/api/projects/${slug}/assets?format=glb`)).json()) as Listed;
    expect(assets).toHaveLength(1);
    const a = assets[0];
    expect(a).toMatchObject({ path: "models/chair.glb", versions: 2, disk: "changed", format: "glb", url: `/api/projects/${slug}/assets/${a.id}/v/2` });
    expect(a.thumb).toBe(`/api/projects/${slug}/thumbs/${a.head.hash}.webp?r=3`);
    expect(((await (await api(`/api/projects/${slug}/assets?q=nothing`)).json()) as Listed).assets).toEqual([]);
    // "chair.glb" here is not a real model, so it has no clips: not animated.
    expect(((await (await api(`/api/projects/${slug}/assets?animated=1`)).json()) as Listed).assets).toEqual([]);
    expect(((await (await api(`/api/projects/${slug}/assets?animated=0`)).json()) as Listed).assets).toHaveLength(1);
    expect((await api(`/api/projects/${slug}/assets?animated=maybe`)).status).toBe(400);

    const v = (await (await api(`/api/projects/${slug}/assets/${a.id}/versions`)).json()) as Versions;
    expect(v.versions.map((x) => [x.v, x.note, x.present])).toEqual([
      [1, undefined, true],
      [2, "longer", true],
    ]);

    const one = await api(v.versions[0].url!);
    expect(one.status).toBe(200);
    expect(one.headers.get("content-type")).toBe("model/gltf-binary");
    expect(await one.text()).toBe("first version");
    const part = await api(v.versions[1].url!, { headers: { range: "bytes=7-" } });
    expect(part.status).toBe(206);
    expect(await part.text()).toBe("version");

    // Objects by hash: only those a version names.
    expect((await api(`/api/projects/${slug}/objects/${a.head.hash}`)).status).toBe(200);
    expect((await api(`/api/projects/${slug}/objects/${"0".repeat(64)}`)).status).toBe(404);
    expect((await api(`/api/projects/${slug}/thumbs/${"0".repeat(64)}.webp`)).status).toBe(404);
    expect((await api(`/api/projects/${slug}/assets/a_00000000/versions`)).status).toBe(404);
    expect((await api(`/api/projects/nope/assets`)).status).toBe(404);
  });

  it("previews an image, a texture or a GIF as itself, and gives other files no preview", async () => {
    const { root, slug } = project();
    await serve();
    mkdirSync(path.join(root, "textures"));
    writeFileSync(path.join(root, "textures", "wood.png"), "png bytes");
    writeFileSync(path.join(root, "textures", "spin.gif"), "gif bytes");
    writeFileSync(path.join(root, "textures", "sky.exr"), "exr bytes");
    await main(["add", "textures", "--port", String(server!.port)], { io: capture(), cwd: root });
    const { assets } = (await (await api(`/api/projects/${slug}/assets`)).json()) as Listed;
    const by = Object.fromEntries(assets.map((a) => [a.name, a]));
    expect(by["wood.png"].thumb).toBe(by["wood.png"].url);
    expect(by["spin.gif"].thumb).toBe(by["spin.gif"].url);
    expect(by["sky.exr"].thumb).toBeNull(); // no browser draws it
    const png = await api(by["wood.png"].thumb!);
    expect(png.headers.get("content-type")).toBe("image/png");
    expect((await api(by["spin.gif"].thumb!)).headers.get("content-type")).toBe("image/gif");
  });

  it("serves video by its type, in ranges, so a player can seek without the whole file", async () => {
    const { root, slug } = project();
    await serve();
    mkdirSync(path.join(root, "renders"));
    writeFileSync(path.join(root, "renders", "spin.mov"), "0123456789mov");
    writeFileSync(path.join(root, "renders", "spin.mp4"), "0123456789mp4");
    await main(["add", "renders", "--port", String(server!.port)], { io: capture(), cwd: root });
    const { assets } = (await (await api(`/api/projects/${slug}/assets`)).json()) as Listed;
    const by = Object.fromEntries(assets.map((a) => [a.name, a]));
    expect(by["spin.mp4"].thumb).toBeNull(); // the page draws a video's frame itself
    expect((await api(by["spin.mov"].url)).headers.get("content-type")).toBe("video/quicktime");
    const part = await api(by["spin.mp4"].url, { headers: { range: "bytes=10-" } });
    expect(part.status).toBe(206);
    expect(part.headers.get("content-type")).toBe("video/mp4");
    expect(await part.text()).toBe("mp4");
  });
});

describe("the stats warm-up", () => {
  it("reads every model's stats in the background after the fold, and each new version's", async () => {
    const { root, slug } = project();
    const { AssetStore } = await import("../src/assets/store.ts");
    const { statsPath } = await import("../src/assets/derived.ts");
    const logo = readFileSync(new URL("../assets/logo/geumul-logo.glb", import.meta.url));
    for (const n of ["a", "b", "c"]) writeFileSync(path.join(root, "models", `${n}.glb`), logo);
    writeFileSync(path.join(root, "models", "notes.txt"), "not a model");
    const added = await new AssetStore(root).add(["a", "b", "c"].map((n) => path.join(root, "models", `${n}.glb`)).concat(path.join(root, "models", "notes.txt")), { by: "agent:tester" });
    const hash = added[0].hash; // the three models are the same bytes
    expect(existsSync(statsPath(root, hash))).toBe(false);
    await serve(); // folds the registered project's log
    const until = Date.now() + 5000;
    while (!existsSync(statsPath(root, hash)) && Date.now() < until) await new Promise((r) => setTimeout(r, 20));
    expect(existsSync(statsPath(root, hash))).toBe(true);
    expect(existsSync(statsPath(root, added[3].hash))).toBe(false); // not a model

    // A new version through the server is warmed too.
    const other = Buffer.from(logo);
    other.write("x", other.length - 1); // different bytes, still readable
    writeFileSync(path.join(root, "models", "a.glb"), other);
    const io = capture();
    expect(await main(["add", "models/a.glb", "--port", String(server!.port)], { io, cwd: root })).toBe(0);
    const v2 = JSON.parse(readFileSync(logPath(root), "utf8").trim().split("\n").at(-1)!).hash;
    const until2 = Date.now() + 5000;
    while (!existsSync(statsPath(root, v2)) && Date.now() < until2) await new Promise((r) => setTimeout(r, 20));
    expect(existsSync(statsPath(root, v2))).toBe(true);
    expect(slug).toBeTruthy();
  });
});

it("an asset's versions each carry their own stats, clips included", async () => {
  const { root, slug } = project();
  await serve();
  const walker = path.join(root, "models", "walker.gltf");
  const gltf = (clips: string[]) =>
    JSON.stringify({
      asset: { version: "2.0" },
      nodes: [{ name: "n" }],
      accessors: [{ count: 2, type: "SCALAR", componentType: 5126, min: [0], max: [2] }],
      animations: clips.map((name) => ({ name, samplers: [{ input: 0, output: 0 }], channels: [{ sampler: 0, target: { node: 0, path: "translation" } }] })),
    });
  writeFileSync(walker, gltf(["walk"]));
  await main(["add", "models/walker.gltf", "--port", String(server!.port)], { io: capture(), cwd: root });
  writeFileSync(walker, gltf(["walk", "run"]));
  await main(["add", "models/walker.gltf", "--port", String(server!.port)], { io: capture(), cwd: root });
  const { assets } = (await (await api(`/api/projects/${slug}/assets`)).json()) as Listed;
  const v = (await (await api(`/api/projects/${slug}/assets/${assets[0].id}/versions`)).json()) as { versions: { v: number; stats: { clips: { name: string; duration: number }[] } }[] };
  expect(v.versions.map((x) => x.stats.clips.map((c) => `${c.name} ${c.duration}`))).toEqual([["walk 2"], ["walk 2", "run 2"]]);
});
