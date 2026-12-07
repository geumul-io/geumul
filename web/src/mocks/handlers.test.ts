// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Mycelium Contributors
//
// From mycelium-frontend/src/mocks/handlers.test.ts. Changed for geumul:
// geumul's routes, its live socket, and its stories.

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ApiAsset } from "@/lib/assets";
import { play } from "./director.ts";
import { LOAD_PROJECTS, PENDANT, STUDIO } from "./fixtures.ts";
import { handleMock, mockState, resetMock } from "./handlers.ts";
import { mockSocket } from "./socket.ts";

const get = async (path: string) => (await handleMock(new Request(`http://mock${path}`)))!;
const postJson = async (path: string, body: unknown) =>
  (await handleMock(new Request(`http://mock${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })))!;

/** A page's socket: everything the mock sent it, parsed. */
function page() {
  const got: Record<string, unknown>[] = [];
  const socket = mockSocket((f) => got.push(f));
  return { got, send: (m: unknown) => socket.receive(JSON.stringify(m)), close: () => socket.close() };
}

beforeEach(() => resetMock());
afterEach(() => resetMock());

describe("the stories", () => {
  it("are the studio, the pendant lamp, scratch and the busy machine's 100", async () => {
    const { projects } = (await (await get("/api/projects")).json()) as { projects: { slug: string; missing: boolean }[] };
    expect(projects.map((p) => p.slug).slice(-3)).toEqual(["furniture-studio", "pendant-lamp", "scratch"]);
    expect(projects).toHaveLength(103);
    expect(LOAD_PROJECTS).toHaveLength(100);
    expect(projects.filter((p) => p.missing)).toHaveLength(2);
  });

  it("puts about 2,400 assets on the busy machine, some with up to 100 versions", async () => {
    let assets = 0;
    let most = 0;
    for (const p of mockState().world.projects.values()) {
      if (!LOAD_PROJECTS.includes(p.project.slug) || p.project.missing) continue;
      const rows = ((await (await get(`/api/projects/${p.project.slug}/assets`)).json()) as { assets: ApiAsset[] }).assets;
      assets += rows.length;
      most = Math.max(most, ...rows.map((r) => r.versions));
    }
    expect(assets).toBeGreaterThan(2200);
    expect(assets).toBeLessThan(2600);
    expect(most).toBeGreaterThanOrEqual(90);
    expect(most).toBeLessThanOrEqual(100);
  });

  it("leaves scratch empty", async () => {
    const body = (await (await get("/api/projects/scratch/assets")).json()) as { assets: ApiAsset[]; offset: number };
    expect(body).toEqual({ assets: [], offset: 0 });
    expect(((await (await get("/api/projects/scratch/activity")).json()) as { events: unknown[] }).events).toEqual([]);
  });

  it("is the same on every start", async () => {
    const first = await (await get("/api/projects/furniture-studio/assets")).json();
    resetMock();
    const second = await (await get("/api/projects/furniture-studio/assets")).json();
    // times count back from the module's start, so they match too
    expect(second).toEqual(first);
  });
});

describe("routes", () => {
  it("falls through on what it doesn't know", async () => {
    expect(await handleMock(new Request("http://mock/index.html"))).toBeNull();
    expect(await handleMock(new Request("http://mock/api/render", { method: "POST" }))).toBeNull();
    expect(await handleMock(new Request("http://mock/api/projects/furniture-studio/nothing"))).toBeNull();
  });

  it("marks what it answers", async () => {
    expect((await get("/api/health")).headers.get("x-geumul-mock")).toBe("1");
  });

  it("serves a version's bytes, its still and its strip from the samples", async () => {
    const chair = (await (await get("/api/projects/furniture-studio/assets?q=chair.glb")).json()) as { assets: ApiAsset[] };
    const row = chair.assets[0];
    expect(row).toMatchObject({ id: STUDIO.chair, path: "models/chair.glb", versions: 3, tags: ["furniture", "hero", "seating"] });
    expect((await get(row.url)).headers.get("location")).toBe("/mock/models/chair.glb");
    expect((await get(`/api/projects/furniture-studio/assets/${row.id}/v/1`)).headers.get("location")).toBe("/mock/models/chair-v1.glb");
    expect((await get(row.thumb!)).headers.get("location")).toBe("/mock/api/chair.webp");
    const anim = (await (await get("/api/projects/furniture-studio/assets?animated=1")).json()) as { assets: ApiAsset[] };
    expect(anim.assets).toEqual([]);
  });

  it("filters as the server does", async () => {
    const tagged = (await (await get("/api/projects/furniture-studio/assets?tag=render")).json()) as { assets: ApiAsset[] };
    expect(tagged.assets.map((a) => a.path)).toEqual(["renders/chair-hero.png", "renders/desk-lamp.png", "renders/vase.png"]);
    expect(tagged.assets[0].thumb).toBe(`/api/projects/furniture-studio/assets/${STUDIO.hero}/v/2`);
    expect((await get("/api/projects/furniture-studio/assets?animated=maybe")).status).toBe(400);
  });

  it("refuses a write that isn't JSON", async () => {
    const res = await handleMock(new Request("http://mock/api/projects/furniture-studio/assets/tag", { method: "POST", body: "{}" }));
    expect(res!.status).toBe(415);
  });
});

describe("writes, and what the page hears", () => {
  it("pushes an add to a page watching every project, and lists it", async () => {
    const p = page();
    p.send({ type: "watch-assets", projects: "*" });
    const res = await postJson("/api/projects/scratch/assets/add", { files: ["/home/julia/work/scratch/models/lamp.glb"], by: "agent:coder", note: "first" });
    const { assets } = (await res.json()) as { assets: { id: string; result: string; v: number }[] };
    expect(assets[0]).toMatchObject({ result: "added", v: 1 });
    expect(p.got.at(-1)).toEqual({ type: "assets", project: "scratch", ids: [assets[0].id] });
    const list = (await (await get("/api/projects/scratch/assets")).json()) as { assets: ApiAsset[]; offset: number };
    expect(list.assets[0]).toMatchObject({ path: "models/lamp.glb", head: { v: 1, by: "agent:coder", note: "first" }, stats: { triangles: 632 } });
    expect(list.offset).toBeGreaterThan(0);
  });

  it("tags, moves, restores and removes, as log lines", async () => {
    const id = STUDIO.lamp;
    await postJson("/api/projects/furniture-studio/assets/tag", { asset: id, tags: ["approved"] });
    await postJson("/api/projects/furniture-studio/assets/mv", { asset: id, to: "models/lamps/desk-lamp.glb" });
    const restored = (await (await postJson("/api/projects/furniture-studio/assets/restore", { asset: `geumul:${id.slice(2)}@v1` })).json()) as { v: number };
    expect(restored.v).toBe(4);
    const { versions } = (await (await get(`/api/projects/furniture-studio/assets/${id}/versions`)).json()) as { versions: { v: number; from?: string }[] };
    expect(versions.at(-1)).toMatchObject({ v: 4, from: "v1" });
    await postJson("/api/projects/furniture-studio/assets/rm", { asset: id });
    const list = (await (await get("/api/projects/furniture-studio/assets")).json()) as { assets: ApiAsset[] };
    expect(list.assets.find((a) => a.id === id)).toBeUndefined();
    const { events } = (await (await get("/api/projects/furniture-studio/activity?limit=4")).json()) as { events: { op?: string }[] };
    expect(events.map((e) => e.op)).toEqual(["remove", "version", "move", "tag"]);
  });

  it("writes a scene edit, logs it, and pushes the scene and the log", async () => {
    const p = page();
    p.send({ type: "watch", project: "furniture-studio", scene: "showroom" });
    expect(p.got[1]).toMatchObject({ type: "scene", scene: "showroom", errors: [], files: { "models/chair.glb": { url: "/api/projects/furniture-studio/files/models/chair.glb" } } });
    const res = await postJson("/api/projects/furniture-studio/scenes/showroom/set", { edits: [{ path: "lights.warm.intensity", value: 55 }] });
    expect(((await res.json()) as { changes: unknown[] }).changes).toEqual([{ path: "lights.warm.intensity", from: 40, to: 55 }]);
    expect(p.got.slice(-2).map((f) => f.type)).toEqual(["scene", "log"]);
    expect(p.got.at(-2)).toMatchObject({ changed: ["lights.warm.intensity"] });
    expect((await get("/api/projects/furniture-studio/files/models/chair.glb")).headers.get("location")).toBe("/mock/models/chair.glb");
  });

  it("refuses an edit that would break the scene", async () => {
    const res = await postJson("/api/projects/furniture-studio/scenes/showroom/set", { edits: [{ path: "lights.warm.intensity", value: "bright" }] });
    expect(res.status).toBe(422);
  });

  it("says a scene is missing", () => {
    const p = page();
    p.send({ type: "watch", project: "furniture-studio", scene: "nope" });
    expect(p.got[1]).toMatchObject({ type: "scene-missing", scene: "nope" });
  });
});

describe("activity", () => {
  it("pages back through the log and the scene logs, newest first", async () => {
    const seen: { at: string; kind: string }[] = [];
    let before: string | null = "";
    while (before !== null) {
      const page = (await (await get(`/api/projects/furniture-studio/activity?limit=5${before ? `&before=${encodeURIComponent(before)}` : ""}`)).json()) as {
        events: { at: string; kind: string }[];
        before: string | null;
      };
      seen.push(...page.events);
      before = page.before;
    }
    const p = mockState().world.projects.get("furniture-studio")!;
    const sceneEntries = [...p.scenes.values()].reduce((n, s) => n + s.log.length, 0);
    expect(seen).toHaveLength(p.events.length + sceneEntries);
    expect([...seen].sort((a, b) => b.at.localeCompare(a.at))).toEqual(seen);
    expect(seen.filter((e) => e.kind === "scene")).toHaveLength(sceneEntries);
  });

  it("narrows to a person and to a kind", async () => {
    const { events } = (await (await get("/api/projects/furniture-studio/activity?who=julia&kinds=asset&limit=200")).json()) as { events: { by: string; kind: string }[] };
    expect(events.length).toBeGreaterThan(0);
    expect(events.every((e) => e.by === "julia" && e.kind === "asset")).toBe(true);
  });
});

/** Where an asset is discussed, a line a place. */
const where = async (id: string) =>
  ((await (await get(`/api/mycelium/threads?ref=geumul:${id.slice(2)}`)).json()) as { room: string; kind: string; title: string; mentions: number }[])
    .map((t) => [t.room, t.kind, t.title, t.mentions].join(" | "));

describe("Mycelium", () => {
  it("lists where an asset is discussed: every room's channel, and the threads that mention it", async () => {
    expect((await where(STUDIO.chair)).sort()).toEqual([
      "factory-sim | channel | #factory-sim | 0",
      "furniture-kit | channel | #furniture-kit | 3",
      "furniture-kit | task | Chair: a back that reads at a glance | 6",
      "furniture-kit | task | Felt colors across the kit | 1",
      "geumul | board | Showroom scene: which chair? | 2",
      "geumul | channel | #geumul | 2",
    ]);
    const rooms = (await (await get("/api/mycelium/rooms")).json()) as { room: string }[];
    expect(rooms.map((r) => r.room)).toEqual(["furniture-kit", "geumul", "factory-sim"]);
  });

  it("lists where a scene is discussed, by its token, and only that scene", async () => {
    const at = async (ref: string) =>
      ((await (await get(`/api/mycelium/threads?ref=${encodeURIComponent(ref)}`)).json()) as { room: string; kind: string; mentions: number }[])
        .filter((t) => t.mentions)
        .map((t) => [t.room, t.kind, t.mentions].join(" | "));
    expect((await at("geumul:scene/showroom")).sort()).toEqual(["geumul | board | 1", "geumul | channel | 1"]);
    expect(await at("geumul:scene/show")).toEqual([]);
    expect((await get("/api/mycelium/threads?ref=geumul:scene/")).status).toBe(400);
  });

  it("posts with what's on screen, and the thread counts it", async () => {
    const res = await postJson("/api/mycelium/post", { room: "furniture-kit", thread: "t_chair", text: "can the back rail go thinner?", context: { token: `geumul:${STUDIO.chair.slice(2)}@v3` } });
    expect(await res.json()).toMatchObject({ room: "furniture-kit", thread: "t_chair", url: expect.stringMatching(/\/rooms\/furniture-kit\/board\/t_chair#m_/) });
    expect(await where(STUDIO.chair)).toContain("furniture-kit | task | Chair: a back that reads at a glance | 7");
    expect((await postJson("/api/mycelium/post", { room: "furniture-kit", thread: "t_nope", text: "x", context: { token: "geumul:x" } })).status).toBe(404);
  });

  it("lists a room's threads, the channel first, then tasks by newest activity, searchable", async () => {
    type Page = { threads: { kind: string; title: string; status?: string; last_activity: string }[]; next: string | null };
    const page = (await (await get("/api/mycelium/rooms/furniture-kit/threads")).json()) as Page;
    expect(page.threads[0]).toMatchObject({ kind: "channel", title: "furniture-kit" });
    const tasks = page.threads.slice(1);
    expect(tasks.map((t) => t.last_activity)).toEqual([...tasks.map((t) => t.last_activity)].sort().reverse());
    expect(tasks.find((t) => t.title === "Felt colors across the kit")?.status).toBe("done");
    const done = (await (await get("/api/mycelium/rooms/furniture-kit/threads?status=done")).json()) as Page;
    expect(done.threads.every((t) => t.status === "done")).toBe(true);
    // by what was said, not only the title
    const felt = (await (await get("/api/mycelium/rooms/furniture-kit/threads?q=stool")).json()) as Page;
    expect(felt.threads.map((t) => t.title)).toEqual(["Felt colors across the kit"]);
    expect((await get("/api/mycelium/rooms/nowhere/threads")).status).toBe(404);
  });

  it("reads a thread oldest first, a board move as a notice", async () => {
    type Page = { messages: { from: string; text: string; notice?: { label: string } }[] };
    const t = (await (await get("/api/mycelium/rooms/furniture-kit/threads/t_chair/messages")).json()) as Page;
    expect(t.messages[0].notice?.label).toBe("New task");
    expect(t.messages[1]).toMatchObject({ from: "julia", text: expect.stringContaining("the chair reads heavy") });
    const channel = (await (await get("/api/mycelium/rooms/furniture-kit/threads/channel/messages")).json()) as Page;
    expect(channel.messages.some((m) => m.text.startsWith("who has"))).toBe(true);
    expect((await get("/api/mycelium/rooms/furniture-kit/threads/t_nope/messages")).status).toBe(404);
  });

  it("says where an asset was worked on: the threads its versions were made in, newest first", async () => {
    const list = (await (await get(`/api/mycelium/worked-on?ref=${encodeURIComponent(`geumul:furniture-studio/${STUDIO.chair.slice(2)}`)}`)).json()) as { title: string; versions: string[] }[];
    expect(list.map((w) => [w.title, w.versions.length])).toEqual([
      ["Chair: a back that reads at a glance", 1],
      ["Felt colors across the kit", 1],
      ["furniture-kit", 1],
    ]);
    expect((await get("/api/mycelium/worked-on")).status).toBe(400);
  });

  it("makes a task, its first message the text", async () => {
    const res = await postJson("/api/mycelium/tasks", { room: "furniture-kit", title: "Legs splay too far", text: "pull them in", for: "design", context: { token: `geumul:${STUDIO.chair.slice(2)}@v3` } });
    expect(res.status).toBe(201);
    const t = (await res.json()) as { thread_id: string; status: string; owner: string };
    expect(t).toMatchObject({ status: "new", owner: "design" });
    const read = (await (await get(`/api/mycelium/rooms/furniture-kit/threads/${t.thread_id}/messages`)).json()) as { messages: { text: string }[] };
    expect(read.messages.at(-1)?.text).toBe("pull them in");
    expect((await postJson("/api/mycelium/tasks", { room: "furniture-kit", text: "no title", context: { token: "geumul:x" } })).status).toBe(400);
  });
});

describe("the in-progress story", () => {
  it("adds a version, edits the scene and says so, each step", async () => {
    const p = page();
    p.send({ type: "watch-assets", project: "pendant-lamp" });
    for (let i = 0; i < 4; i++) play(i);
    const { assets } = (await (await get("/api/projects/pendant-lamp/assets")).json()) as { assets: ApiAsset[] };
    expect(assets.map((a) => [a.path, a.versions])).toEqual([["models/pendant.glb", 7], ["renders/pendant.png", 1]]);
    expect(p.got.filter((f) => f.type === "assets")).toHaveLength(4);
    // and posts each in the pendant's task: 2 mentions to start, then 4 more
    expect(await where(PENDANT.id!)).toContain("furniture-kit | task | A pendant lamp for the dining set | 6");
  });
});

describe("adding projects from the app", () => {
  const post = async (path: string) => (await handleMock(new Request(`http://mock${path}`, { method: "POST" })))!;
  const env = (vars: Record<string, string | undefined>) => {
    for (const [k, v] of Object.entries(vars)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  };
  beforeEach(() => env({ GEUMUL_UI_MOCK_WORLD: "fresh", GEUMUL_UI_MOCK_PICK_MS: "0" }));
  afterEach(() => env({ GEUMUL_UI_MOCK_WORLD: undefined, GEUMUL_UI_MOCK_PICK_MS: undefined, GEUMUL_UI_MOCK_PICKER: undefined }));

  it("starts a fresh machine with no project", async () => {
    expect(((await (await get("/api/projects")).json()) as { projects: unknown[] }).projects).toEqual([]);
  });

  it("adds a folder once, and refuses what isn't one", async () => {
    const first = (await (await postJson("/api/projects", { path: "/home/julia/Desktop/lamp/" })).json()) as { slug: string; path: string };
    expect(first).toMatchObject({ slug: "lamp", path: "/home/julia/Desktop/lamp" });
    expect(await (await postJson("/api/projects", { path: "/home/julia/Desktop/lamp" })).json()).toEqual(first);
    expect((await postJson("/api/projects", { path: "/srv/lamp" })).status).toBe(200);
    expect(((await (await postJson("/api/projects", { path: "/srv/lamp" })).json()) as { slug: string }).slug).toBe("lamp-2");
    expect((await postJson("/api/projects", { path: "lamp" })).status).toBe(400);
    expect((await postJson("/api/projects", { path: "/home/julia" })).status).toBe(400);
  });

  it("copies the example once, with its scene", async () => {
    const ex = (await (await post("/api/projects/example")).json()) as { slug: string; path: string; scenes: string[] };
    expect(ex).toMatchObject({ slug: "geumul-example", path: "/home/julia/geumul-example", scenes: ["example"] });
    expect(((await (await post("/api/projects/example")).json()) as { slug: string }).slug).toBe("geumul-example");
    const scene = (await (await get("/api/projects/geumul-example/scenes/example")).json()) as { errors?: unknown[] };
    expect(scene.errors ?? []).toEqual([]);
  });

  it("picks a folder; a second picker waits its turn; cancel is null; no picker is a 501", async () => {
    env({ GEUMUL_UI_MOCK_PICK_MS: "20" });
    const [a, b] = await Promise.all([post("/api/projects/pick"), post("/api/projects/pick")]);
    expect([a.status, b.status]).toEqual([200, 409]);
    expect(((await a.json()) as { project: { name: string } }).project.name).toBe("chair");
    env({ GEUMUL_UI_MOCK_PICKER: "cancel" });
    expect(await (await post("/api/projects/pick")).json()).toEqual({ project: null });
    env({ GEUMUL_UI_MOCK_PICKER: "off" });
    expect((await post("/api/projects/pick")).status).toBe(501);
  });
});
