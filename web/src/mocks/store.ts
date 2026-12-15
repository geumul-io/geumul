// The mock's state: every project's asset log, scenes and scene logs, held in
// memory for the life of the dev server (restart it to start over). The log
// is folded the way geumul-cli's assets/log.py folds `.geumul/assets.jsonl`, and the
// writes make the lines its assets/store.py makes, so a list, a history and
// the activity feed all read from one record, as on the server.

import type { Project } from "@/lib/api";
import type { ApiAsset, ApiThread, ApiVersion, ApiVersionRow } from "@/lib/assets";
import type { LogEntry } from "../scene/changes.ts";
import { SAMPLES, type SampleName } from "./samples.ts";

/** One line of `.geumul/assets.jsonl` (an event in geumul-cli's assets/log.py). */
export interface MockEvent {
  id: string;
  op: "add" | "version" | "meta" | "tag" | "untag" | "rename" | "move" | "remove";
  at: string;
  /** "julia", or "agent:<handle>". */
  by: string;
  path?: string;
  was?: string;
  /** Lines from before a version was its hash say a number; it isn't read. */
  v?: number;
  hash?: string;
  size?: number;
  from?: string;
  note?: string;
  tag?: string;
  /** A version's own metadata changes; null takes a key off. */
  meta?: Record<string, string | null>;
  /** The move (geumul mv) a rename or move line is part of. */
  move?: string;
  /** A "meta" line's changes. */
  set?: Record<string, string | null>;
  thread?: ApiThread;
}

export interface MockScene {
  name: string;
  /** From the project's top: scenes/<name>.scene.usda, or .scene.json for one from before 0.1.4. */
  file: string;
  text: string;
  /** `.geumul/studio/<name>.log.jsonl`, oldest first. */
  log: LogEntry[];
  /** When the file was last written, where that's not its newest change: a scene with no
   * changes (made), or one changed on disk since. */
  fileAt?: string;
  /** Goes up on every push, as the hub's does. */
  version: number;
}

/** A file this much newer than its scene's last change was changed on disk (geumul-cli's DISK_SLACK_MS). */
const DISK_SLACK_MS = 2000;

/**
 * A scene's last edit as geumul-cli's last_edited finds it: its newest change and who made it,
 * or its file's time (no who) when that's newer or it has no changes. `onDisk` is set when the
 * file's time wins, and `made` when there are no changes at all.
 */
export function sceneEdited(s: MockScene, addedAt: string): { at: string; who?: LogEntry["who"]; onDisk: boolean; made: boolean } {
  const last = s.log.at(-1);
  const fileAt = s.fileAt ?? last?.at ?? addedAt;
  if (last && !(Date.parse(fileAt) - Date.parse(last.at) > DISK_SLACK_MS)) return { at: last.at, who: last.who, onDisk: false, made: false };
  return { at: fileAt, onDisk: true, made: !last };
}

export interface MockProject {
  project: Project;
  events: MockEvent[];
  scenes: Map<string, MockScene>;
  /** Which sample file each version's bytes are. */
  samples: Map<string, SampleName>;
  /** The working file against the head, where it isn't "ok". */
  disk: Map<string, "changed" | "missing">;
  /** Versions whose bytes aren't on this machine. */
  absent: Set<string>;
  folded?: Map<string, Folded>;
  /** Models' own lighting, by asset id (geumul-cli's .geumul/lighting/<id>.json). */
  lighting?: Map<string, Record<string, unknown>>;
  /** Folders made in the Library (mkdir), from the top: the others are where assets are. */
  folders?: Set<string>;
  /** Each move, as geumul-cli's .geumul/moves.jsonl keeps it. */
  moves?: MockMove[];
}

export interface MockMove {
  id: string;
  at: string;
  by: string;
  moved: { from: string; path: string }[];
  files: number;
  undoes?: string;
}

interface Folded {
  asset: Omit<ApiAsset, "name" | "format" | "disk" | "stats" | "url" | "thumb" | "strip">;
  tags: Set<string>;
  versions: (ApiVersion & { meta: Record<string, string> })[];
}

/** Thrown for a request the mock can't do as asked: the status the server would answer, and why. */
export class MockError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

const MODEL = /\.(glb|gltf)$/i;
const IMAGE = /\.(png|jpe?g|webp|gif|avif)$/i;
/** geumul-cli's assets/derived.py: bumped when thumbnails are drawn differently. */
const THUMB_REV = 5;

