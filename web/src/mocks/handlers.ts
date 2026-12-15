// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Mycelium Contributors
//
// From mycelium-frontend/src/mocks/handlers.ts. Changed for geumul: the
// routes are geumul's server's (geumul-cli's server/app.py, server/assets.py)
// and the Mycelium routes it will gain (rooms, threads, post); the state is the store's (store.ts).

/**
 * The mock request router: maps an incoming `/api/*` request to a fixture-backed
 * response, mirroring the real server's routes.
 *
 * Returns `null` when nothing matches, so the caller (the Vite plugin's
 * middleware) falls through to the real server: a route we haven't mocked
 * goes to `geumul app`, or fails as it would there, rather than hanging.
 * The live socket is handled in `socket.ts`.
 *
 * Bytes (a version's GLB, a thumbnail, a strip, a scene's files) are answered
 * with a redirect to the sample file in `web/public/mock/` (samples.ts).
 */

import { parseRef } from "../lib/context-line.ts";
import type { LogEntry, Who } from "../scene/changes.ts";
import { diffScenes } from "../scene/changes.ts";
import { applySceneEdits, type Edit } from "../scene/edit.ts";
import { getAt, parsePath } from "../scene/paths.ts";
import type { ScenePush } from "../scene/live.ts";
import { readScene } from "../scene/validate.ts";
import { numbered, saves, sceneVersions } from "../scene/versions.ts";
import { restoreEdits, textAt } from "./scene-versions.ts";
import type { NewTaskBody, PostBody } from "@/lib/mycelium";
import { PROJECT as DIRECTED, cue } from "./director.ts";
import { EXAMPLE, IN_PROGRESS, exampleFolder, makeWorld, pickedFolder, addFolder, listed, projectList, type MockWorld } from "./fixtures.ts";
import { channel, publish } from "./live.ts";
import { makeMycelium, newTask, post, roomThreads, rooms, threadMessages, threads, workedOn, type MyceliumState } from "./mycelium.ts";
import { SAMPLES } from "./samples.ts";
import { MockError, fold, lightingPrint, list, logBytes, mockFolders, perform, resolve, sampleOf, sceneEdited, versions, type MockProject, type MockScene } from "./store.ts";

/** Set on every response the mock answered, so it can be told from a real one (shotkit's probe reads it). */
export const MOCK_HEADER = "x-geumul-mock";
/** What the mock says its version is. */
export const MOCK_VERSION = "0.0.0-mock";
/** Who the app's own writes are by, as the server takes them from the page: the person, by their user.name. */
const PERSON = "julia";

interface State {
  world: MockWorld;
  mycelium: MyceliumState;
  /** A folder picker is open (POST /api/projects/pick). */
  picking?: boolean;
}

const g = globalThis as typeof globalThis & { __geumulMock?: State };

/** The mock's state, made on first use and kept for the dev server's life. */
export function mockState(): State {
  if (!g.__geumulMock) {
    // GEUMUL_UI_MOCK_WORLD=fresh: a first launch, no project yet, and nothing said about one in Mycelium
    const fresh = process.env.GEUMUL_UI_MOCK_WORLD === "fresh";
    const world = makeWorld(fresh ? "fresh" : "stories");
    g.__geumulMock = { world, mycelium: fresh ? { rooms: new Map(), places: new Map(), messages: [], next: 1, madeIn: new Map() } : makeMycelium() };
  }
  return g.__geumulMock;
}

/** Starts the mock over, as a restart would: for tests. */
export function resetMock(): void {
  g.__geumulMock = undefined;
}

// ---------- responses ----------

const headers = (extra: Record<string, string> = {}) => ({ [MOCK_HEADER]: "1", ...extra });
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: headers({ "content-type": "application/json; charset=utf-8" }) });
const empty = (status: number) => new Response(null, { status, headers: headers() });
const redirect = (to: string) => new Response(null, { status: 302, headers: headers({ location: to, "cache-control": "no-store" }) });
const notFound = (error: string) => json({ error }, 404);

async function body(req: Request): Promise<Record<string, unknown> | Response> {
  if (!/^application\/json\b/i.test(req.headers.get("content-type") ?? "")) return json({ error: "send JSON" }, 415);
  try {
    const b = (await req.json()) as unknown;
    if (!b || typeof b !== "object" || Array.isArray(b)) return json({ error: "send a JSON object" }, 400);
    return b as Record<string, unknown>;
  } catch {
    return json({ error: "the body isn't JSON" }, 400);
  }
}

// ---------- scenes ----------

