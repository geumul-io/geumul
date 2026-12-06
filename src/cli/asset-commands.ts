// The asset commands: add, assets, versions, restore, tag, untag, mv, rm, gc.
//
// Writes go to the geumul server, the one writer of .geumul/assets.jsonl and
// objects/ (the running one, or one started in the background, as render
// does). With no server to be had they run here, under .geumul/assets.lock.
// Reads (assets, versions) read the log here: reading needs no writer.

import { globSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "./args.ts";
import { EXIT, timing, UsageError, warn, type ExitCode, type Io } from "./output.ts";
import { projectFor } from "./scene-commands.ts";
import { call, chooseServer, portFrom, writeLocally } from "./server-client.ts";
import { BadOp, perform } from "../assets/ops.ts";
import { parseRef, tokenOf } from "../assets/ref.ts";
import { AssetError, AssetStore, type Added, type Row, type VersionRow } from "../assets/store.ts";
import { cliWho } from "../identity.ts";
import { loadConfig } from "../config.ts";
import { registerProject } from "../registry.ts";

export const ASSET_USAGE = `  geumul add <files|folders|globs> [--note "…"] [--tag t]… [--all]
                                                 record files as assets, or new versions of them; prints one line each.
                                                 From a folder or glob, only asset files (models, images, textures,
                                                 video); --all takes everything. A file named outright is always added.
  geumul assets [query] [--tag t]… [--format glb] [--animated|--static]
                                                 the assets: id, version, path, size, clips, tags, "changed on disk";
                                                 the query matches paths and clip names
  geumul versions <asset>                       an asset's versions, oldest first
  geumul ref <asset> [--version [n]] [--url]    its token for a Mycelium message: geumul:7k2p9qxm, or …@v3;
                                                 --url: a link to the version, from [server] public_url
  geumul restore <asset> [v] [--force]          put v (or the token's version) back as the working file, recorded as a new version
  geumul tag <asset> <tag>… · geumul untag <asset> <tag>…
  geumul mv <asset> <path|folder>               rename or move it; its history goes with it
  geumul rm <asset> [--delete [--force]]        stop tracking it; the file stays. --delete removes the file too
                                                 (its history is kept either way; --force deletes changes no version holds)
  geumul gc [--dry-run]                         delete stored bytes no version names
  An <asset> is its path, its id (a_7k2p9qxm) or its token (geumul:7k2p9qxm, geumul:7k2p9qxm@v3).`;

const COMMON = { valued: ["project", "port"], bare: ["json"] };

/** A write: through the server, or here under the lock when there's none. */
async function write(op: string, body: Record<string, unknown>, root: string, flags: Map<string, string | true>, io: Io): Promise<{ result: unknown; note?: string }> {
  const by = cliWho(root);
  if (!writeLocally()) {
    const project = registerProject(root);
    let server: Awaited<ReturnType<typeof chooseServer>> | undefined;
    try {
      if (project) server = await chooseServer(portFrom(flags), io, false);
    } catch (e) {
      if (!(e instanceof UsageError)) throw e;
      warn(io, `${e.message}; writing here instead`);
    }
    if (server && project) {
      const r = await call<{ error?: string }>(server.port, `/api/projects/${encodeURIComponent(project.slug)}/assets/${op}`, { ...body, by });
      if (r.status === 200) return { result: r.body, note: server.note };
      if (r.status === 400 || r.status === 422) throw new UsageError(r.body.error ?? `the geumul server refused it (${r.status})`);
      throw new Error(`the geumul server answered ${r.status}: ${r.body.error ?? ""}`);
    }
  }
  try {
    return { result: (await perform(new AssetStore(root), op, body, by)).result };
  } catch (e) {
    if (e instanceof AssetError || e instanceof BadOp) throw new UsageError(e.message);
    throw e;
  }
}

const finish = (io: Io, note?: string) => note && io.err(`[geumul] note: ${note}`);

/** An asset named on the command line: its id or token as it is, or its path made absolute. */
const assetArg = (arg: string | undefined, cwd: string, command: string) => {
  if (!arg) throw new UsageError(`${command} needs an asset: its id (a_…) or its path`);
  return parseRef(arg) ? arg : path.resolve(cwd, arg);
};

/**
 * What a folder or a glob adds by default: models, images and textures,
 * video. Build scripts, notes and the like next to them are skipped (--all
 * takes them); a file named outright is always added. `.bin` is here because
 * a .gltf's buffers live in one.
 */
export const ASSET_FILE = /\.(glb|gltf|bin|obj|mtl|fbx|stl|usdz|usd|usda|usdc|blend|png|jpe?g|webp|avif|gif|exr|hdr|tga|tiff?|ktx2|dds|mp4|mov|webm|m4v)$/i;

/**
 * Files, folders (everything in them, but hidden things and node_modules) and
 * globs, as absolute file paths. From folders and globs, only asset files
 * unless `all`; the rest are counted in `skipped`.
 */
export function expandFiles(args: string[], cwd: string, { all = false } = {}): { files: string[]; skipped: string[] } {
  const out: string[] = [];
  const skipped: string[] = [];
  const found = (p: string) => (all || ASSET_FILE.test(p) ? out : skipped).push(p);
  const walk = (dir: string) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (e.name.startsWith(".") || e.name === "node_modules") continue;
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.isFile()) found(p);
    }
  };
  for (const a of args) {
    if (/[*?[{]/.test(a)) {
      const hits = globSync(a, { cwd }).map((p) => path.resolve(cwd, p));
      if (!hits.length) throw new UsageError(`nothing matches ${a}`);
      for (const h of hits) {
        if (statSync(h).isDirectory()) walk(h);
        else found(h);
      }
      continue;
    }
    const p = path.resolve(cwd, a);
    const st = statSync(p, { throwIfNoEntry: false });
    if (!st) throw new UsageError(`no such file ${a}`);
    if (st.isDirectory()) walk(p);
    else out.push(p); // named outright: always
  }
  const files = [...new Set(out)];
  return { files, skipped: [...new Set(skipped)].filter((s) => !files.includes(s)) };
}

const bytes = (n: number) => (n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : n >= 1e6 ? `${(n / 1e6).toFixed(1)} MB` : n >= 1e3 ? `${Math.round(n / 1e3)} KB` : `${n} B`);
const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export async function add(argv: string[], io: Io, cwd: string): Promise<ExitCode> {
  const t0 = performance.now();
  const { args, flags, lists } = parseArgs(argv, { valued: [...COMMON.valued, "note", "tag"], bare: [...COMMON.bare, "all"], repeat: ["tag"] });
  if (!args.length) throw new UsageError("add needs files, folders or globs, such as `geumul add models/`");
  const root = projectFor(cwd, flags.get("project") as string | undefined);
  const { files, skipped } = expandFiles(args, cwd, { all: flags.has("all") });
  if (skipped.length) io.err(`[geumul] skipped ${count(skipped.length, "non-asset file")}; --all to include`);
  if (!files.length) throw new UsageError(skipped.length ? `no asset files in ${args.join(" ")}; --all adds the others` : `no files in ${args.join(" ")}`);
  const { result, note } = await write("add", { files, note: flags.get("note"), tags: lists.get("tag") ?? [] }, root, flags, io);
  const assets = (result as { assets: Added[] }).assets;
  if (flags.has("json")) io.out(JSON.stringify({ assets }));
  else for (const a of assets) io.out(`${a.id}  v${a.v}  ${a.path}  ${a.result === "same" ? "unchanged" : a.result === "version" ? "new version" : a.result === "readded" ? "added again" : "added"}`);
  const by = (r: Added["result"]) => assets.filter((a) => a.result === r).length;
  const parts = [by("added") + by("readded") && `${by("added") + by("readded")} added`, by("version") && count(by("version"), "new version"), by("same") && `${by("same")} unchanged`].filter(Boolean) as string[];
  timing(io, "add", performance.now() - t0, parts.join(", "));
  finish(io, note);
  return EXIT.ok;
}

export async function listAssets(argv: string[], io: Io, cwd: string): Promise<ExitCode> {
  const t0 = performance.now();
  const { args, flags, lists } = parseArgs(argv, { valued: [...COMMON.valued, "tag", "format"], bare: [...COMMON.bare, "animated", "static"], repeat: ["tag"] });
  if (flags.has("animated") && flags.has("static")) throw new UsageError("--animated and --static don't go together");
  if (args.length > 1) throw new UsageError(`assets takes one query, got "${args.join(" ")}"; quote it`);
  const root = projectFor(cwd, flags.get("project") as string | undefined);
  const store = new AssetStore(root);
  const animated = flags.has("animated") ? true : flags.has("static") ? false : undefined;
  const rows = await store.list({ query: args[0], tags: lists.get("tag") ?? [], format: flags.get("format") as string | undefined, animated });
  if (flags.has("json")) io.out(JSON.stringify({ assets: rows }));
  else for (const r of rows) io.out(assetLine(r));
  const changed = rows.filter((r) => r.disk === "changed").length;
  const missing = rows.filter((r) => r.disk === "missing").length;
  timing(io, "assets", performance.now() - t0, count(rows.length, "asset"), ...(changed ? [`${changed} changed on disk`] : []), ...(missing ? [`${missing} missing`] : []));
  return EXIT.ok;
}

function assetLine(r: Row): string {
  const disk = r.disk === "changed" ? "  changed on disk" : r.disk === "missing" ? "  missing on disk" : "";
  const tags = r.tags.length ? "  " + r.tags.map((t) => `#${t}`).join(" ") : "";
  const clips = r.stats?.clips.length ? `  ${count(r.stats.clips.length, "clip")}: ${r.stats.clips.map((c) => c.name).join(", ")}` : "";
  return `${r.id}  v${r.head.v}  ${r.path}  ${bytes(r.head.size)}${clips}${tags}${disk}`;
}

export function versions(argv: string[], io: Io, cwd: string): ExitCode {
  const t0 = performance.now();
  const { args, flags } = parseArgs(argv, COMMON);
  const root = projectFor(cwd, flags.get("project") as string | undefined);
  let found;
  try {
    found = new AssetStore(root).versions(assetArg(args[0], cwd, "versions"));
  } catch (e) {
    if (e instanceof AssetError) throw new UsageError(e.message);
    throw e;
  }
  const { asset, versions: list } = found;
  if (flags.has("json")) io.out(JSON.stringify({ asset, versions: list }));
  else for (const v of list) io.out(versionLine(v));
  const away = list.filter((v) => !v.present).length;
  timing(io, "versions", performance.now() - t0, asset.path, count(list.length, "version"), ...(away ? [`${away} not on this machine`] : []));
  return EXIT.ok;
}

function versionLine(v: VersionRow): string {
  const when = v.at.replace("T", " ").slice(0, 16);
  const from = v.from && v.from !== "disk" ? `  restored from ${v.from}` : "";
  const note = v.note ? `  "${v.note}"` : "";
  const away = v.present ? "" : "  bytes not on this machine";
  return `v${v.v}  ${when}  ${v.by}  ${bytes(v.size)}  ${v.hash.slice(0, 12)}${from}${note}${away}`;
}

/** `geumul ref <asset> [--version [n]]`: the token a Mycelium message carries, geumul:7k2p9qxm or geumul:7k2p9qxm@v3. */
export function ref(argv: string[], io: Io, cwd: string): ExitCode {
  const t0 = performance.now();
  const { args, flags } = parseArgs(argv, { valued: COMMON.valued, bare: [...COMMON.bare, "url"], optional: { version: /^v?\d+$/ } });
  if (args.length !== 1) throw new UsageError("ref takes one asset: its path, id or token");
  const root = projectFor(cwd, flags.get("project") as string | undefined);
  let found;
  try {
    found = new AssetStore(root).versions(assetArg(args[0], cwd, "ref"));
  } catch (e) {
    if (e instanceof AssetError) throw new UsageError(e.message);
    throw e;
  }
  const { asset, versions: list } = found;
  const given = flags.get("version");
  const v = given === undefined ? parseRef(args[0])?.v : given === true ? asset.head.v : Number(String(given).replace(/^v/, ""));
  if (v !== undefined && !list.some((x) => x.v === v)) throw new UsageError(`${asset.path} has no v${v} (it has v1–v${asset.versions})`);
  const token = tokenOf(asset.id, v);
  // A link to the version's bytes, from [server] public_url.
  const project = flags.has("url") ? registerProject(root) : null;
  if (flags.has("url") && !project) throw new UsageError(`${root} isn't a project (no git repository), so it has no link`);
  const url = project ? `${loadConfig(root).get("server.public_url").value}/api/projects/${encodeURIComponent(project.slug)}/assets/${asset.id}/v/${v ?? asset.head.v}` : undefined;
  if (flags.has("json")) io.out(JSON.stringify({ token, id: asset.id, path: asset.path, ...(v === undefined ? {} : { v }), ...(url ? { url } : {}) }));
  else io.out(url ?? token);
  timing(io, "ref", performance.now() - t0, asset.path);
  return EXIT.ok;
}

export async function restore(argv: string[], io: Io, cwd: string): Promise<ExitCode> {
  const t0 = performance.now();
  const { args, flags } = parseArgs(argv, { valued: [...COMMON.valued, "note"], bare: [...COMMON.bare, "force"] });
  const [asset, v, extra] = args;
  const tokenV = asset ? parseRef(asset)?.v : undefined;
  if (extra || (v === undefined && tokenV === undefined) || (v !== undefined && !/^v?\d+$/.test(v))) {
    throw new UsageError("restore needs an asset and a version, such as `geumul restore models/chair.glb v3` or `geumul restore geumul:7k2p9qxm@v3`");
  }
  const root = projectFor(cwd, flags.get("project") as string | undefined);
  const { result, note } = await write("restore", { asset: assetArg(asset, cwd, "restore"), v, note: flags.get("note"), force: flags.has("force") }, root, flags, io);
  const out = result as Added;
  io.out(flags.has("json") ? JSON.stringify(out) : path.join(root, ...out.path.split("/")));
  timing(io, "restore", performance.now() - t0, `${out.path} v${(v ?? String(tokenV)).replace(/^v/, "")} → v${out.v}`);
  finish(io, note);
  return EXIT.ok;
}

export async function tag(argv: string[], io: Io, cwd: string, untag: boolean): Promise<ExitCode> {
  const t0 = performance.now();
  const command = untag ? "untag" : "tag";
  const { args, flags } = parseArgs(argv, COMMON);
  const [asset, ...tags] = args;
  if (!tags.length) throw new UsageError(`${command} needs an asset and at least one tag, such as \`geumul ${command} models/chair.glb hero\``);
  const root = projectFor(cwd, flags.get("project") as string | undefined);
  const { result, note } = await write(command, { asset: assetArg(asset, cwd, command), tags }, root, flags, io);
  const out = result as { id: string; path: string; tags: string[]; changed: string[] };
  io.out(flags.has("json") ? JSON.stringify(out) : out.tags.map((t) => `#${t}`).join(" "));
  timing(io, command, performance.now() - t0, out.path, out.changed.length ? `${untag ? "-" : "+"}${out.changed.join(` ${untag ? "-" : "+"}`)}` : "no change");
  finish(io, note);
  return EXIT.ok;
}

export async function move(argv: string[], io: Io, cwd: string): Promise<ExitCode> {
  const t0 = performance.now();
  const { args, flags } = parseArgs(argv, COMMON);
  const [asset, to, extra] = args;
  if (!to || extra) throw new UsageError("mv needs an asset and where it goes, such as `geumul mv models/chair.glb models/old/`");
  const root = projectFor(cwd, flags.get("project") as string | undefined);
  const { result, note } = await write("mv", { asset: assetArg(asset, cwd, "mv"), to: path.resolve(cwd, to) + (/[/\\]$/.test(to) ? path.sep : "") }, root, flags, io);
  const out = result as { id: string; from: string; path: string; op: string };
  io.out(flags.has("json") ? JSON.stringify(out) : path.join(root, ...out.path.split("/")));
  timing(io, "mv", performance.now() - t0, `${out.from} → ${out.path}`);
  finish(io, note);
  return EXIT.ok;
}

export async function remove(argv: string[], io: Io, cwd: string): Promise<ExitCode> {
  const t0 = performance.now();
  // --keep is the default now, still accepted so older scripts keep working
  const { args, flags } = parseArgs(argv, { valued: COMMON.valued, bare: [...COMMON.bare, "delete", "keep", "force"] });
  if (args.length > 1) throw new UsageError("rm takes one asset at a time");
  if (flags.has("delete") && flags.has("keep")) throw new UsageError("rm takes --delete or --keep, not both");
  const root = projectFor(cwd, flags.get("project") as string | undefined);
  const { result, note } = await write("rm", { asset: assetArg(args[0], cwd, "rm"), delete: flags.has("delete"), force: flags.has("force") }, root, flags, io);
  const out = result as { id: string; path: string; deleted: boolean };
  io.out(flags.has("json") ? JSON.stringify(out) : out.id);
  timing(io, "rm", performance.now() - t0, out.path, out.deleted ? "file deleted" : "file kept", "history kept");
  finish(io, note);
  return EXIT.ok;
}

export async function gc(argv: string[], io: Io, cwd: string): Promise<ExitCode> {
  const t0 = performance.now();
  const { args, flags } = parseArgs(argv, { valued: COMMON.valued, bare: [...COMMON.bare, "dry-run"] });
  if (args.length) throw new UsageError("gc takes no arguments");
  const root = projectFor(cwd, flags.get("project") as string | undefined);
  const dryRun = flags.has("dry-run");
  const { result, note } = await write("gc", { dryRun }, root, flags, io);
  const out = result as { removed: string[]; bytes: number; parts: number };
  if (flags.has("json")) io.out(JSON.stringify(out));
  else for (const h of out.removed) io.out(h);
  timing(io, "gc", performance.now() - t0, `${dryRun ? "would remove" : "removed"} ${count(out.removed.length, "object")} (${bytes(out.bytes)})`, ...(out.parts ? [`${out.parts} unfinished copies`] : []));
  finish(io, note);
  return EXIT.ok;
}
