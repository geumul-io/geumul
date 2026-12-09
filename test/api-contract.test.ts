// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Mycelium Contributors
//
// From mycelium-frontend/src/mocks/openapi-contract.test.ts. Changed for
// geumul: the spec is hand-written (schema/openapi.json), and it is checked
// against both sides, the mock the UI is designed on and the real server,
// over HTTP and over /api/live.

/**
 * The API's shapes, held to one spec from both sides.
 *
 * `web/src/mocks/` is what the UI is designed against (`npm run dev:mock` and
 * every screenshot), so a mock that drifts from the server means the app is
 * built against a fiction. This checks every route the mock answers against
 * `schema/openapi.json`, and every route the server (the Python geumul's,
 * `geumul app`) answers against the same file, unknown properties included. A field one side has and the
 * spec lacks fails here, in the PR that added it.
 *
 * Routes marked `x-geumul-status` are spec only: the mock answers them and the
 * server may not yet, so they are checked only when it does.
 *
 * The Mycelium relay is checked against a stand-in mycelium CLI
 * (geumul-cli/tests/fixtures/fake_mycelium.py), set as `[mycelium] cli` in a
 * GEUMUL_HOME of the test's own, and asked as the app's own page asks. A
 * running server (GEUMUL_CONTRACT_URL) has the real one: its reads are checked
 * if it has a Mycelium, and nothing is ever posted to it.
 *
 * The server is started from bin/geumul (uv runs geumul-cli), on a copy of
 * parity's project. GEUMUL_CONTRACT_URL=http://127.0.0.1:5180 checks a server
 * already running instead: it reads that server's first project with a scene
 * and an asset. Its writes run only with GEUMUL_CONTRACT_WRITES=1, since they
 * change that project.
 */

import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { statusSchema, validate, type Schema, type Spec } from "../web/src/lib/openapi-schema.ts";
import { STUDIO } from "../web/src/mocks/fixtures.ts";
import { handleMock, mockState, resetMock } from "../web/src/mocks/handlers.ts";
import { mockSocket } from "../web/src/mocks/socket.ts";
import { tempDir } from "./temp.ts";

const ROOT = path.resolve(import.meta.dirname, "..");
const SPEC: Spec = JSON.parse(readFileSync(path.join(ROOT, "schema", "openapi.json"), "utf8"));
const OPTIONS = { rejectUnknownProperties: true };
const ref = (name: string): Schema => ({ $ref: `#/components/schemas/${name}` });

type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

/** The values a side's requests are made with. */
interface Params {
  slug: string;
  scene: string;
  /** An asset with two versions or more. */
  id: string;
  /** A tag the asset has. */
  tag: string;
  /** The project's folder. */
  root: string;
  /** A file in the project to add (and later remove), from its top. */
  file: string;
  room: string;
  /** A thread in that room, and whether posting there is only pretend (the mock, the stand-in CLI). */
  thread: string;
  pretendMycelium: boolean;
}

interface Route {
  path: string;
  method: "get" | "post";
  url: string;
  body?: unknown;
  /** The status a correct server answers. */
  status?: number;
}

