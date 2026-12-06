// Has an asset's working file changed since its newest version? Hashing every
// file on every look would be slow with thousands of GLBs, so each file's hash
// is kept against its stat key (mtime, size, inode), as git and Mycelium do. A
// file whose key still matches isn't read again. A different size is a change
// without reading at all. A key taken within 2 s of the file's mtime is
// "racy" (the file could change again in the same mtime tick) and isn't kept,
// so it is hashed again next time.
//
// The cache is derived: .geumul/stat-cache.json, rebuilt by hashing if lost.

import { renameSync, rmSync, statSync, writeFileSync, readFileSync, type Stats } from "node:fs";
import path from "node:path";
import { hashFile, geumulDir } from "./objects.ts";
import type { Asset } from "./log.ts";

export type DiskStatus = "ok" | "changed" | "missing";

export const RACY_MS = 2000;

interface Key {
  m: number;
  s: number;
  i: number;
  h: string;
}

const keyOf = (st: Stats) => ({ m: st.mtimeMs, s: st.size, i: st.ino });

export class DiskState {
  private readonly file: string;
  private readonly root: string;
  private cache: Record<string, Key> | undefined;
  private dirty = false;
  /** How many files were read to hash them; for tests. */
  hashed = 0;

  constructor(root: string) {
    this.root = root;
    this.file = path.join(geumulDir(root), "stat-cache.json");
  }

  private entries(): Record<string, Key> {
    if (!this.cache) {
      try {
        const parsed = JSON.parse(readFileSync(this.file, "utf8")) as { files?: Record<string, Key> };
        this.cache = parsed.files && typeof parsed.files === "object" ? parsed.files : {};
      } catch {
        this.cache = {};
      }
    }
    return this.cache;
  }

  /** Notes a file's hash against its stat now, unless the stat is racy. */
  remember(rel: string, st: Stats, hash: string, now = Date.now()): void {
    const entries = this.entries();
    if (now - st.mtimeMs < RACY_MS) {
      if (entries[rel]) {
        delete entries[rel];
        this.dirty = true;
      }
      return;
    }
    entries[rel] = { ...keyOf(st), h: hash };
    this.dirty = true;
  }

  forget(rel: string): void {
    if (this.entries()[rel]) {
      delete this.entries()[rel];
      this.dirty = true;
    }
  }

  /** The working file's hash, from the cache when its stat key still matches. Null when it's gone. */
  async hashOf(rel: string): Promise<{ hash: string; size: number } | null> {
    const abs = path.join(this.root, ...rel.split("/"));
    let st: Stats;
    try {
      st = statSync(abs);
      if (!st.isFile()) return null;
    } catch {
      return null;
    }
    const k = this.entries()[rel];
    if (k && k.m === st.mtimeMs && k.s === st.size && k.i === st.ino) return { hash: k.h, size: st.size };
    this.hashed++;
    const got = await hashFile(abs);
    // Only if it didn't change while it was read.
    const after = statSync(abs, { throwIfNoEntry: false });
    if (after && after.mtimeMs === st.mtimeMs && after.size === got.size) this.remember(rel, st, got.hash);
    return got;
  }

  /** ok, changed (the bytes differ from the newest version), or missing. */
  async status(a: Asset): Promise<{ status: DiskStatus; hash?: string }> {
    const abs = path.join(this.root, ...a.path.split("/"));
    let st: Stats;
    try {
      st = statSync(abs);
      if (!st.isFile()) return { status: "missing" };
    } catch {
      return { status: "missing" };
    }
    // A different size is a different file; no need to read it.
    if (st.size !== a.head.size) return { status: "changed" };
    const got = await this.hashOf(a.path);
    if (!got) return { status: "missing" };
    return { status: got.hash === a.head.hash ? "ok" : "changed", hash: got.hash };
  }

  /** Statuses for many assets, hashing at most `width` files at once. */
  async statuses(assets: Asset[], width = 8): Promise<Map<string, DiskStatus>> {
    const out = new Map<string, DiskStatus>();
    let next = 0;
    const worker = async () => {
      while (next < assets.length) {
        const a = assets[next++];
        out.set(a.id, (await this.status(a)).status);
      }
    };
    await Promise.all(Array.from({ length: Math.min(width, assets.length) }, worker));
    this.save();
    return out;
  }

  /** Writes the cache if it changed. Derived data: a failure here costs only re-hashing. */
  save(): void {
    if (!this.dirty || !this.cache) return;
    const tmp = `${this.file}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`;
    try {
      writeFileSync(tmp, JSON.stringify({ files: this.cache }));
      renameSync(tmp, this.file);
      this.dirty = false;
    } catch {
      rmSync(tmp, { force: true });
    }
  }
}
