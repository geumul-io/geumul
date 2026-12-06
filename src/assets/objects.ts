// Content-addressed bytes: every version of every asset, stored once, by its
// sha256, at .geumul/objects/<h[0:2]>/<h>.
//
// An object is written before any log line names it: streamed (hashed on the
// way) into a randomly named .part file, fsynced, then linked into place only
// if no object of that hash is there yet (link fails on an existing name, so
// two writers can't clobber each other, and a duplicate costs nothing). So a
// crash leaves at worst an object no line points to, which `geumul gc` sweeps,
// and never a line pointing at nothing.

import { createHash, randomBytes } from "node:crypto";
import { createReadStream, existsSync, fsyncSync, linkSync, mkdirSync, openSync, closeSync, readdirSync, rmSync, statSync } from "node:fs";
import { open } from "node:fs/promises";
import path from "node:path";

export const HASH = /^[0-9a-f]{64}$/;

export function geumulDir(root: string): string {
  return path.join(root, ".geumul");
}

export function objectsDir(root: string): string {
  return path.join(geumulDir(root), "objects");
}

export function objectPath(root: string, hash: string): string {
  if (!HASH.test(hash)) throw new Error(`not an object hash: ${hash}`);
  return path.join(objectsDir(root), hash.slice(0, 2), hash);
}

export function hasObject(root: string, hash: string): boolean {
  return HASH.test(hash) && existsSync(objectPath(root, hash));
}

/** sha256 and size of a file, read as a stream (a GLB can be hundreds of MB). */
export async function hashFile(file: string): Promise<{ hash: string; size: number }> {
  const h = createHash("sha256");
  let size = 0;
  for await (const chunk of createReadStream(file, { highWaterMark: 1 << 20 })) {
    h.update(chunk as Buffer);
    size += (chunk as Buffer).length;
  }
  return { hash: h.digest("hex"), size };
}

function fsyncDir(dir: string): void {
  // Makes the new name durable. Not every platform allows it; it's a bonus there.
  try {
    const fd = openSync(dir, "r");
    try {
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
  } catch {
    // Windows, or a filesystem that won't
  }
}

/**
 * Copies a file into the object store in one pass, hashing as it goes.
 * Resolves once the object is durable. `created` is false when an object of
 * that hash was already there (the copy is then dropped).
 */
export async function storeObject(root: string, file: string): Promise<{ hash: string; size: number; created: boolean }> {
  const dir = objectsDir(root);
  mkdirSync(dir, { recursive: true });
  const part = path.join(dir, `.${randomBytes(8).toString("hex")}.part`);
  const h = createHash("sha256");
  let size = 0;
  const out = await open(part, "wx");
  try {
    try {
      for await (const chunk of createReadStream(file, { highWaterMark: 1 << 20 })) {
        h.update(chunk as Buffer);
        size += (chunk as Buffer).length;
        await out.write(chunk as Buffer);
      }
      await out.sync();
    } finally {
      await out.close();
    }
    const hash = h.digest("hex");
    const dest = objectPath(root, hash);
    mkdirSync(path.dirname(dest), { recursive: true });
    let created = true;
    try {
      linkSync(part, dest);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
      created = false;
    }
    if (created) fsyncDir(path.dirname(dest));
    return { hash, size, created };
  } finally {
    rmSync(part, { force: true });
  }
}

/** Every object on disk, by hash. */
export function listObjects(root: string): string[] {
  const hashes: string[] = [];
  let fans: string[];
  try {
    fans = readdirSync(objectsDir(root));
  } catch {
    return [];
  }
  for (const fan of fans) {
    if (!/^[0-9a-f]{2}$/.test(fan)) continue;
    for (const name of readdirSync(path.join(objectsDir(root), fan))) if (HASH.test(name) && name.startsWith(fan)) hashes.push(name);
  }
  return hashes;
}

/**
 * Removes objects no version names, and .part files left by a crash (older
 * than an hour, so a write in flight elsewhere is never touched). The caller
 * holds the assets lock, so no write of this process family is mid-way.
 */
export function sweep(root: string, referenced: Set<string>, { dryRun = false, now = Date.now() } = {}): { removed: string[]; bytes: number; parts: number } {
  const removed: string[] = [];
  let bytes = 0;
  for (const hash of listObjects(root)) {
    if (referenced.has(hash)) continue;
    const file = objectPath(root, hash);
    bytes += statSync(file).size;
    removed.push(hash);
    if (!dryRun) rmSync(file, { force: true });
  }
  let parts = 0;
  try {
    for (const name of readdirSync(objectsDir(root))) {
      if (!name.endsWith(".part")) continue;
      const file = path.join(objectsDir(root), name);
      if (now - statSync(file).mtimeMs < 3_600_000) continue;
      parts++;
      if (!dryRun) rmSync(file, { force: true });
    }
  } catch {
    // no objects folder
  }
  return { removed, bytes, parts };
}
