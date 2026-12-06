// A project's assets: the log, the objects, and what's on disk, together.
// Every write here runs under .geumul/assets.lock: the geumul server is the
// one writer (the CLI sends it its writes), and the lock keeps anything else
// that writes (a CLI with no server to be had, another worktree's server)
// from interleaving with it, `gc` included.
//
// The order is always: the objects, made durable; then the log lines, in one
// append, fsynced. A crash between the two leaves objects no line names, which
// `gc` sweeps; never a line naming bytes that aren't there.

import { randomBytes } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { assetsLock, withLock } from "../lock.ts";
import { modelStats, MODEL, type ModelStats } from "./derived.ts";
import { DiskState, type DiskStatus } from "./disk.ts";
import { AssetLog, type Asset, type AssetEvent, type Version } from "./log.ts";
import { newId, parseRef, tokenOf } from "./ref.ts";
import { geumulDir, hasObject, objectPath, storeObject, sweep } from "./objects.ts";

/** A request the store can't do as asked (a usage error to the CLI, 422 to the API). */
export class AssetError extends Error {}

/** How long a write waits for another writer: a big add can take a while. */
const LOCK_WAIT_MS = 10 * 60_000;

export const TAG = /^[a-z0-9][a-z0-9._-]{0,39}$/i;

/** What git should leave out of .geumul: bytes and anything made from them. */
const GITIGNORE = `# Written by geumul. assets.jsonl is the history: commit it. The bytes are
# kept here by hash, and git keeps its own copy of what's committed, so they
# stay on this machine (\`geumul versions\` says when a version's bytes aren't).
objects/
thumbs/
stats/
stat-cache.json
*.lock
*.tmp
# config.toml is the project's settings: commit it.
`;

export interface Row extends Asset {
  name: string;
  /** The extension, lower case, without the dot: "glb". */
  format: string;
  disk: DiskStatus;
  stats: ModelStats | null;
}

export interface VersionRow extends Version {
  /** Whether this machine has the bytes. */
  present: boolean;
}

export type Added = { id: string; path: string; v: number; hash: string; size: number; result: "added" | "version" | "same" | "readded"; tagged: string[] };


export class AssetStore {
  readonly root: string;
  readonly log: AssetLog;
  readonly disk: DiskState;

  constructor(root: string) {
    this.root = root;
    this.log = new AssetLog(root);
    this.disk = new DiskState(root);
    this.log.refresh();
  }