/** The files a scene names, as written (scene/files.py scene_files in geumul-cli). */
function sceneFiles(raw: unknown): string[] {
  const out = new Set<string>();
  const obj = (v: unknown) => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
  const r = obj(raw);
  for (const o of Object.values(obj(r.objects))) if (typeof obj(o).source === "string") out.add(obj(o).source as string);
  for (const m of Object.values(obj(r.materials))) if (typeof obj(m).baseColorTexture === "string") out.add(obj(m).baseColorTexture as string);
  const hdri = obj(r.environment).hdri;
  if (typeof hdri === "string" && hdri !== "studio" && hdri !== "none") out.add(hdri);
  return [...out];
}

/** The sample a project file stands for: the asset at that path, at its head. */
function fileSample(p: MockProject, rel: string) {
  const a = [...fold(p).values()].find((f) => f.asset.path === rel && !f.asset.removed);
  return a ? sampleOf(p, a.asset.head.hash) : undefined;
}

const MTIME = Date.parse("2026-12-01T00:00:00Z");

/** The scene as the hub pushes it (geumul-cli's server/hub.py _reload). */
export function scenePush(p: MockProject, s: MockScene, changed: string[] = []): ScenePush {
  const slug = p.project.slug;
  const read = readScene(s.text, { exists: (f) => !!fileSample(p, f.replace(/^\.\//, "")) });
  const errors = read.problems.filter((x) => x.level === "error").map((x) => `${s.file} ${x.path}: ${x.message}`);
  return {
    type: "scene",
    project: slug,
    scene: s.name,
    file: s.file,
    version: ++s.version,
    data: read.scene,
    raw: read.raw,
    warnings: read.problems.filter((x) => x.level === "warn"),
    errors,
    files: Object.fromEntries(
      sceneFiles(read.raw).map((ref) => [ref, { url: `/api/projects/${encodeURIComponent(slug)}/files/${ref.replace(/^\.\//, "")}`, mtime: MTIME }]),
    ),
    changed,
    log: s.log.slice(-50),
  };
}

/** A new scene: geumul-cli's create_scene, over the mock's project (a model as its one object, or a cube).
 * It's .scene.usda, as a new scene is; the mock holds its values as JSON text all the same. */
function newScene(p: MockProject, b: Record<string, unknown>): { path: string; name: string } {
  const name = b.name;
  if (typeof name !== "string" || (b.from !== undefined && typeof b.from !== "string")) throw new MockError(400, "send { name, from? }");
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(name)) throw new MockError(422, `"${name}" isn't a scene name; use letters, digits, - and _`);
  const file = `scenes/${name}.scene.usda`;
  if (p.scenes.has(name)) throw new MockError(422, `${file} already exists`);
  const from = b.from as string | undefined;
  if (from !== undefined && !/\.(glb|gltf)$/i.test(from)) throw new MockError(422, "--from takes a .glb or .gltf file");
  if (from !== undefined && !fileSample(p, from)) throw new MockError(422, `no such file ${from}`);
  const obj = from ? from.split("/").pop()!.replace(/\.(glb|gltf)$/i, "").replace(/[^\w-]/g, "_") || "model" : "cube";
  const object = from ? `{ "source": "${from}" }` : `{ "build": { "primitive": "box", "size": "20cm" }, "at": [0, "10cm", 0], "material": "clay" }`;
  const text = `// ${name}: a geumul scene. Bare lengths are in "units"; others say theirs ("44cm").
// Edit it by hand, with \`geumul set\`, or in the studio (\`geumul app\`).
{
  "geumul": 1,
  "units": "m",
  "up": "+y",
  "objects": {
    "${obj}": ${object}
  },
  "materials": {
    "clay": { "baseColor": "#d9d9d9", "roughness": 0.6 }
  },
  "lights": {
    "key": { "type": "directional", "intensity": 3, "direction": [-0.4, -1, -0.3], "shadow": true }
  },
  "environment": { "hdri": "studio", "intensity": 1 },
  "look": { "toneMapping": "pbr-neutral", "exposure": 0 },
  "camera": { "view": "iso", "fit": 0.8, "fov": 35 }
}
`;
  p.scenes.set(name, { name, file, text, log: [], version: 0, fileAt: new Date().toISOString() });
  p.project = { ...p.project, scenes: [...p.project.scenes, name].sort() };
  return { path: file, name };
}

/** Writes edits into a scene and pushes it, as the hub's write does. `who` is the writer, as the log records it. */
type Line = LogEntry & { path?: string; from?: unknown; to?: unknown };

/** Two log paths that name the same value, or one inside the other (camera, camera.fov). */
const overlap = (a: string | undefined, b: string) => !!a && (a === b || a.startsWith(`${b}.`) || a.startsWith(`${b}[`) || b.startsWith(`${a}.`) || b.startsWith(`${a}[`));

/** Activity's Undo of a scene's version, as geumul-cli's scene/versions.undo_edits: its own
 * changes taken back, each value as it was before; refused (409) when one changed since. */
export function sceneUndoEdits(s: MockScene, v: number): Edit[] {
  const rows = sceneVersions(s.log);
  const at = rows.findIndex((r) => r.v === v);
  const have = rows.length ? rows[rows.length - 1].v : 0;
  if (at < 0) throw new MockError(404, `there's no v${v}; it has ${have} ${have === 1 ? "version" : "versions"}`);
  if (rows[at].original || rows[at].made) throw new MockError(409, `v${v} is the scene's start; there's nothing before it to go back to`);
  const all = saves(s.log);
  const shift = rows.length - all.length;
  const before = new Map<string, { was: unknown; gone: boolean }>();
  const after = new Map<string, { to: unknown; gone: boolean }>();
  for (const line of all[at - shift] as Line[]) {
    if (line.path === undefined) continue;
    if (!before.has(line.path)) before.set(line.path, { was: line.from, gone: !("from" in line) });
    after.set(line.path, { to: line.to, gone: !("to" in line) });
  }
  if (!after.size) throw new MockError(409, `v${v} changed no values, so there's nothing to undo`);
  const raw = readScene(s.text).raw;
  for (const [path, left] of after) {
    const now = getAt(raw, parsePath(path));
    const same = left.gone ? now === undefined : JSON.stringify(now) === JSON.stringify(left.to);
    if (same) continue;
    let later: number | null = null;
    for (let j = at + 1; j < rows.length && later === null; j++) if (all[j - shift].some((l) => overlap((l as Line).path, path))) later = rows[j].v;
    throw new MockError(409, `${path} changed since, ${later === null ? "outside Geumul" : `in v${later}`}. Undoing v${v} would lose that, so nothing was undone.`);
  }
  return [...before].map(([path, b]) => (b.gone ? { path: parsePath(path), value: undefined, remove: true } : { path: parsePath(path), value: b.was }));
}

export function writeScene(p: MockProject, s: MockScene, edits: Edit[], who: Who, at = new Date().toISOString(), said: Pick<LogEntry, "note" | "restored" | "undoes"> = {}) {
  const text = applySceneEdits(s.text, edits);
  const after = readScene(text, { exists: (f) => !!fileSample(p, f.replace(/^\.\//, "")) });
  const errors = after.problems.filter((x) => x.level === "error");
  if (errors.length) throw new MockError(422, errors.map((x) => `${s.file} ${x.path}: ${x.message}`).join("\n"));
  const changes = diffScenes(readScene(s.text).raw, after.raw);
  s.text = text;
  // a JSON scene's first change makes it USD, as the hub's write does (0.1.4): said once
  let note: string | undefined;
  if (changes.length && s.file.endsWith(".scene.json")) {
    s.file = s.file.replace(/\.scene\.json$/, ".scene.usda");
    note = `${s.name} is now ${s.file}; its JSON moved to .geumul/studio/${s.name}.scene.json`;
  }
  // one save is one version: its lines carry its number, and what it says
  const v = (sceneVersions(s.log).at(-1)?.v ?? 0) + 1;
  const entries: LogEntry[] = changes.map((c) => ({ ...c, who, at, v, ...said }));
  s.log.push(...entries);
  publish(channel.scene(p.project.slug, s.name), scenePush(p, s, changes.map((c) => c.path)) as unknown as { type: string });
  if (entries.length) publish(channel.scene(p.project.slug, s.name), { type: "log", project: p.project.slug, scene: s.name, entries });
  return { text, raw: after.raw, changes, warnings: [] as string[], ...(note ? { note } : {}) };
}

function parseEdits(raw: unknown): Edit[] | string {
  if (!Array.isArray(raw) || !raw.length) return "send { edits: [{ path, value }] }";
  const out: Edit[] = [];
  for (const e of raw as { path?: unknown; value?: unknown; remove?: unknown }[]) {
    if (typeof e?.path === "string") {
      try {
        out.push({ path: parsePath(e.path), value: e.value, ...(e.remove === true ? { remove: true } : {}) });
      } catch (err) {
        return (err as Error).message;
      }
    } else if (Array.isArray(e?.path) && e.path.every((x) => typeof x === "string" || typeof x === "number")) out.push({ path: e.path, value: e.value, ...(e.remove === true ? { remove: true } : {}) });
    else return "each edit needs a path";
  }
  return out;
}

// ---------- activity ----------

/**
 * GET /api/projects/:p/activity: the asset log and the scene logs, one event
 * each, newest first, a page at a time. `before` is the cursor: the oldest
 * time on the page, with every event at that time on the same page.
 */
export function activity(p: MockProject, q: URLSearchParams) {
  const slug = p.project.slug;
  const base = `/api/projects/${encodeURIComponent(slug)}`;
  const kinds = new Set((q.get("kinds") ?? "asset,scene").split(",").filter(Boolean));
  const who = q.get("who")?.replace(/^@/, "");
  const before = q.get("before");
  const limit = Math.min(Math.max(Number(q.get("limit")) || 50, 1), 200);
  const folded = fold(p);
  type Event = Record<string, unknown> & { at: string };
  const all: Event[] = [];
  const moves = new Map<string, Event>();
  if (kinds.has("asset")) {
    for (const m of p.moves ?? []) {
      if (who && m.by !== who && m.by !== `agent:${who}`) continue;
      moves.set(m.id, { kind: "move", id: m.id, at: m.at, by: m.by, moved: m.moved, files: m.files, ...(m.undoes ? { undoes: m.undoes } : {}) });
    }
    for (const line of p.events) {
      // metadata changes aren't in the feed, as on the server
      if (line.op === "meta") continue;
      if (line.move) {
        // its move's event says it, where its first line is: a tie in time keeps the log's order
        const m = moves.get(line.move);
        if (m) all.push(m);
        moves.delete(line.move);
        continue;
      }
      if (who && line.by !== who && line.by !== `agent:${who}`) continue;
      const f = folded.get(line.id);
      if (!f) continue;
      const hash = line.op === "add" || line.op === "version" ? line.hash : undefined;
      // a version's label, by time (the line's own number, if it has one, isn't read)
      const e = hash ? { ...line, v: f.versions.find((x) => x.at === line.at && x.hash === hash)?.v } : line;
      const present = !!hash && p.samples.has(hash) && !p.absent.has(hash);
      const path = f.asset.path;
      const thumb = !present
        ? null
        : /\.(glb|gltf)$/i.test(path)
          ? `${base}/thumbs/${hash}${p.lighting?.get(e.id) ? `.l${lightingPrint(p.lighting.get(e.id)!)}` : ""}.webp?r=4`
          : /\.(png|jpe?g|webp|gif|avif)$/i.test(path)
            ? `${base}/assets/${e.id}/v/${e.v}`
            : null;
      all.push({ kind: "asset", ...e, path, thumb });
    }
  }
  // a move with no asset lines (only folders, or scenes) is after them
  all.push(...moves.values());
  if (kinds.has("scene")) {
    for (const s of p.scenes.values()) {
      const nums = numbered(s.log);
      s.log.forEach((l, i) => {
        if ((l as Line).path === undefined || (who && l.who !== who)) return;
        all.push({ kind: "scene", scene: s.name, file: s.file, at: l.at, who: l.who, path: l.path, from: l.from, to: l.to, v: nums[i], ...(l.via ? { via: l.via } : {}) });
      });
      // made, or changed on disk: nobody's recorded, so a `who` leaves it out
      const e = sceneEdited(s, p.project.addedAt);
      if (!who && e.onDisk) all.push({ kind: "scene-file", scene: s.name, file: s.file, at: e.at, made: e.made });
    }
  }
  // newest first; lines written at the same moment, the last written first
  const sorted = all.filter((e) => !before || e.at < before).reverse().sort((a, b) => b.at.localeCompare(a.at));
  let end = Math.min(limit, sorted.length);
  while (end < sorted.length && sorted[end].at === sorted[end - 1].at) end++;
  const page = sorted.slice(0, end);
  return { events: page, before: end < sorted.length ? page[page.length - 1].at : null };
}

// ---------- the router ----------

export async function handleMock(req: Request): Promise<Response | null> {
  const url = new URL(req.url);
  const method = req.method.toUpperCase();
  const get = method === "GET" || method === "HEAD";
  let segs: string[];
  try {
    segs = url.pathname.replace(/\/+$/, "").split("/").filter(Boolean).map(decodeURIComponent);
  } catch {
    return empty(400);
  }
  if (segs[0] !== "api") return null;
  const rest = segs.slice(1);
  const { world, mycelium } = mockState();

  // ── the server ──────────────────────────────────────────────────────────────
  if (rest.join("/") === "health" && get) return json({ ok: true, name: "geumul", version: MOCK_VERSION, stamp: "mock", background: false, home: "6d6f636b6d6f636b6d6f636b6d6f636b" });
  if (rest.join("/") === "stop" && method === "POST") return json({ error: "only a background server stops on request" }, 403);
  if (rest.join("/") === "theme" && get) return empty(204);
  if (rest.join("/") === "projects" && get) return json({ projects: projectList(world) });
  if (rest[0] === "projects" && rest.length === 2 && method === "POST" && ["pick", "example"].includes(rest[1])) {
    const state = mockState();
    if (rest[1] === "example") return json(listed(exampleFolder(world)));
    // GEUMUL_UI_MOCK_PICKER=off: a machine with no folder picker; =cancel: the person cancels it
    const picker = process.env.GEUMUL_UI_MOCK_PICKER;
    if (picker === "off") return json({ error: "This computer can't show a folder picker." }, 501);
    if (state.picking) return json({ error: "A folder picker is already open." }, 409);
    state.picking = true;
    // the person takes a moment to choose
    await new Promise((r) => setTimeout(r, Number(process.env.GEUMUL_UI_MOCK_PICK_MS ?? 1200)));
    state.picking = false;
    return json({ project: picker === "cancel" ? null : listed(pickedFolder(world)) });
  }
  if (rest.join("/") === "projects" && method === "POST") {
    const b = await body(req);
    if (b instanceof Response) return b;
    const path = typeof b.path === "string" ? b.path.replace(/\/+$/, "") : "";
    if (!path.startsWith("/")) return json({ error: "Give the folder's full path." }, 400);
    if (path === "" || path === "/home/julia") return json({ error: "That's your whole home folder; choose a folder inside it." }, 400);
    if (path.endsWith(".glb") || path.endsWith(".json")) return json({ error: "That's a file; choose the folder it's in." }, 400);
    if (path === EXAMPLE) return json(listed(exampleFolder(world)));
    return json(listed(addFolder(world, path)));
  }

  // showing a file in the file manager: nothing to show here
  if (rest[0] === "reveal" && rest.length === 1 && method === "POST") return json({ ok: true });

  // ── Mycelium ────────────────────────────────────────────────────────────────
  if (rest[0] === "mycelium") return myceliumRoute(req, method, rest.slice(1), url.searchParams, mycelium);

  // ── a project ───────────────────────────────────────────────────────────────
  if (rest[0] !== "projects" || rest.length < 3) return null;
  const slug = rest[1];
  const p = world.projects.get(slug);
  const what = rest[2];
  const tail = rest.slice(3);

  // the repository's other checkouts, off the list (#163): an agent's worktree of furniture-studio
  if (what === "checkouts" && tail.length === 0 && method === "GET") {
    if (!p) return notFound(`no project "${slug}"`);
    const agent = `${p.project.path}-design`;
    const listed = [...world.projects.values()].some((x) => x.project.path === agent);
    return json({ checkouts: slug === "furniture-studio" && !listed ? [{ path: agent, scenes: ["scenes/showroom-night.scene.json", "scenes/kitchen.scene.json"] }] : [] });
  }
  if (what === "forget" && tail.length === 0 && method === "POST") {
    if (!p) return notFound("no such project");
    world.projects.delete(slug);
    return json({ ok: true });
  }
  // the project's Mycelium room, as the thread panel's "which room?" saves it
  if (what === "room" && tail.length === 0 && method === "POST") {
    const b = await body(req);
    if (b instanceof Response) return b;
    if (!("room" in b) || (b.room !== null && (typeof b.room !== "string" || !b.room.trim()))) return json({ error: "send { room }: a room's name, or null for none" }, 400);
    if (!p || p.project.missing) return notFound("no such project");
    p.project = { ...p.project, room: b.room === null ? null : (b.room as string).trim() };
    return json(listed(p));
  }
  if (!["scenes", "files", "assets", "objects", "thumbs", "activity", "render", "undo"].includes(what)) return null;
  if (!p || p.project.missing) return notFound(`no project "${slug}"`);
  try {
    // a new scene, from a model (the model page's Make a scene from it; `geumul new --from`)
    if (what === "scenes" && tail.length === 0 && method === "POST") {
      const b = await body(req);
      if (b instanceof Response) return b;
      return json(newScene(p, b));
    }
    // a render: the mock has no renderer, so a sheet is the chair's render (…/files serves it)
    if (what === "render" && tail.length === 0 && method === "POST") {
      const b = await body(req);
      if (b instanceof Response) return b;
      if (typeof b.target !== "string" || !b.options || typeof b.options !== "object") return json({ error: "send { target, options }" }, 400);
      const target = b.target;
      const name = target.split("/").pop()!.replace(/\.(glb|gltf)$/i, "").replace(/\.scene\.json$/, "");
      if (/\.(glb|gltf)$/i.test(target) ? !fileSample(p, target) : !p.scenes.has(target)) return json({ error: /\.(glb|gltf)$/i.test(target) ? `no such file ${target}` : `no scene "${target}" in ${slug}` }, 422);
      const sheet = (b.options as Record<string, unknown>).sheet;
      const paths = [`.geumul/renders/${name}.${sheet ? "sheet" : "iso"}.png`];
      return json({ paths, size: sheet ? [2400, 1200] : [1600, 1200], what: sheet ? `sheet ${(sheet as string[]).join("+")}` : "iso", cold: false, startMs: 0, warnings: [], ms: 900, browser: "mock" });
    }
    // scenes: GET …/scenes/:name, …/thumb, …/versions, POST …/scenes/:name/set
    if (what === "scenes" && tail.length >= 1 && tail.length <= 2) {
      const s = p.scenes.get(tail[0]);
      if (!s) return notFound(`no scene "${tail[0]}" in ${slug}`);
      if (tail.length === 1 && get) {
        // ?v=6: the scene as it was after its sixth version
        const v = url.searchParams.get("v");
        return json(v === null ? scenePush(p, s) : scenePush(p, { ...s, text: textAt(s, Number(v.replace(/^v/, ""))) }));
      }
      // The mock has no renderer: the page draws scene pictures itself, as with a server without a browser.
      if (tail[1] === "thumb" && get) return json({ error: "the mock draws no pictures: the page draws them" }, 503);
      // no scene change records its thread yet (build (a))
      if (tail[1] === "worked-on" && get) return json([]);
      if (tail[1] === "versions" && get) return json({ path: s.file, versions: sceneVersions(s.log) });
      if (tail[1] === "set" && method === "POST") {
        const b = await body(req);
        if (b instanceof Response) return b;
        // as parse_edits in geumul-cli's server/app.py: a path as text ("lights.key.intensity") or as a list
        const edits = parseEdits(b.edits);
        if (typeof edits === "string") return json({ error: edits }, 400);
        try {
          return json(writeScene(p, s, edits, PERSON));
        } catch (e) {
          if (e instanceof MockError) return json({ errors: e.message.split("\n") }, 422);
          return json({ errors: [(e as Error).message] }, 422);
        }
      }
      return json({ error: `no route ${method} ${url.pathname}` }, 404);
    }

    // a project file, as a scene names it: the sample its asset stands for
    if (what === "files" && tail.length && get) {
      const rel = tail.join("/");
      if (rel.startsWith(".geumul/renders/")) return redirect(SAMPLES["lounge-chair-render"].file);
      const sample = fileSample(p, rel);
      return sample ? redirect(sample.file) : notFound(`no file ${rel} in ${slug}`);
    }

    // the in-progress story plays once someone looks at it (director.ts)
    if (slug === DIRECTED && (what === "activity" || (what === "assets" && tail[1] === "versions"))) cue();

    if (what === "activity" && tail.length === 0 && get) return json(activity(p, url.searchParams));

    // Activity's Undo, as geumul-cli's server/app.py undo_route: a row taken back by a new entry, or refused (409) saying what changed since
    if (what === "undo" && tail.length === 0 && method === "POST") {
      const b = await body(req);
      if (b instanceof Response) return b;
      if (b.kind === "move") {
        if (typeof b.id !== "string" || !/^m_[0-9a-f]{10}$/.test(b.id)) return json({ error: 'send { kind: "move", id }, the move\'s id (m_…)' }, 400);
        try {
          const { result, ids } = perform(p, "mv", { undo: b.id }, PERSON);
          publish(channel.assets(slug), { type: "assets", project: slug, ids });
          return json({ ...(result as Record<string, unknown>), undid: b.id });
        } catch (e) {
          // as server/app.py's undo_move: no such move 404, anything else changed since 409
          if (e instanceof MockError) return json({ error: e.message }, e.message.startsWith("no move") ? 404 : 409);
          throw e;
        }
      }
      const v = typeof b.v === "number" ? b.v : typeof b.v === "string" && /^v[1-9]\d*$/.test(b.v) ? Number(b.v.slice(1)) : NaN;
      if (!Number.isInteger(v) || v < 1) return json({ error: 'send v, the version to undo: 3 or "v3"' }, 400);
      if (b.kind === "scene" && typeof b.scene === "string") {
        const s = p.scenes.get(b.scene);
        if (!s) return notFound(`no scene "${b.scene}" in ${slug}`);
        const written = writeScene(p, s, sceneUndoEdits(s, v), PERSON, undefined, { undoes: `v${v}` });
        return json({ scene: s.name, ...written, file: s.file, undid: `v${v}` });
      }
      if (b.kind === "asset" && typeof b.id === "string") {
        const f = resolve(p, b.id);
        const rows = [...f.versions].sort((x, y) => x.v - y.v);
        const at = rows.findIndex((r) => r.v === v);
        if (at < 0) throw new MockError(404, `${f.asset.path} has no v${v}; it has ${rows.length} ${rows.length === 1 ? "version" : "versions"}`);
        if (at === 0) throw new MockError(409, `v${v} is when ${f.asset.path} was added; there's nothing before it to go back to`);
        if (at !== rows.length - 1) throw new MockError(409, `${f.asset.path} changed since, in v${rows[at + 1].v}. Undoing v${v} would lose that, so nothing was undone.`);
        const { result, ids } = perform(p, "restore", { asset: f.asset.id, v: `v${rows[at - 1].v}` }, PERSON);
        publish(channel.assets(slug), { type: "assets", project: slug, ids });
        return json({ ...(result as Record<string, unknown>), undid: `v${v}` });
      }
      return json({ error: 'send { kind: "scene", scene, v }, { kind: "asset", id, v } or { kind: "move", id }' }, 400);
    }

    if (what === "assets" && method === "POST" && tail.length === 1 && /^[a-z]+$/.test(tail[0])) {
      const b = await body(req);
      if (b instanceof Response) return b;
      // a scene's version, put back as its newest (the scene's name as the asset)
      const scene = tail[0] === "restore" && typeof b.scene === "string" ? p.scenes.get(b.scene) : undefined;
      if (tail[0] === "restore" && typeof b.scene === "string" && !scene) return notFound(`no scene "${b.scene}" in ${slug}`);
      if (scene) {
        const v = Number(String(b.v ?? "").replace(/^v/, ""));
        const written = writeScene(p, scene, restoreEdits(scene, v), PERSON, undefined, { restored: `v${v}`, ...(typeof b.note === "string" ? { note: b.note } : {}) });
        return json({ ...written, file: scene.file });
      }
      const by = typeof b.by === "string" && /^(julia|agent:[\w-]+|[a-z][\w-]*)$/.test(b.by) ? b.by : PERSON;
      const { result, ids } = perform(p, tail[0], b, by);
      if (ids.length) publish(channel.assets(slug), { type: "assets", project: slug, ids });
      return json(result);
    }
    if (!get) return json({ error: `${method} isn't allowed here` }, 405);

    if (what === "assets" && tail.length === 0) {
      const anim = url.searchParams.get("animated");
      if (anim !== null && !["1", "0", "true", "false"].includes(anim)) return json({ error: "animated is 1 or 0" }, 400);
      const assets = list(p, {
        query: url.searchParams.get("q") ?? undefined,
        tags: url.searchParams.getAll("tag"),
        format: url.searchParams.get("format") ?? undefined,
        animated: anim === null ? undefined : anim === "1" || anim === "true",
      });
      return json({ assets, offset: logBytes(p) });
    }
    if (what === "assets" && tail.length === 1 && tail[0] === "folders") return json({ folders: mockFolders(p) });
    if (what === "assets" && tail.length === 2 && tail[1] === "versions") return json(versions(p, tail[0]));
    if (what === "assets" && tail.length === 2 && tail[1] === "worked-on") {
      const f = versions(p, tail[0]);
      return json(workedOn(mockState().mycelium, f.asset.id, f.versions));
    }
    if (what === "assets" && tail.length === 3 && tail[1] === "v") {
      const f = resolve(p, tail[0], true);
      const v = f.versions.find((x) => x.v === Number(tail[2]));
      if (!v) return notFound(`${f.asset.path} has no v${tail[2]}`);
      const sample = sampleOf(p, v.hash);
      if (!sample || p.absent.has(v.hash)) return notFound(`${f.asset.path} v${v.v}: bytes not on this machine`);
      return redirect(sample.file);
    }
    if (what === "objects" && tail.length === 1 && /^[0-9a-f]{64}$/.test(tail[0])) {
      const sample = sampleOf(p, tail[0]);
      return sample ? redirect(sample.file) : notFound("no version names that object");
    }
    const strip = what === "thumbs" && tail.length === 1 ? tail[0].match(/^([0-9a-f]{64})(?:\.l[0-9a-f]{12})?\.strip\.webp$/) : null;
    if (strip) {
      const sample = sampleOf(p, strip[1]);
      return sample?.strip ? redirect(sample.strip) : notFound("no model version with that hash here");
    }
    const thumb = what === "thumbs" && tail.length === 1 ? tail[0].match(/^([0-9a-f]{64})(?:\.l[0-9a-f]{12})?\.webp$/) : null;
    if (thumb) {
      const sample = sampleOf(p, thumb[1]);
      return sample && sample.stats ? redirect(sample.still) : notFound("no version with that hash here");
    }
    return json({ error: `no route ${method} ${url.pathname}` }, 404);
  } catch (e) {
    if (e instanceof MockError) return json({ error: e.message }, e.status);
    throw e;
  }
}

async function myceliumRoute(req: Request, method: string, rest: string[], q: URLSearchParams, state: MyceliumState): Promise<Response> {
  if (rest.join("/") === "rooms" && method === "GET") return json(rooms(state));
  if (rest.join("/") === "me" && method === "GET") return json({ handle: PERSON });
  // a room's threads, and one thread a page at a time
  if (rest[0] === "rooms" && rest[2] === "threads" && method === "GET" && (rest.length === 3 || (rest.length === 5 && rest[4] === "messages"))) {
    const room = decodeURIComponent(rest[1]);
    // GEUMUL_UI_MOCK_THREAD_MS: a slow Mycelium, each thread's messages that long in coming (switching threads mid-read)
    const slow = rest.length === 5 ? Number(process.env.GEUMUL_UI_MOCK_THREAD_MS ?? 0) : 0;
    if (slow > 0) await new Promise((r) => setTimeout(r, slow));
    const got = rest.length === 3 ? roomThreads(state, room, q) : threadMessages(state, room, decodeURIComponent(rest[3]), q);
    return "error" in got ? json({ error: got.error }, got.status) : json(got);
  }
  // one room's members, for the "is working" line to poll
  if (rest[0] === "rooms" && rest[2] === "members" && rest.length === 3 && method === "GET") {
    const room = state.rooms.get(decodeURIComponent(rest[1]));
    return room ? json(room.members) : notFound(`no room "${decodeURIComponent(rest[1])}"`);
  }
  if (rest.join("/") === "interrupt" && method === "POST") {
    const b = await body(req);
    if (b instanceof Response) return b;
    const handle = typeof b.handle === "string" ? /^@?([A-Za-z0-9][A-Za-z0-9_.-]{0,63})$/.exec(b.handle)?.[1] : undefined;
    if (typeof b.room !== "string" || typeof b.message_id !== "string" || !b.message_id || !handle) return json({ error: "send { room, message_id, handle }" }, 400);
    if (!state.rooms.has(b.room)) return notFound(`no room "${b.room}"`);
    return json({ room: b.room, message_id: b.message_id, handle });
  }
  if (rest.join("/") === "tasks" && method === "POST") {
    const b = await body(req);
    if (b instanceof Response) return b;
    const ctx = b.context as { token?: unknown } | undefined;
    // context is what was on screen; with nothing open there's none
    if (typeof b.room !== "string" || typeof b.title !== "string" || !b.title.trim() || typeof b.text !== "string" || (ctx !== undefined && typeof ctx?.token !== "string")) return json({ error: "send { room, title, text }, and context: { token } when something is open" }, 400);
    if (b.for !== undefined && (typeof b.for !== "string" || !/^@?[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/.test(b.for))) return json({ error: "for is a handle, such as @design" }, 400);
    if (!state.rooms.has(b.room)) return notFound(`no room "${b.room}"`);
    return json(newTask(state, b as unknown as NewTaskBody));
  }
  if (rest.join("/") === "threads" && method === "GET") {
    const ref = q.get("ref");
    if (!ref || !parseRef(ref)) return json({ error: "send ?ref=geumul:<project>/<id> or geumul:<project>/scene/<name>" }, 400);
    // the windmill, open: its story plays
    if (IN_PROGRESS.id && parseRef(ref)?.asset === IN_PROGRESS.id) cue();
    return json(threads(state, ref));
  }
  if (rest.join("/") === "post" && method === "POST") {
    const b = await body(req);
    if (b instanceof Response) return b;
    const ctx = b.context as { token?: unknown } | undefined;
    if (typeof b.room !== "string" || typeof b.text !== "string" || !b.text.trim() || (ctx !== undefined && typeof ctx?.token !== "string")) return json({ error: "send { room, text }, and context: { token } when something is open" }, 400);
    if (b.thread !== undefined && typeof b.thread !== "string") return json({ error: "thread is a thread's id" }, 400);
    if (!state.rooms.has(b.room)) return notFound(`no room "${b.room}"`);
    if (b.thread && !state.places.has(`${b.room}|${b.thread}`)) return notFound(`no thread "${b.thread}" in ${b.room}`);
    // the model's file name labels the message's context, as the server's does
    const r = typeof ctx?.token === "string" ? parseRef(ctx.token) : null;
    const p = r?.project ? mockState().world.projects.get(r.project) : undefined;
    const model = r?.asset && p ? fold(p).get(r.asset)?.asset.path.split("/").pop() : undefined;
    return json(post(state, b as unknown as PostBody, PERSON, undefined, model));
  }
  return json({ error: `no route ${method} /api/mycelium/${rest.join("/")}` }, 404);
}