/** A stand-in for the server's lighting fingerprint (assets/lighting.py): 12 hex characters that change with the setup. */
export function lightingPrint(setup: Record<string, unknown>): string {
  let h = 0xcbf29ce484222325n;
  for (const c of new TextEncoder().encode(JSON.stringify(setup))) h = BigInt.asUintN(64, (h ^ BigInt(c)) * 0x100000001b3n);
  return h.toString(16).padStart(16, "0").slice(0, 12);
}
const STRIP_FRAMES = 24;

export const extOf = (p: string) => (p.match(/\.([^./]+)$/)?.[1] ?? "").toLowerCase();
const base = (slug: string) => `/api/projects/${encodeURIComponent(slug)}`;

function versionOf(e: MockEvent): ApiVersion {
  return { v: 0, hash: e.hash!, size: e.size ?? 0, at: e.at, by: e.by, ...(e.note ? { note: e.note } : {}), ...(e.from ? { from: e.from } : {}), ...(e.thread ? { thread: e.thread } : {}) };
}

function applyMeta(meta: Record<string, string>, change: Record<string, string | null> | undefined): Record<string, string> {
  if (!change) return meta;
  const out = { ...meta };
  for (const [k, v] of Object.entries(change)) {
    if (v === null) delete out[k];
    else out[k] = v;
  }
  return Object.fromEntries(Object.entries(out).sort(([x], [y]) => (x < y ? -1 : 1)));
}

/** The log folded, as AssetLog.apply folds it: versions labelled by time, metadata folded in time order; cached until the next write. */
export function fold(p: MockProject): Map<string, Folded> {
  if (p.folded) return p.folded;
  const out = new Map<string, Folded>();
  // each asset's versions and metadata changes, in line order, sorted by time below
  const made = new Map<string, { i: number; e: MockEvent }[]>();
  p.events.forEach((e, i) => {
    const f = out.get(e.id);
    if (e.op === "add" || e.op === "version" || e.op === "meta") {
      if (e.op === "add") {
        if (f) f.asset = { ...f.asset, path: e.path!, removed: false, updatedAt: e.at, updatedBy: e.by };
        else
          out.set(e.id, {
            asset: { id: e.id, path: e.path!, head: versionOf(e), versions: 0, tags: [], removed: false, createdAt: e.at, updatedAt: e.at, updatedBy: e.by, meta: {} },
            tags: new Set(),
            versions: [],
          });
      } else if (f) f.asset = { ...f.asset, updatedAt: e.at, updatedBy: e.by };
      else return;
      made.set(e.id, [...(made.get(e.id) ?? []), { i, e }]);
      return;
    }
    if (!f) return;
    const a = f.asset;
    if (e.op === "tag" || e.op === "untag") {
      if (e.op === "tag") f.tags.add(e.tag!);
      else f.tags.delete(e.tag!);
      f.asset = { ...a, tags: [...f.tags].sort(), updatedAt: e.at, updatedBy: e.by };
    } else if (e.op === "rename" || e.op === "move") {
      f.asset = { ...a, path: e.path!, updatedAt: e.at, updatedBy: e.by };
    } else if (e.op === "remove") {
      f.asset = { ...a, removed: true, updatedAt: e.at, updatedBy: e.by };
    }
  });
  for (const [id, lines] of made) {
    const f = out.get(id)!;
    let meta: Record<string, string> = {};
    for (const { e } of [...lines].sort((x, y) => (x.e.at < y.e.at ? -1 : x.e.at > y.e.at ? 1 : x.i - y.i))) {
      if (e.op !== "meta") {
        const v = { ...versionOf(e), v: f.versions.length + 1, meta };
        // a restore names the hash it came from: shown as that version's label
        const first = e.from && f.versions.find((x) => x.hash === e.from);
        if (first) v.from = `v${first.v}`;
        f.versions.push(v);
      }
      meta = applyMeta(meta, e.op === "meta" ? e.set : e.meta);
      if (f.versions.length) f.versions[f.versions.length - 1].meta = meta;
    }
    const head = f.versions[f.versions.length - 1];
    const { meta: _, ...headVersion } = head;
    f.asset = { ...f.asset, head: headVersion, versions: f.versions.length, meta: head.meta };
  }
  p.folded = out;
  return out;
}