const json = (body: unknown): RequestInit => ({ method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

/** Every request to check, in an order that leaves each one something to act on. */
function routes(p: Params, writes: boolean): Route[] {
  const s = encodeURIComponent(p.slug);
  const token = `geumul:${p.id.slice(2)}`;
  const reads: Route[] = [
    { path: "/api/health", method: "get", url: "/api/health" },
    { path: "/api/projects", method: "get", url: "/api/projects" },
    { path: "/api/projects/{slug}/scenes/{scene}", method: "get", url: `/api/projects/${s}/scenes/${p.scene}` },
    { path: "/api/projects/{slug}/scenes/{scene}", method: "get", url: `/api/projects/${s}/scenes/no-such-scene`, status: 404 },
    { path: "/api/projects/{slug}/scenes/{scene}/thumb", method: "get", url: `/api/projects/${s}/scenes/no-such-scene/thumb`, status: 404 },
    { path: "/api/projects/{slug}/scenes/{scene}/versions", method: "get", url: `/api/projects/${s}/scenes/${p.scene}/versions` },
    { path: "/api/projects/{slug}/undo", method: "post", url: `/api/projects/${s}/undo`, body: { kind: "scene", scene: p.scene, v: 999 }, status: 404 },
    { path: "/api/projects/{slug}/checkouts", method: "get", url: `/api/projects/${s}/checkouts` },
    { path: "/api/projects/{slug}/checkouts", method: "get", url: "/api/projects/no-such-project/checkouts", status: 404 },
    { path: "/api/projects/{slug}/assets", method: "get", url: `/api/projects/${s}/assets` },
    { path: "/api/projects/{slug}/assets", method: "get", url: `/api/projects/${s}/assets?tag=${p.tag}&animated=0` },
    { path: "/api/projects/{slug}/assets", method: "get", url: `/api/projects/${s}/assets?animated=maybe`, status: 400 },
    { path: "/api/projects/{slug}/assets", method: "get", url: "/api/projects/no-such-project/assets", status: 404 },
    { path: "/api/projects/{slug}/assets/{id}/versions", method: "get", url: `/api/projects/${s}/assets/${p.id}/versions` },
    { path: "/api/projects/{slug}/assets/{id}/versions", method: "get", url: `/api/projects/${s}/assets/a_00000000/versions`, status: 404 },
    { path: "/api/projects/{slug}/activity", method: "get", url: `/api/projects/${s}/activity?limit=3` },
    { path: "/api/projects/{slug}/assets/{id}/worked-on", method: "get", url: `/api/projects/${s}/assets/${p.id}/worked-on` },
    { path: "/api/projects/{slug}/scenes/{scene}/worked-on", method: "get", url: `/api/projects/${s}/scenes/${p.scene}/worked-on` },
    { path: "/api/projects/{slug}/assets/{id}/worked-on", method: "get", url: `/api/projects/${s}/assets/a_00000000/worked-on`, status: 404 },
    { path: "/api/projects/{slug}/scenes/{scene}/worked-on", method: "get", url: `/api/projects/${s}/scenes/no-such-scene/worked-on`, status: 404 },
    { path: "/api/projects/{slug}/assets/folders", method: "get", url: `/api/projects/${s}/assets/folders` },
    { path: "/api/mycelium/rooms", method: "get", url: "/api/mycelium/rooms" },
    { path: "/api/mycelium/me", method: "get", url: "/api/mycelium/me" },
    { path: "/api/mycelium/threads", method: "get", url: `/api/mycelium/threads?ref=${token}` },
    { path: "/api/mycelium/threads", method: "get", url: `/api/mycelium/threads?ref=${encodeURIComponent(`geumul:scene/${p.scene}`)}` },
    { path: "/api/mycelium/threads", method: "get", url: "/api/mycelium/threads", status: 400 },
    { path: "/api/mycelium/rooms/{room}/threads", method: "get", url: `/api/mycelium/rooms/${p.room}/threads` },
    { path: "/api/mycelium/rooms/{room}/threads", method: "get", url: `/api/mycelium/rooms/${p.room}/threads?status=done&limit=2` },
    { path: "/api/mycelium/rooms/{room}/threads", method: "get", url: `/api/mycelium/rooms/${p.room}/threads?status=mine`, status: 400 },
    { path: "/api/mycelium/rooms/{room}/threads", method: "get", url: "/api/mycelium/rooms/no-such-room/threads", status: 404 },
    ...(p.thread ? [{ path: "/api/mycelium/rooms/{room}/threads/{thread}/messages", method: "get", url: `/api/mycelium/rooms/${p.room}/threads/${p.thread}/messages?limit=2` } satisfies Route] : []),
    { path: "/api/mycelium/rooms/{room}/threads/{thread}/messages", method: "get", url: `/api/mycelium/rooms/${p.room}/threads/channel/messages` },
    { path: "/api/mycelium/rooms/{room}/threads/{thread}/messages", method: "get", url: `/api/mycelium/rooms/${p.room}/threads/t_gone/messages`, status: 404 },
    { path: "/api/mycelium/rooms/{room}/members", method: "get", url: `/api/mycelium/rooms/${p.room}/members` },
    { path: "/api/mycelium/rooms/{room}/members", method: "get", url: "/api/mycelium/rooms/no-such-room/members", status: 404 },
  ];
  if (!writes) return reads;
  const a = (op: string) => `/api/projects/{slug}/assets/${op}`;
  const at = (op: string) => `/api/projects/${s}/assets/${op}`;
  const stamp = Date.now().toString(36);
  const mycelium: Route[] = p.pretendMycelium
    ? [
        { path: "/api/mycelium/post", method: "post", url: "/api/mycelium/post", body: { room: p.room, text: `about ${token}`, context: { token: `${token}@v1`, camera: { position: [0, 1, 3], target: [0, 0.4, 0], fov: 35 }, clip: { name: "Wave", time: 0.5 } } } },
        { path: "/api/mycelium/post", method: "post", url: "/api/mycelium/post", body: { room: p.room, thread: p.thread, text: "in the chair's task", context: { token } } },
        // nothing open on the page (Home, the Library): the text alone
        { path: "/api/mycelium/post", method: "post", url: "/api/mycelium/post", body: { room: p.room, text: "nothing open" } },
        // a context names what was on screen: one without its token is refused
        { path: "/api/mycelium/post", method: "post", url: "/api/mycelium/post", body: { room: p.room, text: "a context without its token", context: {} }, status: 400 },
        { path: "/api/mycelium/tasks", method: "post", url: "/api/mycelium/tasks", body: { room: p.room, title: "A thinner back rail", text: "it reads heavy", for: "@design", context: { token } } },
        { path: "/api/mycelium/tasks", method: "post", url: "/api/mycelium/tasks", body: { room: p.room, title: "Nothing open", text: "" } },
        { path: "/api/mycelium/tasks", method: "post", url: "/api/mycelium/tasks", body: { room: p.room, title: "A context without its token", text: "", context: {} }, status: 400 },
        // the stand-in CLI takes m_mine as a message of the person's that mentions the member
        { path: "/api/mycelium/interrupt", method: "post", url: "/api/mycelium/interrupt", body: { room: p.room, message_id: "m_mine", handle: "@design" } },
        { path: "/api/mycelium/interrupt", method: "post", url: "/api/mycelium/interrupt", body: { room: p.room, message_id: "m_mine", handle: "--all" }, status: 400 },
      ]
    : [];
  return [
    ...reads,
    // the project's own folder is on the list already: added again, it answers its entry
    { path: "/api/projects", method: "post", url: "/api/projects", body: { path: p.root } },
    { path: "/api/projects", method: "post", url: "/api/projects", body: { path: "models" }, status: 400 },
    { path: "/api/projects/{slug}/scenes/{scene}/set", method: "post", url: `/api/projects/${s}/scenes/${p.scene}/set`, body: { edits: [{ path: "camera.fov", value: 31 }] } },
    { path: "/api/projects/{slug}/scenes/{scene}/set", method: "post", url: `/api/projects/${s}/scenes/${p.scene}/set`, body: { edits: [{ path: "camera.fov", value: "wide" }] }, status: 422 },
    { path: a("add"), method: "post", url: at("add"), body: { files: [`${p.root}/${p.file}`], note: "from the contract test", tags: ["contract"], meta: { license: "CC0-1.0" }, thread: { room: "contract", task: "work/contract" } } },
    { path: a("meta"), method: "post", url: at("meta"), body: { asset: p.id, set: { style: "contract", source: null } } },
    { path: a("meta"), method: "post", url: at("meta"), body: { asset: p.id }, status: 400 },
    { path: a("tag"), method: "post", url: at("tag"), body: { asset: p.id, tags: ["contract-tag"] } },
    { path: a("lighting"), method: "post", url: at("lighting"), body: { asset: p.id, lighting: { lights: { key: { type: "directional", intensity: 3 } } } } },
    { path: a("lighting"), method: "post", url: at("lighting"), body: { asset: p.id, lighting: null } },
    { path: a("lighting"), method: "post", url: at("lighting"), body: { asset: p.id }, status: 400 },
    { path: a("untag"), method: "post", url: at("untag"), body: { asset: p.id, tags: ["contract-tag"] } },
    { path: a("restore"), method: "post", url: at("restore"), body: { asset: p.id, v: "v1", force: true } },
    { path: a("restore"), method: "post", url: at("restore"), body: { asset: p.id, v: "v999" }, status: 422 },
    { path: a("mv"), method: "post", url: at("mv"), body: { asset: p.id, to: `${p.root}/moved/${p.id}-${Date.now().toString(36)}.glb` } },
    // the Library's: paths from the project's top, several things, folders
    { path: a("mv"), method: "post", url: at("mv"), body: { assets: [p.id], to: `moved-${Date.now().toString(36)}/` } },
    // Undo: your last move run backwards; an id it doesn't know, refused; a body it can't read, 400
    { path: a("mv"), method: "post", url: at("mv"), body: { undo: true } },
    { path: a("mv"), method: "post", url: at("mv"), body: { undo: "m_0000000000" }, status: 422 },
    { path: a("mv"), method: "post", url: at("mv"), body: { undo: 3 }, status: 400 },
    { path: a("mkdir"), method: "post", url: at("mkdir"), body: { path: `contract-${stamp}` } },
    { path: a("mkdir"), method: "post", url: at("mkdir"), body: { path: `contract-${stamp}` }, status: 422 },
    { path: a("rmdir"), method: "post", url: at("rmdir"), body: { path: `contract-${stamp}` } },
    { path: a("rmdir"), method: "post", url: at("rmdir"), body: { path: `contract-${stamp}` }, status: 422 },
    { path: a("tag"), method: "post", url: at("tag"), body: {}, status: 400 },
    { path: "/api/projects/{slug}/room", method: "post", url: `/api/projects/${s}/room`, body: { room: p.room } },
    { path: "/api/projects/{slug}/room", method: "post", url: `/api/projects/${s}/room`, body: { room: 3 }, status: 400 },
    { path: "/api/projects/{slug}/room", method: "post", url: "/api/projects/no-such-project/room", body: { room: p.room }, status: 404 },
    // the model page's actions (#109): Make a scene from it and Render a sheet ask as the page does;
    // Export… needs Blender, so here only its refusal (the mock's 200 is checked below)
    { path: "/api/projects/{slug}/scenes", method: "post", url: `/api/projects/${s}/scenes`, body: { name: `from-the-page-${Date.now().toString(36)}`, from: p.file } },
    { path: "/api/projects/{slug}/scenes", method: "post", url: `/api/projects/${s}/scenes`, body: { name: "not a name" }, status: 422 },
    { path: "/api/projects/{slug}/render", method: "post", url: `/api/projects/${s}/render`, body: { target: "../outside.glb", options: { sheet: ["light", "dark"] } }, status: 422 },
    { path: a("export"), method: "post", url: at("export"), body: { asset: p.id, format: "obj" }, status: 422 },
    { path: a("rm"), method: "post", url: at("rm"), body: { asset: p.file } },
    { path: a("gc"), method: "post", url: at("gc"), body: { dryRun: true } },
    { path: a("sync"), method: "post", url: at("sync"), body: { dryRun: true } },
    ...mycelium,
  ];
}

const specOnly = (r: Route) => "x-geumul-status" in ((SPEC.paths[r.path] as Record<string, Record<string, unknown>>)[r.method] ?? {});

/** Runs each route and returns its problems: an undocumented status, or a body off the spec. */
async function check(f: Fetch, list: Route[], opts: { skipSpecOnly: boolean; mayLackMycelium?: boolean }): Promise<{ checked: string[]; problems: string[] }> {
  const checked: string[] = [];
  const problems: string[] = [];
  for (const r of list) {
    const res = await f(r.url, r.method === "post" ? json(r.body) : undefined);
    if (specOnly(r) && opts.skipSpecOnly && res.status === 404) continue;
    // a machine with no Mycelium answers the relay with a 503, as it should
    if (opts.mayLackMycelium && r.path.startsWith("/api/mycelium/") && res.status === 503) continue;
    const label = `${r.method.toUpperCase()} ${r.url} → ${res.status}`;
    checked.push(label);
    const text = await res.text();
    if (res.status !== (r.status ?? 200)) problems.push(`${label}: expected ${r.status ?? 200}: ${text.slice(0, 200)}`);
    const operation = (SPEC.paths[r.path] as Record<string, unknown>)[r.method];
    const schema = statusSchema(operation, res.status);
    if (!schema) {
      problems.push(`${label}: no ${res.status} in the spec`);
      continue;
    }
    const errors = validate(JSON.parse(text), schema, SPEC, OPTIONS);
    if (errors.length) problems.push(`${label}\n    ${errors.join("\n    ")}`);
  }
  return { checked, problems };
}

/** Checks each frame against the spec's LiveFrame. */
function frameProblems(frames: unknown[]): string[] {
  return frames.flatMap((f) => validate(f, ref("LiveFrame"), SPEC, OPTIONS).map((e) => `${(f as { type?: string }).type}: ${e}`));
}

// ---------- the mock ----------

describe("the mock against the spec", () => {
  beforeAll(() => resetMock());
  afterAll(() => resetMock());
  const f: Fetch = async (url, init) => (await handleMock(new Request(`http://mock${url}`, init)))!;
  // the fixtures name their assets once the mock's world is made
  const mock = (): Params => {
    mockState();
    return { slug: "furniture-studio", scene: "showroom", id: STUDIO.chair, tag: "hero", root: "/home/julia/work/furniture-studio", file: "models/side-table.glb", room: "furniture-kit", thread: "t_chair", pretendMycelium: true };
  };

  it("answers every route, reads and writes, in the spec's shapes", async () => {
    const list = routes(mock(), true);
    const { checked, problems } = await check(f, list, { skipSpecOnly: false });
    expect(problems).toEqual([]);
    expect(checked.length).toBe(list.length);
  });

  it("takes back an Activity row, or refuses saying what changed since, in the spec's shapes", async () => {
    resetMock();
    const p = mock();
    const s = encodeURIComponent(p.slug);
    const problems: string[] = [];
    const undo = (body: unknown) => f(`/api/projects/${s}/undo`, json(body));
    const sceneNow = async () => ((await (await f(`/api/projects/${s}/scenes/${p.scene}`)).json()) as { raw: { camera: { fov: number } } }).raw;
    const was = (await sceneNow()).camera.fov;
    await f(`/api/projects/${s}/scenes/${p.scene}/set`, json({ edits: [{ path: "camera.fov", value: was + 7 }] }));
    const rows = ((await (await f(`/api/projects/${s}/scenes/${p.scene}/versions`)).json()) as { versions: { v: number }[] }).versions;
    const newest = rows[rows.length - 1].v;
    const done = await undo({ kind: "scene", scene: p.scene, v: newest });
    expect(done.status).toBe(200);
    problems.push(...validate(await done.json(), ref("SceneUndone"), SPEC, OPTIONS));
    expect((await sceneNow()).camera.fov).toBe(was);
    const after = ((await (await f(`/api/projects/${s}/scenes/${p.scene}/versions`)).json()) as { versions: { undoes?: string }[] }).versions;
    expect(after[after.length - 1].undoes).toBe(`v${newest}`);
    // the fov changed again in the undo itself: undoing the set again is refused
    const refused = await undo({ kind: "scene", scene: p.scene, v: newest });
    expect(refused.status).toBe(409);
    expect(((await refused.json()) as { error: string }).error).toBe(`camera.fov changed since, in v${newest + 1}. Undoing v${newest} would lose that, so nothing was undone.`);
    // a model: a restore made its newest version, and undoing that puts the one before back
    const restored = (await (await f(`/api/projects/${s}/assets/restore`, json({ asset: p.id, v: "v1" }))).json()) as { v: number };
    const back = await undo({ kind: "asset", id: p.id, v: restored.v });
    expect(back.status).toBe(200);
    problems.push(...validate(await back.json(), ref("AssetUndone"), SPEC, OPTIONS));
    expect((await undo({ kind: "asset", id: p.id, v: 1 })).status).toBe(409);
    // a move, run backwards; a second time it's refused
    const moved = (await (await f(`/api/projects/${s}/assets/mv`, json({ asset: p.id, to: "contract-undo/" }))).json()) as { move: string };
    const unmoved = await undo({ kind: "move", id: moved.move });
    expect(unmoved.status).toBe(200);
    problems.push(...validate(await unmoved.json(), ref("MoveUndone"), SPEC, OPTIONS));
    expect((await undo({ kind: "move", id: moved.move })).status).toBe(409);
    expect((await undo({ kind: "move", id: "m_0000000000" })).status).toBe(404);
    expect(problems).toEqual([]);
  });

  it("answers the model page's Export… and Render a sheet in the spec's shapes", async () => {
    const p = mock();
    const s = encodeURIComponent(p.slug);
    const problems: string[] = [];
    const made = await f(`/api/projects/${s}/assets/export`, json({ asset: p.id, format: "usdz", scale: 1, up: "y", v: 1 }));
    expect(made.status).toBe(200);
    problems.push(...validate(await made.json(), ref("Exported"), SPEC, OPTIONS));
    const again = await f(`/api/projects/${s}/assets/export`, json({ asset: p.id, format: "usdz", v: 1 }));
    expect(again.status).toBe(422);
    expect(((await again.json()) as { error: string }).error).toMatch(/ is there already\.$/);
    // the route test before this one moves and removes assets: render one that's there
    const listed = (await (await f(`/api/projects/${s}/assets`)).json()) as { assets: { path: string }[] };
    const model = listed.assets.find((x) => x.path.endsWith(".glb"))!.path;
    const sheet = await f(`/api/projects/${s}/render`, json({ target: model, options: { sheet: ["light", "dark"] } }));
    expect(sheet.status).toBe(200);
    problems.push(...validate(await sheet.json(), ref("ProjectRendered"), SPEC, OPTIONS));
    expect(problems).toEqual([]);
  });

  it("lists each scene's shots with its project, as the server does", async () => {
    mock();
    const { projects } = (await (await f("/api/projects")).json()) as { projects: { slug: string; shots: Record<string, unknown> }[] };
    expect(projects.find((p) => p.slug === "furniture-studio")?.shots).toEqual({ showroom: [{ name: "turntable", duration: 6 }] });
  });

  it("covers every JSON route in the spec", () => {
    const listed = new Set(routes(mock(), true).map((r) => `${r.method} ${r.path}`));
    // The CLI's own routes are never the page's, so the mock hasn't them: checked against the server below.
    const cli = (op: unknown) => (op as Record<string, unknown>)["x-geumul-caller"] === "cli";
    const json = Object.entries(SPEC.paths).flatMap(([p, ops]) =>
      Object.entries(ops as Record<string, unknown>).filter(([, op]) => statusSchema(op, 200) && !cli(op)).map(([m]) => `${m} ${p}`),
    );
    // Without a case: forget drops a story, the theme is a 204, the picker and reveal open a window on
    // the machine, and the example writes into the real home folder (the mock's are checked below).
    expect(json.filter((r) => !listed.has(r)).sort()).toEqual([
      "get /api/theme",
      "post /api/projects/example",
      "post /api/projects/pick",
      "post /api/projects/{slug}/forget",
      "post /api/reveal",
    ]);
  });

  it("adds the example and a picked folder in the spec's shapes", async () => {
    process.env.GEUMUL_UI_MOCK_PICK_MS = "0";
    const list: Route[] = [
      { path: "/api/projects/example", method: "post", url: "/api/projects/example" },
      { path: "/api/projects/pick", method: "post", url: "/api/projects/pick" },
    ];
    const { problems } = await check(f, list, { skipSpecOnly: false });
    delete process.env.GEUMUL_UI_MOCK_PICK_MS;
    expect(problems).toEqual([]);
  });

  it("pushes the spec's frames on /api/live", async () => {
    resetMock();
    const frames: unknown[] = [];
    const socket = mockSocket((fr) => frames.push(fr));
    for (const m of [
      { type: "watch", project: "furniture-studio", scene: "showroom" },
      { type: "watch-assets", projects: "*" },
      { type: "watch-room", room: "furniture-kit" },
    ]) socket.receive(JSON.stringify(m));
    await f("/api/projects/furniture-studio/scenes/showroom/set", json({ edits: [{ path: "camera.fov", value: 29 }] }));
    await f("/api/projects/furniture-studio/assets/tag", json({ asset: STUDIO.lamp, tags: ["live"] }));
    socket.receive(JSON.stringify({ type: "watch", project: "furniture-studio", scene: "nope" }));
    socket.close();
    expect(new Set(frames.map((x) => (x as { type: string }).type))).toEqual(new Set(["hello", "scene", "log", "assets", "scene-missing", "room-activity"]));
    expect(frameProblems(frames)).toEqual([]);
  });
});

// ---------- the server ----------

const GEUMUL = path.join(ROOT, "bin", "geumul");
const FAKE_MYCELIUM = path.join(ROOT, "geumul-cli", "tests", "fixtures", "fake_mycelium.py");

/** Runs geumul in a folder, writing locally (no server started for it). */
function geumul(cwd: string, env: NodeJS.ProcessEnv, ...args: string[]): void {
  const r = spawnSync(GEUMUL, args, { cwd, encoding: "utf8", env: { ...env, GEUMUL_WRITER: "local" } });
  expect(r.status, `geumul ${args.join(" ")}: ${r.stderr}`).toBe(0);
}

/** A project made from parity's fixture, its models and the swatch added (the chair twice), and `geumul app` on it. */
async function pythonServer(): Promise<{ server: ChildProcess; url: string; params: Params }> {
  const root = tempDir("geumul-contract-");
  // its own GEUMUL_HOME: the project list, and [mycelium] cli set to the stand-in
  const home = tempDir("geumul-contract-home-");
  writeFileSync(path.join(home, "config.toml"), `[mycelium]\ncli = ${JSON.stringify(`python3 ${FAKE_MYCELIUM}`)}\n`);
  // what the stand-in's `room watch` hears: a turn starting in the chair's task, and the reply that ends it
  const said = path.join(home, "watch.jsonl");
  writeFileSync(said, [
    { type: "agent_activity", handle: "design", state: "responding", episode: "urn:mycelium:episode:geumul:t_chair", ttl_s: 90, task: { key: "work/chair-back-rail", title: "Chair: a thinner back rail" } },
    { message_type: "direct", sender_handle: "design", content: "thinner now", episode: "urn:mycelium:episode:geumul:t_chair" },
  ].map((x) => JSON.stringify(x) + "\n").join(""));
  const env = { ...process.env, GEUMUL_HOME: home, FAKE_MYCELIUM_WATCH: said };
  cpSync(path.join(ROOT, "parity", "project"), root, { recursive: true });
  mkdirSync(path.join(root, ".git"));
  geumul(root, env, "add", "models/robot-arm.glb", "models/chair.glb", "textures/swatch.png", "--tag", "fixture");
  cpSync(path.join(ROOT, "parity", "inputs", "chair-v2.glb"), path.join(root, "models", "chair.glb"));
  geumul(root, env, "add", "models/chair.glb", "--tag", "fixture");
  cpSync(path.join(root, "models", "ball.glb"), path.join(root, "models", "ball-copy.glb"));
  const server = spawn(GEUMUL, ["--json", "app", "--port", "0"], { cwd: root, env, stdio: ["ignore", "pipe", "inherit"] });
  // its one line is the answer: { ok, command, result: { url, port, reused }, … }
  const first = await new Promise<string>((resolve, reject) => {
    let got = "";
    server.stdout!.on("data", (d: Buffer) => {
      got += String(d);
      if (got.includes("\n")) resolve(got.slice(0, got.indexOf("\n")));
    });
    server.once("exit", (code) => reject(new Error(`geumul app exited (${code}) before it listened`)));
  });
  const url = (JSON.parse(first) as { result?: { url?: string } }).result?.url;
  if (!url) {
    server.kill();
    throw new Error(`geumul app's answer has no result.url: ${first}`);
  }
  const { projects } = (await (await fetch(new URL("/api/projects", url))).json()) as { projects: { slug: string; path: string }[] };
  const slug = projects.find((p) => p.path === root)!.slug;
  const res = await fetch(new URL(`/api/projects/${slug}/assets?q=chair.glb`, url));
  const id = ((await res.json()) as { assets: { id: string }[] }).assets[0].id;
  return { server, url, params: { slug, scene: "lineup", id, tag: "fixture", root, file: "models/ball-copy.glb", room: "geumul", thread: "t_chair", pretendMycelium: true } };
}

/** The first project of a running server with a scene that reads clean and an asset (of two versions or more, if any). */
async function discover(f: Fetch): Promise<Params> {
  const { projects } = (await (await f("/api/projects")).json()) as { projects: { slug: string; path: string; scenes: string[]; missing: boolean }[] };
  for (const p of projects.filter((x) => !x.missing && x.scenes.length)) {
    const res = await f(`/api/projects/${encodeURIComponent(p.slug)}/assets`);
    if (!res.ok) continue;
    const { assets } = (await res.json()) as { assets: { id: string; versions: number; tags: string[]; path: string }[] };
    const a = assets.find((x) => x.versions > 1) ?? assets[0];
    if (!a) continue;
    // a scene with errors can't take a `set`: the first that reads clean
    let scene: string | undefined;
    for (const name of p.scenes) {
      const got = await f(`/api/projects/${encodeURIComponent(p.slug)}/scenes/${encodeURIComponent(name)}`);
      if (got.ok && !((await got.json()) as { errors?: unknown[] }).errors?.length) {
        scene = name;
        break;
      }
    }
    if (!scene) continue;
    // Its writes add and remove a copy of the asset's own file (needs GEUMUL_CONTRACT_WRITES=1),
    // as `mv` moves the asset itself first: an rm by the asset's path would find nothing there.
    const file = a.path.replace(/(\.[^./]+)?$/, (ext) => `-contract-${Date.now().toString(36)}${ext}`);
    if (WRITES && existsSync(path.join(p.path, a.path))) cpSync(path.join(p.path, a.path), path.join(p.path, file));
    return { slug: p.slug, scene, id: a.id, tag: a.tags[0] ?? "none", root: p.path, file, room: "geumul", thread: "", pretendMycelium: false };
  }
  throw new Error("no project with a scene and an asset on that server");
}

const EXTERNAL = process.env.GEUMUL_CONTRACT_URL;
const WRITES = process.env.GEUMUL_CONTRACT_WRITES === "1";

describe(EXTERNAL ? `the server at ${EXTERNAL} against the spec` : "the server against the spec", () => {
  let server: ChildProcess | undefined;
  let base = EXTERNAL ?? "";
  let params: Params;
  // the relay answers the app's own page only: ask as it does
  const f: Fetch = (url, init) => {
    if (!url.startsWith("/api/mycelium/")) return fetch(new URL(url, base), init);
    const page = { origin: new URL(base).origin, "sec-fetch-site": "same-origin" };
    return fetch(new URL(url, base), { ...init, headers: { ...(init?.headers as Record<string, string>), ...page } });
  };

  beforeAll(async () => {
    if (EXTERNAL) params = await discover(f);
    else {
      let url: string;
      ({ server, url, params } = await pythonServer());
      base = url;
    }
  }, 60_000);
  afterAll(async () => {
    if (server && server.exitCode === null) {
      const gone = new Promise((r) => server!.once("exit", r));
      server.kill("SIGTERM");
      await gone;
    }
  });

  it("answers its routes in the spec's shapes", async () => {
    const writes = !EXTERNAL || WRITES;
    const { checked, problems } = await check(f, routes(params, writes), { skipSpecOnly: true, mayLackMycelium: !!EXTERNAL });
    expect(problems).toEqual([]);
    // the relay is the server's own now: asked of the stand-in CLI, it answers every case
    if (!EXTERNAL) {
      expect(checked.filter((c) => c.includes("/api/mycelium/"))).toEqual([
        "GET /api/mycelium/rooms → 200",
        "GET /api/mycelium/me → 200",
        `GET /api/mycelium/threads?ref=geumul:${params.id.slice(2)} → 200`,
        `GET /api/mycelium/threads?ref=geumul%3Ascene%2F${params.scene} → 200`,
        "GET /api/mycelium/threads → 400",
        `GET /api/mycelium/rooms/${params.room}/threads → 200`,
        `GET /api/mycelium/rooms/${params.room}/threads?status=done&limit=2 → 200`,
        `GET /api/mycelium/rooms/${params.room}/threads?status=mine → 400`,
        "GET /api/mycelium/rooms/no-such-room/threads → 404",
        `GET /api/mycelium/rooms/${params.room}/threads/${params.thread}/messages?limit=2 → 200`,
        `GET /api/mycelium/rooms/${params.room}/threads/channel/messages → 200`,
        `GET /api/mycelium/rooms/${params.room}/threads/t_gone/messages → 404`,
        `GET /api/mycelium/rooms/${params.room}/members → 200`,
        "GET /api/mycelium/rooms/no-such-room/members → 404",
        "POST /api/mycelium/post → 200",
        "POST /api/mycelium/post → 200",
        "POST /api/mycelium/post → 200",
        "POST /api/mycelium/post → 400",
        "POST /api/mycelium/tasks → 200",
        "POST /api/mycelium/tasks → 200",
        "POST /api/mycelium/tasks → 400",
        "POST /api/mycelium/interrupt → 200",
        "POST /api/mycelium/interrupt → 400",
      ]);
    }
    // the spec-only routes are the ones a server may not answer yet
    expect(checked.length).toBeGreaterThanOrEqual(routes(params, writes).filter((r) => !specOnly(r)).length);
  }, 30_000);

  it("pushes the spec's frames on /api/live", async () => {
    const url = new URL("/api/live", base);
    url.protocol = "ws:";
    const ws = new WebSocket(url, { origin: base.replace(/\/$/, "") });
    const frames: unknown[] = [];
    ws.on("message", (d) => frames.push(JSON.parse(String(d))));
    await new Promise((r) => ws.once("open", r));
    // watch-assets first: the server reads a socket's messages in order and answers
    // watch-assets with nothing, so the scene frame (watch's answer) is what says both are
    // in place. The other way round, a tag could land before watch-assets is read, and
    // push no assets frame.
    ws.send(JSON.stringify({ type: "watch-assets", project: params.slug }));
    ws.send(JSON.stringify({ type: "watch", project: params.slug, scene: params.scene }));
    const until = async (type: string) => {
      const end = Date.now() + 5000;
      while (!frames.some((x) => (x as { type: string }).type === type)) {
        if (Date.now() > end) throw new Error(`no ${type} frame`);
        await new Promise((r) => setTimeout(r, 20));
      }
    };
    await until("scene");
    if (!EXTERNAL || WRITES) {
      // values it can't already have: an edit or a tag that changes nothing pushes nothing
      await f(`/api/projects/${encodeURIComponent(params.slug)}/scenes/${params.scene}/set`, json({ edits: [{ path: "camera.fov", value: 30 + (Date.now() % 997) / 100 }] }));
      await f(`/api/projects/${encodeURIComponent(params.slug)}/assets/tag`, json({ asset: params.id, tags: [`live-${Date.now().toString(36)}`] }));
      await until("log");
      await until("assets");
    }
    ws.send(JSON.stringify({ type: "watch", project: params.slug, scene: "no-such-scene" }));
    await until("scene-missing");
    if (!EXTERNAL) {
      // who is working, from the stand-in's `room watch --activity`
      ws.send(JSON.stringify({ type: "watch-room", room: params.room }));
      await until("room-activity");
      await until("room-said");
      ws.send(JSON.stringify({ type: "unwatch-room" }));
    }
    ws.close();
    expect(frameProblems(frames)).toEqual([]);
  }, 20_000);

  it.skipIf(!!EXTERNAL)("answers the CLI's own routes, as an agent uses them over a link, in the spec's shapes", async () => {
    const s = encodeURIComponent(params.slug);
    const problems: string[] = [];
    const as = { "x-geumul-agent": "contract" };
    const agent: Fetch = (url, init) => fetch(new URL(url, base), { ...init, headers: { ...(init?.headers as Record<string, string>), ...as } });

    const list: Route[] = [
      { path: "/api/hello", method: "get", url: "/api/hello" },
      { path: "/api/projects/{slug}/scenes/{scene}/changes", method: "get", url: `/api/projects/${s}/scenes/${params.scene}/changes` },
      { path: "/api/projects/{slug}/scenes/{scene}/changes", method: "get", url: `/api/projects/${s}/scenes/no-such-scene/changes`, status: 404 },
      // the studio isn't open on it: the camera a shot keys --from studio isn't there
      { path: "/api/projects/{slug}/scenes/{scene}/camera", method: "get", url: `/api/projects/${s}/scenes/${params.scene}/camera`, status: 404 },
      { path: "/api/projects/{slug}/scenes/{scene}/set", method: "post", url: `/api/projects/${s}/scenes/${params.scene}/set`, body: { edits: [{ path: "camera.fov", value: 33 }] } },
      // its versions, one as it was, and a restore of one (scene/versions.py)
      { path: "/api/projects/{slug}/scenes/{scene}/versions", method: "get", url: `/api/projects/${s}/scenes/${params.scene}/versions` },
      { path: "/api/projects/{slug}/scenes/{scene}/versions", method: "get", url: `/api/projects/${s}/scenes/no-such-scene/versions`, status: 404 },
      { path: "/api/projects/{slug}/scenes/{scene}", method: "get", url: `/api/projects/${s}/scenes/${params.scene}?v=1` },
      { path: "/api/projects/{slug}/scenes/{scene}", method: "get", url: `/api/projects/${s}/scenes/${params.scene}?v=999`, status: 422 },
      { path: "/api/projects/{slug}/scenes/{scene}", method: "get", url: `/api/projects/${s}/scenes/${params.scene}?v=x`, status: 400 },
      { path: "/api/projects/{slug}/assets/restore", method: "post", url: `/api/projects/${s}/assets/restore`, body: { scene: params.scene, v: 1 } },
      { path: "/api/projects/{slug}/assets/restore", method: "post", url: `/api/projects/${s}/assets/restore`, body: { scene: params.scene, v: 999 }, status: 422 },
      // Activity's Undo (the success cases are geumul-cli's tests/test_server.py)
      { path: "/api/projects/{slug}/undo", method: "post", url: `/api/projects/${s}/undo`, body: { kind: "scene", scene: params.scene, v: 999 }, status: 404 },
      { path: "/api/projects/{slug}/undo", method: "post", url: `/api/projects/${s}/undo`, body: { kind: "scene", scene: params.scene }, status: 400 },
      { path: "/api/projects/{slug}/scenes", method: "post", url: `/api/projects/${s}/scenes`, body: { name: "from-the-cli", from: "models/robot-arm.glb" } },
      { path: "/api/projects/{slug}/scenes", method: "post", url: `/api/projects/${s}/scenes`, body: { name: "from-the-cli" }, status: 422 },
      { path: "/api/projects/{slug}/render", method: "post", url: `/api/projects/${s}/render`, body: { target: "../outside.glb", options: {} }, status: 422 },
    ];
    const checked = await check(agent, list, { skipSpecOnly: false });
    problems.push(...checked.problems);

    // the change log is signed with the agent's name
    const changes = (await (await agent(`/api/projects/${s}/scenes/${params.scene}/changes`)).json()) as { changes: { who: string }[] };
    expect(changes.changes.at(-1)!.who).toBe("agent:contract");
    // a scene file, as text; an upload, as bytes
    const file = await agent(`/api/projects/${s}/scenes/from-the-cli/file`);
    expect(file.status).toBe(200);
    // a new scene is USD: its file is the scene's own layer, its values come with the scene
    expect(await file.text()).toMatch(/^#usda 1\.0/);
    const made = (await (await agent(`/api/projects/${s}/scenes/from-the-cli`)).json()) as { file: string; raw: { objects: Record<string, { source?: string }> } };
    expect(made.file).toBe("scenes/from-the-cli.scene.usda");
    expect(Object.values(made.raw.objects).map((o) => o.source)).toEqual(["models/robot-arm.glb"]);
    const up = await agent(`/api/projects/${s}/upload?path=models/from-the-cli.glb&note=contract`, {
      method: "POST",
      headers: { "content-type": "application/octet-stream" },
      body: readFileSync(path.join(params.root, "models", "robot-arm.glb")),
    });
    problems.push(...validate(await up.json(), ref("AddResult"), SPEC, OPTIONS));
    expect(up.status).toBe(200);

    // a page never reaches them: another site, or the app's own
    const refused = async (url: string, init: RequestInit, status: number) => {
      const r = await fetch(new URL(url, base), init);
      const label = `${init.method ?? "GET"} ${url} → ${r.status}`;
      if (r.status !== status) problems.push(`${label}: expected ${status}`);
      problems.push(...validate(await r.json(), ref("Error"), SPEC, OPTIONS).map((e) => `${label}: ${e}`));
    };
    await refused("/api/hello", { headers: { origin: "http://evil.example", "sec-fetch-site": "cross-site" } }, 404);
    await refused("/api/hello", { headers: { "sec-fetch-site": "same-origin" } }, 404);
    await refused(`/api/projects/${s}/upload?path=models/from-a-page.glb`, { method: "POST", headers: { origin: new URL(base).origin, "content-type": "application/octet-stream" }, body: "glTF" }, 404);
    expect(problems).toEqual([]);
  }, 30_000);
});