  /** A project path, forward slashes, for a file inside the project. */
  rel(abs: string): string {
    const rel = path.relative(this.root, path.resolve(abs));
    if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) throw new AssetError(`${abs} is outside the project (${this.root})`);
    const parts = rel.split(path.sep);
    if (parts[0] === ".geumul" || parts[0] === ".git") throw new AssetError(`${parts.join("/")} is geumul's or git's own; it can't be an asset`);
    return parts.join("/");
  }

  private abs(rel: string): string {
    return path.join(this.root, ...rel.split("/"));
  }

  /** An asset by id, token (geumul:…, its version ignored here) or path (absolute, or from the project root). */
  resolve(ref: string): Asset {
    this.log.refresh();
    const named = parseRef(ref);
    if (named) {
      const a = this.log.get(named.id);
      if (!a) throw new AssetError(`no asset ${ref}`);
      return a;
    }
    const rel = path.isAbsolute(ref) ? this.rel(ref) : ref.split(path.sep).join("/");
    const a = this.log.atPath(rel);
    if (!a) throw new AssetError(`no asset at ${rel}; \`geumul assets\` lists them`);
    return a;
  }

  /** An asset in use: writes to a removed one are refused (adding its path again brings it back). */
  private live(ref: string): Asset {
    const a = this.resolve(ref);
    if (a.removed) throw new AssetError(`${a.path} (${a.id}) was removed; \`geumul add\` its file to bring it back`);
    return a;
  }

  private write<T>(fn: () => Promise<T>): Promise<T> {
    return withLock(
      assetsLock(this.root),
      async () => {
        this.log.refresh();
        const ignore = path.join(geumulDir(this.root), ".gitignore");
        if (!existsSync(ignore)) {
          mkdirSync(geumulDir(this.root), { recursive: true });
          writeFileSync(ignore, GITIGNORE);
        }
        try {
          return await fn();
        } finally {
          this.disk.save();
        }
      },
      LOCK_WAIT_MS,
    );
  }

  /**
   * Records files: a new asset for an untracked path (or the removed asset that
   * was there, its versions counting on), a new version where the bytes
   * differ from the newest, nothing where they're the same. Every object is
   * stored first; then one append, one fsync, for the whole batch.
   */
  async add(files: string[], { by, note, tags = [] }: { by: string; note?: string; tags?: string[] }): Promise<Added[]> {
    for (const t of tags) if (!TAG.test(t)) throw new AssetError(`"${t}" can't be a tag: letters, digits, . _ -, up to 40`);
    const rels = [...new Set(files.map((f) => this.rel(f)))];
    for (const rel of rels) {
      const st = statSync(this.abs(rel), { throwIfNoEntry: false });
      if (!st?.isFile()) throw new AssetError(`${rel} isn't a file`);
    }
    return this.write(async () => {
      const at = new Date().toISOString();
      const events: AssetEvent[] = [];
      const out: Added[] = [];
      for (const rel of rels) {
        const before = statSync(this.abs(rel));
        const { hash, size } = await storeObject(this.root, this.abs(rel));
        const after = statSync(this.abs(rel), { throwIfNoEntry: false });
        if (after && after.mtimeMs === before.mtimeMs && after.size === size) this.disk.remember(rel, after, hash);
        const current = this.log.atPath(rel);
        const gone = current ? undefined : this.log.lastAtPath(rel);
        let id: string, v: number, result: Added["result"];
        if (current && current.head.hash === hash) {
          [id, v, result] = [current.id, current.head.v, "same"];
        } else if (current) {
          [id, v, result] = [current.id, current.versions + 1, "version"];
          events.push({ id, op: "version", at, by, v, hash, size, from: "disk", note });
        } else if (gone) {
          [id, v, result] = [gone.id, gone.versions + 1, "readded"];
          events.push({ id, op: "add", at, by, path: rel, v, hash, size, note });
        } else {
          [id, v, result] = [newId((x) => !!this.log.get(x) || events.some((e) => e.id === x)), 1, "added"];
          events.push({ id, op: "add", at, by, path: rel, v, hash, size, note });
        }
        const had = new Set(result === "added" ? [] : (current ?? gone)!.tags);
        const tagged = tags.filter((t) => !had.has(t));
        for (const tag of tagged) events.push({ id, op: "tag", at, by, tag });
        out.push({ id, path: rel, v, hash, size, result, tagged });
      }
      this.log.append(events);
      return out;
    });
  }

  /** Every version, oldest first, and whether its bytes are on this machine. */
  versions(ref: string): { asset: Asset; versions: VersionRow[] } {
    const asset = this.resolve(ref);
    return { asset, versions: this.log.versions(asset.id).map((v) => ({ ...v, present: hasObject(this.root, v.hash) })) };
  }

  /**
   * Puts an old version back as the working file and records it as a new
   * version (v5 = v3's bytes): history is never rewritten. Refuses to
   * overwrite changes on disk that no version holds, unless forced.
   */
  restore(ref: string, which: string | undefined, { by, note, force = false }: { by: string; note?: string; force?: boolean }): Promise<Added> {
    return this.write(async () => {
      const a = this.live(ref);
      // The version given, or the one the token names (geumul:…@v3).
      const named = which ?? (parseRef(ref)?.v !== undefined ? `v${parseRef(ref)!.v}` : undefined);
      if (!named) throw new AssetError(`restore needs a version: \`geumul restore ${a.path} v1\`, or a token such as ${tokenOf(a.id, 1)}`);
      which = named;
      const n = Number(String(which).replace(/^v/, ""));
      const version = this.log.versions(a.id).find((x) => x.v === n);
      if (!version) throw new AssetError(`${a.path} has no version ${which} (it has v1–v${a.versions})`);
      if (!hasObject(this.root, version.hash)) throw new AssetError(`${a.path} v${n}: bytes not on this machine`);
      if (!force) await this.refuseUnrecorded(a, "restore over it");
      // The working file, written aside and renamed; then the line.
      const dest = this.abs(a.path);
      mkdirSync(path.dirname(dest), { recursive: true });
      const tmp = `${dest}.${process.pid}.${randomBytes(3).toString("hex")}.tmp`;
      try {
        copyFileSync(objectPath(this.root, version.hash), tmp);
        renameSync(tmp, dest);
      } catch (e) {
        rmSync(tmp, { force: true });
        throw e;
      }
      this.disk.forget(a.path);
      const v = a.versions + 1;
      this.log.append([{ id: a.id, op: "version", at: new Date().toISOString(), by, v, hash: version.hash, size: version.size, from: `v${n}`, note }]);
      return { id: a.id, path: a.path, v, hash: version.hash, size: version.size, result: "version", tagged: [] };
    });
  }

  /** Changes on disk that no version holds would be lost: say so rather than lose them. */
  private async refuseUnrecorded(a: Asset, doing: string) {
    const got = await this.disk.hashOf(a.path);
    if (!got || got.hash === a.head.hash) return;
    if (this.log.versions(a.id).some((x) => x.hash === got.hash)) return;
    throw new AssetError(`${a.path} has changes on disk that no version holds; \`geumul add ${a.path}\` to keep them, or --force to ${doing}`);
  }

  async tag(ref: string, tags: string[], by: string, untag = false): Promise<{ id: string; path: string; tags: string[]; changed: string[] }> {
    for (const t of tags) if (!TAG.test(t)) throw new AssetError(`"${t}" can't be a tag: letters, digits, . _ -, up to 40`);
    return this.write(async () => {
      const a = this.live(ref);
      const has = new Set(a.tags);
      const changed = [...new Set(tags)].filter((t) => has.has(t) === untag);
      const at = new Date().toISOString();
      this.log.append(changed.map((tag) => ({ id: a.id, op: untag ? "untag" : "tag", at, by, tag })));
      return { id: a.id, path: a.path, tags: this.log.get(a.id)!.tags, changed };
    });
  }

  /**
   * Moves the working file and records it: "rename" within a folder, "move"
   * to another. The asset keeps its id, so its history goes with it. A folder
   * as the destination (or a path ending in /) keeps the file's name.
   */
  move(ref: string, to: string, by: string): Promise<{ id: string; from: string; path: string; op: "rename" | "move" }> {
    return this.write(async () => {
      const a = this.live(ref);
      // A folder (one that exists, or any path ending in a slash) keeps the file's name.
      let destAbs = path.resolve(to);
      if (/[/\\]$/.test(to) || statSync(destAbs, { throwIfNoEntry: false })?.isDirectory()) destAbs = path.join(destAbs, path.basename(a.path));
      const dest = this.rel(destAbs);
      if (dest === a.path) throw new AssetError(`${a.path} is already there`);
      if (existsSync(destAbs)) throw new AssetError(`${dest} already exists`);
      if (this.log.atPath(dest)) throw new AssetError(`${dest} is already an asset`);
      const src = this.abs(a.path);
      if (existsSync(src)) {
        mkdirSync(path.dirname(destAbs), { recursive: true });
        renameSync(src, destAbs);
      }
      this.disk.forget(a.path);
      const op = path.posix.dirname(dest) === path.posix.dirname(a.path) ? "rename" : "move";
      this.log.append([{ id: a.id, op, at: new Date().toISOString(), by, path: dest, was: a.path }]);
      return { id: a.id, from: a.path, path: dest, op };
    });
  }

  /**
   * Stops tracking an asset. Its history and bytes stay (until `gc`, which
   * keeps every version's bytes anyway), and adding the path again continues
   * it. The working file stays where it is unless `deleteFile`; changes on
   * disk no version holds are never deleted without `force`.
   */
  remove(ref: string, { by, deleteFile = false, force = false }: { by: string; deleteFile?: boolean; force?: boolean }): Promise<{ id: string; path: string; deleted: boolean }> {
    return this.write(async () => {
      const a = this.live(ref);
      if (deleteFile && !force) await this.refuseUnrecorded(a, "delete it");
      this.log.append([{ id: a.id, op: "remove", at: new Date().toISOString(), by }]);
      let deleted = false;
      if (deleteFile && existsSync(this.abs(a.path))) {
        rmSync(this.abs(a.path));
        deleted = true;
      }
      this.disk.forget(a.path);
      return { id: a.id, path: a.path, deleted };
    });
  }

  /** Deletes objects no version of any asset names (crash leftovers, mostly). */
  gc({ dryRun = false } = {}): Promise<{ removed: string[]; bytes: number; parts: number }> {
    return this.write(async () => sweep(this.root, new Set(this.log.referenced()), { dryRun }));
  }

  /**
   * The assets in use, with what's on disk and their stats. `query` matches the
   * path or a clip name (case ignored); `tags` must all be on it; `format` is
   * the extension; `animated` keeps models with clips (true) or without (false).
   */
  async list({ query, tags = [], format, animated }: { query?: string; tags?: string[]; format?: string; animated?: boolean } = {}): Promise<Row[]> {
    this.log.refresh();
    const q = query?.toLowerCase();
    const fmt = format?.toLowerCase().replace(/^\./, "");
    const rows = this.log
      .list()
      .filter((a) => tags.every((t) => a.tags.includes(t)) && (!fmt || extOf(a.path) === fmt))
      .map((a) => ({ a, stats: MODEL.test(a.path) ? modelStats(this.root, a.head.hash, a.path) : null }))
      // The query matches the path or a clip's name ("walk" finds a model with a walk cycle).
      .filter(({ a, stats }) => !q || a.path.toLowerCase().includes(q) || !!stats?.clips.some((c) => c.name.toLowerCase().includes(q)))
      .filter(({ stats }) => animated === undefined || (stats?.clips.length ?? 0) > 0 === animated)
      .sort((x, y) => x.a.path.localeCompare(y.a.path));
    const disk = await this.disk.statuses(rows.map((r) => r.a));
    return rows.map(({ a, stats }) => ({
      ...a,
      name: path.posix.basename(a.path),
      format: extOf(a.path),
      disk: disk.get(a.id)!,
      stats,
    }));
  }
}

const extOf = (p: string) => path.posix.extname(p).slice(1).toLowerCase();