/** Lines as the log writes them: keys sorted, one JSON object per line. */
export function eventLine(e: MockEvent): string {
  const sorted = Object.fromEntries(Object.entries(e).filter(([, v]) => v !== undefined).sort(([a], [b]) => a.localeCompare(b)));
  return JSON.stringify(sorted) + "\n";
}

const encoder = new TextEncoder();
/** The log's length in bytes: the list's `offset`. */
export const logBytes = (p: MockProject) => p.events.reduce((n, e) => n + encoder.encode(eventLine(e)).length, 0);

// ---------- what the routes answer ----------

export function sampleOf(p: MockProject, hash: string) {
  const name = p.samples.get(hash);
  return name ? SAMPLES[name] : undefined;
}

const present = (p: MockProject, hash: string) => p.samples.has(hash) && !p.absent.has(hash);

/** A row of GET …/assets, as geumul-cli's server/assets.py makes it. */
export function row(p: MockProject, f: Folded): ApiAsset {
  const a = f.asset;
  const slug = p.project.slug;
  const sample = sampleOf(p, a.head.hash);
  const here = present(p, a.head.hash);
  const stats = MODEL.test(a.path) && here ? (sample?.stats ?? null) : null;
  const clip = stats?.clips.find((c) => !/^(idle|rest|t-?pose|bind)/i.test(c.name)) ?? stats?.clips[0];
  const own = p.lighting?.get(a.id);
  const lit = own ? `.l${lightingPrint(own)}` : "";
  return {
    ...a,
    name: a.path.split("/").pop()!,
    format: extOf(a.path),
    disk: p.disk.get(a.id) ?? "ok",
    stats,
    url: `${base(slug)}/assets/${a.id}/v/${a.head.v}`,
    ...(own ? { lighting: own } : {}),
    strip: clip && here ? { src: `${base(slug)}/thumbs/${a.head.hash}${lit}.strip.webp?r=${THUMB_REV}`, frames: STRIP_FRAMES, clip: clip.name, duration: clip.duration } : null,
    thumb: !here ? null : MODEL.test(a.path) ? `${base(slug)}/thumbs/${a.head.hash}${lit}.webp?r=${THUMB_REV}` : IMAGE.test(a.path) ? `${base(slug)}/assets/${a.id}/v/${a.head.v}` : null,
  };
}

/** GET …/assets, with the server's filters, sorted by path as the store sorts. */
export function list(p: MockProject, q: { query?: string; tags?: string[]; format?: string; animated?: boolean } = {}): ApiAsset[] {
  const query = q.query?.toLowerCase();
  const fmt = q.format?.toLowerCase().replace(/^\./, "");
  return [...fold(p).values()]
    .filter((f) => !f.asset.removed)
    .map((f) => row(p, f))
    .filter((r) => (q.tags ?? []).every((t) => r.tags.includes(t)) && (!fmt || r.format === fmt))
    .filter((r) => !query || r.path.toLowerCase().includes(query) || !!r.stats?.clips.some((c) => c.name.toLowerCase().includes(query)))
    .filter((r) => q.animated === undefined || (r.stats?.clips.length ?? 0) > 0 === q.animated)
    .sort((x, y) => x.path.localeCompare(y.path));
}

/** GET …/assets/:id/versions. */
export function versions(p: MockProject, ref: string): { asset: Folded["asset"]; versions: (ApiVersionRow & { stats: unknown })[] } {
  const f = resolve(p, ref, true);
  const slug = p.project.slug;
  return {
    asset: f.asset,
    versions: f.versions.map((v) => ({
      ...v,
      present: present(p, v.hash),
      url: present(p, v.hash) ? `${base(slug)}/assets/${f.asset.id}/v/${v.v}` : null,
      stats: present(p, v.hash) && MODEL.test(f.asset.path) ? (sampleOf(p, v.hash)?.stats ?? null) : null,
    })),
  };
}

/** A version by its label (v3, 3) or the start of its hash: the first with those bytes. */
function pick(f: Folded, which: string): Folded["versions"][number] {
  const label = which.match(/^v?(\d{1,7})$/);
  const got = label ? f.versions.find((x) => x.v === Number(label[1])) : f.versions.find((x) => x.hash.startsWith(which));
  if (!got) throw new MockError(422, label ? `${f.asset.path} has no v${label[1]} (it has v1–v${f.asset.versions})` : `${f.asset.path} has no version ${which}`);
  return got;
}

