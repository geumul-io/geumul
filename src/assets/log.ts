// The asset log, .geumul/assets.jsonl: one line per event about an asset,
// appended, never rewritten. An asset is a stable id (a_…), not a path, so
// renaming chair.glb keeps its history. The lines stay small: a hash, a size,
// a note; never bytes.
//
//   {"at":"…","by":"agent:coder","hash":"…","id":"a_…","op":"add","path":"models/chair.glb","size":1234,"v":1}
//   {"at":"…","by":"julia","from":"disk","hash":"…","id":"a_…","op":"version","size":1250,"v":2}
//   {"at":"…","by":"julia","from":"v1","hash":"…","id":"a_…","op":"version","size":1234,"v":3}   a restore
//   {"at":"…","by":"…","id":"a_…","op":"tag","tag":"hero"}            and "untag"
//   {"at":"…","by":"…","id":"a_…","op":"rename","path":"…","was":"…"} and "move"
//   {"at":"…","by":"…","id":"a_…","op":"remove"}
//
// Reading it back (after Mycelium's transcript reader): the whole log is
// folded once, then only what was appended since is read, checked to be the
// same file (same inode, no shorter, the same last bytes where we stopped).
// Anything else is a different file (a git checkout, a hand edit), folded
// afresh. A last line with no newline yet waits for the next read; a line that
// doesn't parse is skipped and counted. Each asset keeps the byte offsets of
// its lines, so its versions are read with a seek, not a scan.

import { closeSync, fstatSync, fsyncSync, openSync, readSync, statSync, writeSync } from "node:fs";
import path from "node:path";
import { geumulDir } from "./objects.ts";
import { ID } from "./ref.ts";

export type Op = "add" | "version" | "tag" | "untag" | "rename" | "move" | "remove";

export interface AssetEvent {
  id: string;
  op: Op;
  at: string;
  /** "julia", or "agent:<name>". */
  by: string;
  path?: string;
  was?: string;
  v?: number;
  hash?: string;
  size?: number;
  /** Where a version came from: "disk" (the working file), or "v3" (a restore). */
  from?: string;
  note?: string;
  tag?: string;
}

export interface Version {
  v: number;
  hash: string;
  size: number;
  at: string;
  by: string;
  from?: string;
  note?: string;
}

export interface Asset {
  id: string;
  path: string;
  /** The newest version. */
  head: Version;
  /** How many versions it has had (v of the newest). */
  versions: number;
  tags: string[];
  removed: boolean;
  createdAt: string;
  updatedAt: string;
  updatedBy: string;
}

interface Entry {
  asset: Asset;
  tags: Set<string>;
  /** [offset, length] of each of this asset's lines, oldest first. */
  lines: [number, number][];
}

export { ID } from "./ref.ts";

export function logPath(root: string): string {
  return path.join(geumulDir(root), "assets.jsonl");
}

/** Lines as they're written: keys sorted, so a line reads the same however it was made. */
export function eventLine(e: AssetEvent): string {
  const sorted = Object.fromEntries(Object.entries(e).filter(([, v]) => v !== undefined).sort(([a], [b]) => a.localeCompare(b)));
  return JSON.stringify(sorted) + "\n";
}

const TAIL = 256;

export class AssetLog {
  readonly file: string;
  private entries = new Map<string, Entry>();
  private byPath = new Map<string, string>();
  private ino = -1;
  private offset = 0;
  private tail = Buffer.alloc(0);
  /** Lines that didn't parse or didn't fit, since the last full fold. */
  skipped = 0;
  /** How many full folds; for tests and the PR's timing. */
  folds = 0;
  /** Every hash a version names. */
  private readonly hashes = new Set<string>();
  /** The assets the last refresh changed; null when it folded afresh. */
  touched: Set<string> | null = new Set();

  readonly root: string;

  constructor(root: string) {
    this.root = root;
    this.file = logPath(root);
  }

