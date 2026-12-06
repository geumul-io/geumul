// Data made from an object's bytes, cached by hash and never the truth:
// delete .geumul/stats/ or .geumul/thumbs/ and it all comes back.
//
//   .geumul/stats/<hash>.json    a model's size, triangles and so on, read as `geumul inspect` reads it
//   .geumul/thumbs/<hash>.r<n>.webp   a picture of it, from the render engine (see the server), made when first asked for
//   .geumul/thumbs/<hash>.strip.r<n>.webp   an animated model's hover strip: one clip's frames, left to right, the same way

import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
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

/**
 * Bumped when thumbnails are drawn differently, so ones already made are made
 * again (2: an animated model's still is its strip's first frame; 3: a
 * strip starts at the pose a still should show). Strips carry it too. The list
 * API puts it in the URL too, since browsers keep a thumbnail for good.
 */
export const THUMB_REV = 3;

export function thumbPath(root: string, hash: string): string {
  return path.join(geumulDir(root), "thumbs", `${hash}.r${THUMB_REV}.webp`);
}

/** A model version's hover strip: one clip, frame by frame, left to right. */
export function stripPath(root: string, hash: string): string {
  return path.join(geumulDir(root), "thumbs", `${hash}.strip.r${THUMB_REV}.webp`);
}

/**
 * The clip a strip shows: the first that isn't a rest pose (an idle loop
 * shows little on a small card), else the first.
 */
export function stripClip<C extends { name: string }>(clips: C[]): C | undefined {
  return clips.find((c) => !/^(idle|rest|t-?pose|bind)/i.test(c.name)) ?? clips[0];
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

/** Whether a version's stats are cached: one stat, cheap enough for thousands at start-up. (An older format is read again when asked for.) */
export function hasStats(root: string, hash: string): boolean {
  return existsSync(statsPath(root, hash));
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