function metaOf(v: unknown): Record<string, string | null> | undefined {
  if (!v || typeof v !== "object" || Array.isArray(v)) return undefined;
  const entries = Object.entries(v as Record<string, unknown>).filter(([, x]) => x === null || typeof x === "string");
  return entries.length ? (Object.fromEntries(entries) as Record<string, string | null>) : undefined;
}

function threadOf(v: unknown): ApiThread | undefined {
  const t = v as { room?: unknown; task?: unknown } | null;
  return t && typeof t.room === "string" && t.room ? { room: t.room, ...(typeof t.task === "string" && t.task ? { task: t.task } : {}) } : undefined;
}

/** An asset by id, link (geumul:[<project>/]<body>[@<hash> or @vN]) or path, as the store resolves a ref. */
export function resolve(p: MockProject, ref: string, removedToo = false): Folded {
  const folded = fold(p);
  const body = ref.match(/^(?:geumul:(?:[a-z0-9-]+\/)?|a_)?([0-9a-hjkmnp-tv-z]{8})(?:@(?:v\d+|[0-9a-f]{8,64}))?$/)?.[1];
  const f = body ? folded.get(`a_${body}`) : [...folded.values()].find((x) => x.asset.path === ref && !x.asset.removed);
  if (!f || (f.asset.removed && !removedToo)) throw new MockError(404, `no asset ${ref} in ${p.project.slug}`);
  return f;
}

// ---------- writes ----------

/** What a write changed: the result the route answers, and the assets to push. */
export interface Written {
  result: unknown;
  ids: string[];
}

function append(p: MockProject, events: MockEvent[]) {
  p.events.push(...events);
  p.folded = undefined;
}

const CROCKFORD = "0123456789abcdefghjkmnpqrstvwxyz";

/** A fresh asset id, a_ and eight Crockford base32 characters. */
export function newId(r: () => number = Math.random): string {
  return "a_" + Array.from({ length: 8 }, () => CROCKFORD[Math.floor(r() * 32)]).join("");
}

/** A sha256-shaped hash. */
export function newHash(r: () => number = Math.random): string {
  return Array.from({ length: 64 }, () => "0123456789abcdef"[Math.floor(r() * 16)]).join("");
}

/** Which sample a new file's bytes stand for: one named like it, or the lounge chair. */
function guessSample(rel: string): SampleName {
  const name = rel.split("/").pop()!.toLowerCase();
  if (IMAGE.test(name)) return "lounge-chair-render";
  const hit = (Object.keys(SAMPLES) as SampleName[]).find((s) => !s.endsWith("-render") && name.includes(s.replace(/-v\d$/, "")));
  return hit ?? "lounge-chair";
}

/** The files each project's exports have written, so a second one to the same file is refused. */
const exported = new WeakMap<MockProject, Set<string>>();

/** POST …/assets/<op>: the server's writes, over the mock's log. */
/** A project's folders, as GET …/assets/folders lists them: where assets are, and those made empty. */
export function mockFolders(p: MockProject): { path: string; empty: boolean }[] {
  const paths = [...fold(p).values()].filter((f) => !f.asset.removed).map((f) => f.asset.path);
  const full = new Set<string>();
  for (const path of paths) {
    const parts = path.split("/").slice(0, -1);
    parts.forEach((_, i) => full.add(parts.slice(0, i + 1).join("/")));
  }
  const all = new Set(full);
  for (const f of p.folders ?? []) {
    const parts = f.split("/");
    parts.forEach((_, i) => all.add(parts.slice(0, i + 1).join("/")));
  }
  const hasChild = (d: string) => [...all].some((x) => x.startsWith(`${d}/`));
  return [...all].sort().map((path) => ({ path, empty: !full.has(path) && !hasChild(path) }));
}

