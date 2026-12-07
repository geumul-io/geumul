// A shot's tracks, played: the scene at a moment. geumul-cli's scene/shots.py
// is the same, held to the same cases (schema/shots.json), so the studio, the
// CLI and a render agree on every frame.
//
// Numbers, vectors (each part on its own) and colors (in linear light) move on
// one smooth curve through all of a track's keys: a cubic that never overshoots
// (Fritsch–Carlson), so an intensity never dips below 0 and a fov stays in its
// range. It eases out of the first key and into the last, and goes through the
// ones between without stopping when the move carries on past them. Anything
// else (true/false, a material's name) holds until the next key. Before the
// first key and after the last, a track holds that key's value. A rotation is
// plain numbers: from 350 to 10 turns the long way, and 0 to 360 is a full turn.

import { parsePath, setAt } from "./paths.ts";
import type { Key, Scene, Shot } from "./types.ts";

const HEX = /^#[0-9a-f]{6}$/;

/** The slope the curve passes key k at: flat at the ends and where the keys turn back. */
function tangent(ts: number[], ys: number[], k: number): number {
  if (k === 0 || k === ts.length - 1) return 0;
  const h0 = ts[k] - ts[k - 1];
  const h1 = ts[k + 1] - ts[k];
  const d0 = (ys[k] - ys[k - 1]) / h0;
  const d1 = (ys[k + 1] - ys[k]) / h1;
  if (d0 * d1 <= 0) return 0;
  return (3 * (h0 + h1)) / ((2 * h1 + h0) / d0 + (h1 + 2 * h0) / d1);
}

/** One number's curve through its keys, at t. */
export function curve(ts: number[], ys: number[], t: number): number {
  const n = ts.length;
  if (n === 1 || t <= ts[0]) return ys[0];
  if (t >= ts[n - 1]) return ys[n - 1];
  let i = 0;
  while (t >= ts[i + 1]) i++;
  const h = ts[i + 1] - ts[i];
  const s = (t - ts[i]) / h;
  const s2 = s * s;
  const s3 = s2 * s;
  return (2 * s3 - 3 * s2 + 1) * ys[i] + (s3 - 2 * s2 + s) * h * tangent(ts, ys, i) + (-2 * s3 + 3 * s2) * ys[i + 1] + (s3 - s2) * h * tangent(ts, ys, i + 1);
}

const toLinear = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const toSrgb = (l: number) => (l <= 0.0031308 ? 12.92 * l : 1.055 * l ** (1 / 2.4) - 0.055);
const channels = (hex: string) => [1, 3, 5].map((i) => toLinear(parseInt(hex.slice(i, i + 2), 16) / 255));
const byte = (l: number) => Math.floor(Math.min(1, Math.max(0, toSrgb(l))) * 255 + 0.5);
const hex = (ls: number[]) => `#${ls.map((l) => byte(l).toString(16).padStart(2, "0")).join("")}`;

const isNumber = (v: unknown): v is number => typeof v === "number";
const isVector = (v: unknown, n: number): v is number[] => Array.isArray(v) && v.length === n && v.every(isNumber);

/** A track's value at t. */
export function valueAt(keys: Key[], t: number): unknown {
  const ts = keys.map((k) => k.t);
  const vs = keys.map((k) => k.value);
  if (vs.every(isNumber)) return curve(ts, vs, t);
  const n = Array.isArray(vs[0]) ? vs[0].length : -1;
  if (vs.every((v) => isVector(v, n))) return (vs[0] as number[]).map((_, j) => curve(ts, vs.map((v) => (v as number[])[j]), t));
  if (vs.every((v) => typeof v === "string" && HEX.test(v))) {
    const cs = vs.map((v) => channels(v as string));
    return hex([0, 1, 2].map((j) => curve(ts, cs.map((c) => c[j]), t)));
  }
  let at = 0;
  while (at + 1 < keys.length && keys[at + 1].t <= t) at++;
  return vs[at];
}

/** The scene at t seconds into one of its shots: each track's value written in, the rest as the scene has it. */
export function sceneAt(scene: Scene, shot: string, t: number): Scene {
  const s: Shot | undefined = Object.hasOwn(scene.shots, shot) ? scene.shots[shot] : undefined;
  if (!s) throw new Error(`the scene has no shot named "${shot}"`);
  let out = scene;
  for (const [path, keys] of Object.entries(s.tracks)) if (keys.length) out = setAt(out, parsePath(path), valueAt(keys, t));
  return out;
}
