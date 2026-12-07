// A scene driven from a feed: poses over time from a running process, laid
// over the scene's own positions without changing its file (#111). The
// studio shows the live pose and replays a recorded run; the render page
// draws a run at a time (`geumul render <scene> --at 12.5`). Both work out a
// pose with poseAt here, so a render matches the viewport.
//
// A frame is what `geumul feed` reads, one per line:
//   {"t": 12.5, "objects": {"robot": {"at": [1.2, 0, 0.4], "rot": [0, 90, 0]}}}
// `at` is in the scene's units; `rot` is degrees XYZ (as the scene's
// `rotate`) or a quaternion [x, y, z, w]. Both are in the scene's own frame
// (Y-up), with no conversion. geumul-cli's feeds.py checks frames as they come in.

import * as THREE from "three";
import { LENGTH_UNITS, isLengthUnit } from "./units.ts";

export type Vec3 = [number, number, number];

/** One object's place in a frame: any of `at`, `rot` and a robot's `joints`. */
export interface FeedPlace {
  at?: Vec3;
  /** Degrees XYZ, or a quaternion [x, y, z, w]. */
  rot?: Vec3 | [number, number, number, number];
  /** A robot's joints, as the server records them: degrees, or the scene's units for one that slides. */
  joints?: Record<string, number>;
}

export interface FeedFrame {
  /** Seconds, on the feed's own clock. */
  t: number;
  objects: Record<string, FeedPlace>;
}

/** Where an object is at a time, in metres and as a rotation; either may be absent (the scene's own stays). */
export interface Placed {
  at?: THREE.Vector3;
  rot?: THREE.Quaternion;
  /** Joint values as the scene writes them (degrees, or its units), over the scene's own. */
  joints?: Record<string, number>;
}

export type Pose = Record<string, Placed>;

const DEG = Math.PI / 180;

/** A feed's `rot` as a quaternion: degrees XYZ (the scene's `rotate`) or [x, y, z, w]. */
export function quaternionOf(rot: NonNullable<FeedPlace["rot"]>): THREE.Quaternion {
  if (rot.length === 4) return new THREE.Quaternion(rot[0], rot[1], rot[2], rot[3]).normalize();
  return new THREE.Quaternion().setFromEuler(new THREE.Euler(rot[0] * DEG, rot[1] * DEG, rot[2] * DEG, "XYZ"));
}

interface Sample<T> {
  t: number;
  value: T;
}

/** Each object's samples of `at` and of `rot`, in time order, for a run's frames. Build once per run; poseAt reads it. */
export interface Tracks {
  at: Map<string, Sample<THREE.Vector3>[]>;
  rot: Map<string, Sample<THREE.Quaternion>[]>;
  /** Each object's joints, each its own samples. */
  joints: Map<string, Map<string, Sample<number>[]>>;
  /** The first and last t. */
  span: [number, number];
}

/** A run's frames as tracks. `units` is the scene's, which `at` is given in. */
export function tracks(frames: FeedFrame[], units: string): Tracks {
  const scale = isLengthUnit(units) ? LENGTH_UNITS[units] : 1;
  const at = new Map<string, Sample<THREE.Vector3>[]>();
  const rot = new Map<string, Sample<THREE.Quaternion>[]>();
  const joints = new Map<string, Map<string, Sample<number>[]>>();
  const push = <T>(m: Map<string, Sample<T>[]>, name: string, s: Sample<T>) => {
    const list = m.get(name) ?? [];
    list.push(s);
    m.set(name, list);
  };
  const sorted = [...frames].sort((a, b) => a.t - b.t);
  for (const f of sorted) {
    for (const [name, p] of Object.entries(f.objects)) {
      if (p.at) push(at, name, { t: f.t, value: new THREE.Vector3(...p.at).multiplyScalar(scale) });
      if (p.rot) push(rot, name, { t: f.t, value: quaternionOf(p.rot) });
      for (const [joint, v] of Object.entries(p.joints ?? {})) {
        if (!joints.has(name)) joints.set(name, new Map());
        push(joints.get(name)!, joint, { t: f.t, value: v });
      }
    }
  }
  return { at, rot, joints, span: sorted.length ? [sorted[0].t, sorted[sorted.length - 1].t] : [0, 0] };
}

/** The index of the last sample at or before t; -1 when t is before them all. */
function before<T>(list: Sample<T>[], t: number): number {
  let lo = 0;
  let hi = list.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (list[mid].t <= t) {
      found = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return found;
}

function sampleAt<T>(list: Sample<T>[], t: number, mix: (a: T, b: T, k: number) => T): T {
  const i = before(list, t);
  if (i < 0) return list[0].value; // before its first sample: hold it
  if (i === list.length - 1) return list[i].value; // after its last: hold it
  const a = list[i];
  const b = list[i + 1];
  const k = b.t === a.t ? 1 : (t - a.t) / (b.t - a.t);
  return mix(a.value, b.value, k);
}

/**
 * Every object's place at time t: moving straight between the samples
 * around t, and turning the shortest way, holding before its first sample
 * and after its last. The studio and the render page both use this.
 */
export function poseAt(tr: Tracks, t: number): Pose {
  const pose: Pose = {};
  for (const [name, list] of tr.at) (pose[name] ??= {}).at = sampleAt(list, t, (a, b, k) => a.clone().lerp(b, k));
  for (const [name, list] of tr.rot) (pose[name] ??= {}).rot = sampleAt(list, t, (a, b, k) => a.clone().slerp(b, k));
  for (const [name, byJoint] of tr.joints) {
    const js: Record<string, number> = {};
    for (const [joint, list] of byJoint) js[joint] = sampleAt(list, t, (a, b, k) => a + (b - a) * k);
    (pose[name] ??= {}).joints = js;
  }
  return pose;
}

/** The pose a single frame gives (the live feed's newest), in metres. */
export function poseOf(frame: Pick<FeedFrame, "objects">, units: string): Pose {
  return poseAt(tracks([{ t: 0, ...frame }], units), 0);
}