export function perform(p: MockProject, op: string, b: Record<string, unknown>, by: string, at = new Date().toISOString()): Written {
  const str = (k: string) => (typeof b[k] === "string" && b[k] !== "" ? (b[k] as string) : undefined);
  const strs = (k: string) => (Array.isArray(b[k]) && (b[k] as unknown[]).every((x) => typeof x === "string") ? (b[k] as string[]) : undefined);
  const need = <T,>(v: T | undefined, what: string): T => {
    if (v === undefined || (Array.isArray(v) && !v.length)) throw new MockError(400, `send ${what}`);
    return v;
  };
  const root = p.project.path.replace(/\/$/, "");
  switch (op) {
    case "add": {
      const files = need(strs("files"), "{ files: [absolute paths] }");
      const note = str("note");
      const tags = strs("tags") ?? [];
      const meta = metaOf(b.meta);
      const thread = threadOf(b.thread);
      const out = files.map((file) => {
        const rel = file.startsWith(root + "/") ? file.slice(root.length + 1) : file.replace(/^\/+/, "");
        const sample = typeof b.sample === "string" && b.sample in SAMPLES ? (b.sample as SampleName) : guessSample(rel);
        const hash = newHash();
        p.samples.set(hash, sample);
        const size = SAMPLES[sample].bytes;
        const at0 = [...fold(p).values()].find((f) => f.asset.path === rel);
        const tagged = tags.filter((t) => !at0?.tags.has(t));
        if (at0 && !at0.asset.removed) {
          const v = at0.asset.versions + 1;
          append(p, [{ id: at0.asset.id, op: "version", at, by, hash, size, from: "disk", note, meta, thread }, ...tagged.map((tag) => ({ id: at0.asset.id, op: "tag" as const, at, by, tag }))]);
          return { id: at0.asset.id, path: rel, v, hash, size, result: "version", tagged };
        }
        const id = at0?.asset.id ?? newId();
        const v = (at0?.asset.versions ?? 0) + 1;
        append(p, [{ id, op: "add", at, by, path: rel, hash, size, note, meta, thread }, ...tagged.map((tag) => ({ id, op: "tag" as const, at, by, tag }))]);
        return { id, path: rel, v, hash, size, result: at0 ? "readded" : "added", tagged };
      });
      return { result: { assets: out }, ids: out.map((a) => a.id) };
    }
    case "restore": {
      const asked = need(str("asset"), "{ asset, v }");
      const f = resolve(p, asked);
      const named = str("v") ?? asked.match(/@(v\d+|[0-9a-f]{8,64})$/)?.[1];
      if (!named) throw new MockError(422, `restore needs a version: \`geumul restore ${f.asset.path} v1\``);
      const old = pick(f, named);
      const v = f.asset.versions + 1;
      append(p, [{ id: f.asset.id, op: "version", at, by, hash: old.hash, size: old.size, from: old.hash, note: str("note"), thread: threadOf(b.thread) }]);
      return { result: { id: f.asset.id, path: f.asset.path, v, hash: old.hash, size: old.size, result: "version", tagged: [] }, ids: [f.asset.id] };
    }
    case "meta": {
      const f = resolve(p, need(str("asset"), "{ asset, set }"));
      const set = need(metaOf(b.set), "{ asset, set }");
      const changed = Object.fromEntries(Object.entries(set).filter(([k, v]) => (f.asset.meta[k] ?? null) !== v));
      if (Object.keys(changed).length) append(p, [{ id: f.asset.id, op: "meta", at, by, set: changed }]);
      const now = fold(p).get(f.asset.id)!.asset;
      return { result: { id: now.id, path: now.path, v: now.head.v, meta: now.meta, changed: Object.keys(changed).sort() }, ids: Object.keys(changed).length ? [now.id] : [] };
    }
    case "tag":
    case "untag": {
      const f = resolve(p, need(str("asset"), "{ asset, tags }"));
      const tags = need(strs("tags"), "{ asset, tags }");
      const changed = tags.filter((t) => (op === "tag" ? !f.tags.has(t) : f.tags.has(t)));
      append(p, changed.map((tag) => ({ id: f.asset.id, op, at, by, tag })));
      return { result: { id: f.asset.id, path: f.asset.path, tags: fold(p).get(f.asset.id)!.asset.tags, changed }, ids: changed.length ? [f.asset.id] : [] };
    }
    case "mv": {
      // as geumul-cli's assets/moving.py, without scenes: files, folders and assets, one or several
      if (b.undo !== undefined) {
        if (!(b.undo === true || (typeof b.undo === "string" && b.undo))) throw new MockError(400, "send { undo: <move id> }, or { undo: true } for your last move");
        return undoMove(p, typeof b.undo === "string" ? b.undo : undefined, at, by);
      }
      const asked = need(str("to"), "{ assets, to }");
      const sources = strs("assets") ?? [need(str("asset"), "{ assets, to }")];
      // the CLI sends paths absolute, the app from the top
      const rel = (x: string) => (x.startsWith(root + "/") ? x.slice(root.length + 1) : x.replace(/^\.?\/+/, "").replace(/^\.$/, ""));
      const base = (x: string) => x.split("/").pop()!;
      const target = rel(asked).replace(/\/+$/, "");
      const into = sources.length > 1 || asked.endsWith("/") || mockFolders(p).some((f) => f.path === target);
      const moves = sources.map((given) => {
        const src = /^a_/.test(given) ? resolve(p, given).asset.path : rel(given);
        return [src, into ? (target ? `${target}/${base(src)}` : base(src)) : target] as [string, string];
      });
      return runMove(p, moves, at, by, { one: sources.length === 1 });
    }
    case "mkdir":
    case "rmdir": {
      const path = need(str("path"), "{ path }").replace(/^\/+|\/+$/g, "");
      const there = mockFolders(p).find((f) => f.path === path);
      if (op === "mkdir") {
        if (there) throw new MockError(422, `${path} already exists`);
        (p.folders ??= new Set()).add(path);
      } else {
        if (!there) throw new MockError(422, `${path} isn't a folder`);
        if (!there.empty) throw new MockError(422, `${path} isn't empty`);
        p.folders?.delete(path);
      }
      return { result: { path }, ids: [] };
    }
    case "rm": {
      const f = resolve(p, need(str("asset"), "{ asset }"));
      append(p, [{ id: f.asset.id, op: "remove", at, by }]);
      return { result: { id: f.asset.id, path: f.asset.path, deleted: b.delete === true }, ids: [f.asset.id] };
    }
    case "lighting": {
      const f = resolve(p, need(str("asset"), "{ asset, lighting }"));
      const setup = b.lighting;
      if (setup === undefined) throw new MockError(400, "send { asset, lighting }: lighting is the whole setup, or null for the default");
      if (setup !== null && (typeof setup !== "object" || Array.isArray(setup))) throw new MockError(400, "send lighting as { lights, environment, look }, or null for the default");
      if (!/\.(glb|gltf|stl|obj|fbx|usdz?|usda|usdc|urdf|xml)$/i.test(f.asset.path)) throw new MockError(422, `${f.asset.path} isn't a model or a robot; lighting is for those`);
      const all = (p.lighting ??= new Map());
      if (setup === null) all.delete(f.asset.id);
      else all.set(f.asset.id, setup as Record<string, unknown>);
      const own = all.get(f.asset.id) ?? null;
      return { result: { asset: f.asset.id, lighting: own, fingerprint: own ? lightingPrint(own) : null }, ids: [f.asset.id] };
    }
    case "gc":
      return { result: { removed: [], bytes: 0, parts: 0 }, ids: [] };
    case "export": {
      // as geumul-cli's toolkit/export.py: a file written beside the asset, not added (no Blender here)
      const format = String(b.format ?? "").toLowerCase();
      if (!["glb", "usdz", "stl"].includes(format)) throw new MockError(422, `export writes glb, usdz or stl, not ${format || "nothing"}`);
      const scale = b.scale === undefined ? 1 : Number(b.scale);
      if (!(scale > 0) || !Number.isFinite(scale)) throw new MockError(422, "the scale is above 0, such as 0.001");
      const up = String(b.up ?? (format === "stl" ? "z" : "y")).toLowerCase();
      if (up !== "y" && up !== "z") throw new MockError(422, `the up axis is y or z, not ${up}`);
      const f = resolve(p, need(str("asset"), "{ asset, format }"));
      if (!/\.glb$/i.test(f.asset.path)) throw new MockError(422, `export works on .glb assets, and ${f.asset.path} isn't one`);
      const ver = b.v === undefined || b.v === "" ? f.asset.head : pick(f, String(b.v));
      const stem = f.asset.path.replace(/\.glb$/i, "");
      const out = str("out");
      const rel = out ? (out.startsWith(root + "/") ? out.slice(root.length + 1) : out.replace(/^\/+/, "")) : format === "glb" ? `${stem}-export.glb` : `${stem}.${format}`;
      const written = (exported.get(p) ?? exported.set(p, new Set()).get(p))!;
      if (written.has(rel) && b.force !== true) throw new MockError(422, `${rel} is there already.`);
      written.add(rel);
      const stats = sampleOf(p, ver.hash)?.stats;
      return {
        result: {
          path: rel,
          file: `${root}/${rel}`,
          format,
          scale,
          up,
          from: { id: f.asset.id, path: f.asset.path, v: ver.v },
          size: stats ? stats.size.map((n) => Math.round(n * scale * 1e6) / 1e6) : null,
          triangles: stats?.triangles ?? null,
          bytes: Math.round((sampleOf(p, ver.hash)?.bytes ?? 40_000) * (format === "stl" ? 2.1 : format === "usdz" ? 1.3 : 1)),
          blender: null,
        },
        ids: [],
      };
    }
    case "sync":
      // the mock's files never change outside it: nothing to pick up
      return { result: { merged: false, changed: [], missing: [], dryRun: b.dryRun === true }, ids: [] };
    default:
      throw new MockError(404, `no asset operation "${op}"`);
  }
}

