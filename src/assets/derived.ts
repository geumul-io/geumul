// Data made from an object's bytes, cached by hash and never the truth:
// delete .geumul/stats/ or .geumul/thumbs/ and it all comes back.
//
//   .geumul/stats/<hash>.json    a model's size, triangles and so on, read as `geumul inspect` reads it
//   .geumul/thumbs/<hash>.webp   a picture of it, from the render engine (see the server), made when first asked for

import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { readGltf, type GltfClip } from "../scene/gltf.ts";
import { geumulDir, hasObject, objectPath } from "./objects.ts";

export interface ModelStats {
  /** Animation clips, empty for a static model. */
  clips: GltfClip[];
  triangles: number;
  vertices: number;
  /** Width, height, depth in metres. */
  size: [number, number, number];
  materials: number;
  textures: number;
}

export const MODEL = /\.(glb|gltf)$/i;

/** Bumped when ModelStats gains a field, so cached stats are read again. */
const STATS_VERSION = 2;

export function statsPath(root: string, hash: string): string {
  return path.join(geumulDir(root), "stats", `${hash}.json`);
}

export function thumbPath(root: string, hash: string): string {
  return path.join(geumulDir(root), "thumbs", `${hash}.webp`);
}

/** Writes a derived file whole, so a reader never sees half of one. */
export function writeDerived(file: string, data: string | Buffer): void {
  mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`;
  try {
    writeFileSync(tmp, data);
    renameSync(tmp, file);
  } catch (e) {
    rmSync(tmp, { force: true });
    throw e;
  }
}

/**
 * A model version's stats, from the cache or read now and cached. Null for a
 * file that isn't a model, one whose bytes aren't here, or one that won't read
 * (that's cached too, so it isn't tried again).
 */
export function modelStats(root: string, hash: string, rel: string): ModelStats | null {
  if (!MODEL.test(rel)) return null;
  const file = statsPath(root, hash);
  try {
    const cached = JSON.parse(readFileSync(file, "utf8")) as { v?: number; stats: ModelStats | null };
    // Made by an older geumul (no clips): read again.
    if (cached.v === STATS_VERSION) return cached.stats;
  } catch {
    // not made yet
  }
  if (!hasObject(root, hash)) return null;
  let stats: ModelStats | null = null;
  try {
    const g = readGltf(objectPath(root, hash));
    stats = {
      triangles: g.triangles,
      vertices: g.vertices,
      size: [0, 1, 2].map((i) => +(g.max[i] - g.min[i]).toFixed(6)) as [number, number, number],
      materials: g.materials.length,
      textures: g.textures.length,
      clips: g.clips,
    };
  } catch {
    // a .gltf whose buffers are separate files, or a broken file
  }
  try {
    writeDerived(file, JSON.stringify({ v: STATS_VERSION, stats }) + "\n");
  } catch {
    // a cache: not having it costs a re-read
  }
  return stats;
}