  /**
   * Brings the fold up to date with the file. Returns whether anything
   * changed. Cheap when nothing did: one stat.
   */
  refresh(): boolean {
    this.touched = new Set();
    let st;
    try {
      st = statSync(this.file);
    } catch {
      // No log (yet, or any more).
      if (this.ino === -1 && this.offset === 0) return false;
      this.reset();
      return true;
    }
    if (st.ino !== this.ino || st.size < this.offset || !this.sameTail()) this.reset(st.ino);
    if (st.size === this.offset) return false;
    return this.readFrom(this.offset, st.size);
  }

  private reset(ino = -1) {
    this.entries.clear();
    this.byPath.clear();
    this.hashes.clear();
    this.touched = null;
    this.ino = ino;
    this.offset = 0;
    this.tail = Buffer.alloc(0);
    this.skipped = 0;
    if (ino !== -1) this.folds++;
  }

  /** Whether the bytes just before where we stopped are still the ones we read. */
  private sameTail(): boolean {
    if (!this.tail.length) return true;
    const fd = openSync(this.file, "r");
    try {
      const buf = Buffer.alloc(this.tail.length);
      readSync(fd, buf, 0, buf.length, this.offset - this.tail.length);
      return buf.equals(this.tail);
    } catch {
      return false;
    } finally {
      closeSync(fd);
    }
  }

  private readFrom(start: number, end: number): boolean {
    const fd = openSync(this.file, "r");
    let added: Buffer;
    try {
      added = Buffer.alloc(end - start);
      let got = 0;
      while (got < added.length) {
        const n = readSync(fd, added, got, added.length - got, start + got);
        if (!n) break;
        got += n;
      }
      added = added.subarray(0, got);
      this.ino = fstatSync(fd).ino;
    } finally {
      closeSync(fd);
    }
    // Whole lines only: a line still being written waits for the next read.
    const whole = added.subarray(0, added.lastIndexOf(0x0a) + 1);
    if (!whole.length) return false;
    let pos = 0;
    while (pos < whole.length) {
      const nl = whole.indexOf(0x0a, pos);
      const line = whole.subarray(pos, nl);
      this.apply(line, start + pos, nl + 1 - pos);
      pos = nl + 1;
    }
    this.offset = start + whole.length;
    const from = Math.max(0, whole.length - TAIL);
    this.tail = Buffer.concat([this.offset - start < TAIL ? this.tail : Buffer.alloc(0), whole.subarray(from)]).subarray(-TAIL);
    return true;
  }

  private apply(line: Buffer, offset: number, length: number) {
    if (!line.length) return;
    let e: AssetEvent;
    try {
      e = JSON.parse(line.toString("utf8")) as AssetEvent;
    } catch {
      this.skipped++;
      return;
    }
    if (!e || typeof e.id !== "string" || !ID.test(e.id) || typeof e.op !== "string") {
      this.skipped++;
      return;
    }
    const entry = this.entries.get(e.id);
    if (typeof e.hash === "string" && (e.op === "add" || e.op === "version")) this.hashes.add(e.hash);
    this.touched?.add(e.id);
    const at = typeof e.at === "string" ? e.at : "";
    const by = typeof e.by === "string" ? e.by : "";
    if (e.op === "add") {
      if (typeof e.path !== "string" || typeof e.hash !== "string" || typeof e.v !== "number") return void this.skipped++;
      const version: Version = { v: e.v, hash: e.hash, size: e.size ?? 0, at, by, ...(e.note ? { note: e.note } : {}), ...(e.from ? { from: e.from } : {}) };
      if (entry) {
        // Added again after a remove: the same asset, its versions counting on.
        if (entry.asset.path !== e.path) this.unindexPath(entry.asset);
        entry.asset = { ...entry.asset, path: e.path, head: version, versions: e.v, removed: false, updatedAt: at, updatedBy: by };
        entry.lines.push([offset, length]);
      } else {
        this.entries.set(e.id, {
          asset: { id: e.id, path: e.path, head: version, versions: e.v, tags: [], removed: false, createdAt: at, updatedAt: at, updatedBy: by },
          tags: new Set(),
          lines: [[offset, length]],
        });
      }
      this.byPath.set(e.path, e.id);
      return;
    }
    if (!entry) return void this.skipped++; // an event about an asset never added
    entry.lines.push([offset, length]);
    const a = entry.asset;
    switch (e.op) {
      case "version":
        if (typeof e.hash !== "string" || typeof e.v !== "number") return void this.skipped++;
        entry.asset = { ...a, head: { v: e.v, hash: e.hash, size: e.size ?? 0, at, by, ...(e.note ? { note: e.note } : {}), ...(e.from ? { from: e.from } : {}) }, versions: e.v, updatedAt: at, updatedBy: by };
        return;
      case "tag":
      case "untag":
        if (typeof e.tag !== "string") return void this.skipped++;
        if (e.op === "tag") entry.tags.add(e.tag);
        else entry.tags.delete(e.tag);
        entry.asset = { ...a, tags: [...entry.tags].sort(), updatedAt: at, updatedBy: by };
        return;
      case "rename":
      case "move":
        if (typeof e.path !== "string") return void this.skipped++;
        this.unindexPath(a);
        entry.asset = { ...a, path: e.path, updatedAt: at, updatedBy: by };
        if (!a.removed) this.byPath.set(e.path, e.id);
        return;
      case "remove":
        this.unindexPath(a);
        entry.asset = { ...a, removed: true, updatedAt: at, updatedBy: by };
        return;
      default:
        this.skipped++;
    }
  }