// ---------- moves ----------

const dirOf = (x: string) => x.split("/").slice(0, -1).join("/");

/** Does moves (from → to, from the top) as one move with its own id, and records it, as moving.py's _run. */
function runMove(p: MockProject, moves: [string, string][], at: string, by: string, { one = false, undoes }: { one?: boolean; undoes?: string } = {}) {
  const live = [...fold(p).values()].map((f) => f.asset).filter((a) => !a.removed);
  const id = `m_${Array.from({ length: 10 }, () => "0123456789abcdef"[Math.floor(Math.random() * 16)]).join("")}`;
  const rows: MockEvent[] = [];
  const moved: { id: string; from: string; path: string; op: string }[] = [];
  for (const [src, dest] of moves) {
    if (src === dest) throw new MockError(422, `${src} is already there`);
    if (dest.startsWith(`${src}/`)) throw new MockError(422, `${src} can't move into itself`);
    if (live.some((a) => a.path === dest || a.path.startsWith(`${dest}/`)) || p.folders?.has(dest)) throw new MockError(422, `${dest} already exists`);
    const hit = live.filter((a) => a.path === src || a.path.startsWith(`${src}/`));
    const made = [...(p.folders ?? [])].filter((f) => f === src || f.startsWith(`${src}/`));
    if (!hit.length && !made.length) throw new MockError(422, `${src}: no such file, folder or asset`);
    for (const a of hit) {
      const path = dest + a.path.slice(src.length);
      const kind = dirOf(path) === dirOf(a.path) ? "rename" : "move";
      rows.push({ id: a.id, op: kind, at, by, path, was: a.path, move: id });
      moved.push({ id: a.id, from: a.path, path, op: kind });
    }
    for (const f of made) {
      p.folders!.delete(f);
      p.folders!.add(dest + f.slice(src.length));
    }
  }
  append(p, rows);
  (p.moves ??= []).push({ id, at, by, moved: moves.map(([from, path]) => ({ from, path })), files: moved.length, ...(undoes ? { undoes } : {}) });
  const ids = moved.map((m) => m.id);
  const said = { move: id, ...(undoes ? { undoes } : {}) };
  if (one && moved.length === 1 && moved[0].from === moves[0][0]) return { result: { ...moved[0], ...said }, ids };
  return { result: { moved: moves.map(([from, path]) => ({ from, path })), assets: moved, scenes: [], ...said }, ids };
}

/** A move run backwards, as moving.py's undo: refused if what it moved has moved since, or a path it emptied is taken. */
function undoMove(p: MockProject, id: string | undefined, at: string, by: string) {
  const all = p.moves ?? [];
  const undone = new Set(all.flatMap((m) => (m.undoes ? [m.undoes] : [])));
  let entry: MockMove | undefined;
  if (id === undefined) {
    entry = all.filter((m) => m.by === by && !m.undoes && !undone.has(m.id)).pop();
    if (!entry) throw new MockError(422, "there's no move of yours to undo");
  } else {
    entry = all.find((m) => m.id === id);
    if (!entry) throw new MockError(422, `no move ${id}`);
    if (undone.has(id)) throw new MockError(422, `the move ${id} is already undone`);
  }
  const live = [...fold(p).values()].map((f) => f.asset).filter((a) => !a.removed);
  const there = (x: string) => live.some((a) => a.path === x || a.path.startsWith(`${x}/`)) || [...(p.folders ?? [])].some((f) => f === x || f.startsWith(`${x}/`));
  for (const { from, path } of entry.moved) {
    if (!there(path)) throw new MockError(422, `${path} has moved or gone since; nothing was undone`);
    if (there(from)) throw new MockError(422, `${from} is taken now; nothing was undone`);
  }
  return runMove(p, entry.moved.map(({ from, path }) => [path, from] as [string, string]).reverse(), at, by, { undoes: entry.id });
}