  private unindexPath(a: Asset) {
    if (this.byPath.get(a.path) === a.id) this.byPath.delete(a.path);
  }

  /**
   * Appends events as one write, then fsyncs, then reads them back into the
   * fold. The caller holds the assets lock and has refreshed, and has made
   * every object the events name durable first.
   */
  append(events: AssetEvent[]): void {
    if (!events.length) return;
    const text = events.map(eventLine).join("");
    const fd = openSync(this.file, "a");
    try {
      writeSync(fd, text);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    this.appends++;
    this.refresh();
  }

  /** How many appends this log has made; for the batch test. */
  appends = 0;

  /** Every asset, removed ones included. */
  all(): Asset[] {
    return [...this.entries.values()].map((e) => e.asset);
  }

  /** The assets in use (not removed). */
  list(): Asset[] {
    return this.all().filter((a) => !a.removed);
  }

  get(id: string): Asset | undefined {
    return this.entries.get(id)?.asset;
  }

  /** The asset at a path (from the project root, forward slashes), if one is tracked there. */
  atPath(rel: string): Asset | undefined {
    const id = this.byPath.get(rel);
    return id ? this.get(id) : undefined;
  }

  /** The newest asset, removed or not, that was ever at this path: a re-add continues its versions. */
  lastAtPath(rel: string): Asset | undefined {
    let found: Asset | undefined;
    for (const e of this.entries.values()) if (e.asset.path === rel && (!found || e.asset.updatedAt > found.updatedAt)) found = e.asset;
    return found;
  }

  /** An asset's events, oldest first, read by seeking to each line. */
  events(id: string): AssetEvent[] {
    const entry = this.entries.get(id);
    if (!entry) return [];
    const fd = openSync(this.file, "r");
    try {
      return entry.lines.map(([offset, length]) => {
        const buf = Buffer.alloc(length);
        readSync(fd, buf, 0, length, offset);
        return JSON.parse(buf.toString("utf8")) as AssetEvent;
      });
    } finally {
      closeSync(fd);
    }
  }

  /** Every version an asset has had, oldest first. */
  versions(id: string): Version[] {
    return this.events(id)
      .filter((e) => (e.op === "add" || e.op === "version") && typeof e.hash === "string")
      .map((e) => ({ v: e.v!, hash: e.hash!, size: e.size ?? 0, at: e.at, by: e.by, ...(e.from ? { from: e.from } : {}), ...(e.note ? { note: e.note } : {}) }));
  }

  /** Every hash any version of any asset names: what `gc` keeps, and all the server will serve. */
  referenced(): ReadonlySet<string> {
    return this.hashes;
  }

  /** The byte offset read up to: everything before it is folded. */
  get size(): number {
    return this.offset;
  }
}
