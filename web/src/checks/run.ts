// `geumul test`'s checks that need the scene's shapes, run on the studio's own
// scene in the render page. They return what they found, in meters and world
// space; the server words it (geumul/scene/checks.py), next to the checks it
// runs itself (sizes), so `geumul test` and the render's strip say the same.

import * as THREE from "three";
import type { Scene } from "@/scene/types.ts";
import type { SceneView } from "@/studio/scene-view";
import { floorGap, OVERLAP_TOLERANCE, type Push, Shapes, TOUCH_TOLERANCE, type Vec3 } from "./shapes.ts";

export interface FoundFloating {
  id: string;
  /** How high its bottom is above the floor, meters. */
  height: number;
  at: Vec3;
}

export interface FoundOverlap {
  a: string;
  b: string;
  /** How far they pass into each other, meters: how deep the deepest point of one is inside the other. */
  depth: number;
  at: Vec3;
  /** The smallest move that separates them: what to act on. */
  push: Push;
}

/** A check the scene declares that needs shapes, as the server sends it: ids picked, lengths in meters. */
export type DeclaredJob =
  | { name: string; kind: "gap"; a: string[]; b: string[]; min: number }
  | { name: string; kind: "faces"; ids: string[]; toward: string[]; within: number; fronts: Record<string, string> }
  | { name: string; kind: "sees"; target: string[]; from: string[]; eye: number; min: number };

/** What a declared check found, raw; the server words it. */
export type DeclaredFound =
  | { narrowest: number | null; a?: string; b?: string; at?: Vec3; ms: number }
  | { found: { id: string; off: number; at: Vec3 }[]; ms: number }
  | { found: { id: string; seen: number; blockedBy: string[]; at: Vec3 }[]; ms: number };

export interface ChecksFound {
  floating: { found: FoundFloating[]; ms: number };
  overlapping: { found: FoundOverlap[]; ms: number };
  /** Each declared check's finds, by its name. */
  declared: Record<string, DeclaredFound>;
  /** Objects with no shape to check (nothing loaded, or nothing shown). */
  shapeless: string[];
  tolerance: { overlap: number; touch: number };
}

export interface ChecksOptions {
  /** Objects that hang on purpose (a ceiling lamp): not floating. */
  hangs?: string[];
  /** The scene's own checks that need shapes. */
  declared?: DeclaredJob[];
}

const AXES: Record<string, THREE.Vector3> = {
  "+x": new THREE.Vector3(1, 0, 0),
  "-x": new THREE.Vector3(-1, 0, 0),
  "+y": new THREE.Vector3(0, 1, 0),
  "-y": new THREE.Vector3(0, -1, 0),
  "+z": new THREE.Vector3(0, 0, 1),
  "-z": new THREE.Vector3(0, 0, -1),
};
/** How many points on what's looked at each seat tries to see. */
const SIGHT_POINTS = 48;

function centerOf(shapes: Shapes, ids: string[]): THREE.Vector3 {
  const box = new THREE.Box3();
  for (const id of ids) {
    const p = shapes.get(id);
    if (p) box.union(p.box);
  }
  return box.getCenter(new THREE.Vector3());
}

/** The narrowest space on the floor between a thing in `a` and a thing in `b` (not itself). */
function gap(shapes: Shapes, job: Extract<DeclaredJob, { kind: "gap" }>): DeclaredFound {
  let best: { narrowest: number; a: string; b: string; at: Vec3 } | null = null;
  const prints = new Map<string, THREE.Vector2[]>();
  const print = (id: string) => prints.get(id) ?? prints.set(id, shapes.footprintOf(id)).get(id)!;
  const has = (id: string) => shapes.get(id) !== undefined;
  for (const a of job.a.filter(has)) {
    for (const b of job.b.filter(has)) {
      if (a === b || (job.a === job.b && a > b)) continue;
      const d = floorGap(print(a), print(b));
      if (!best || d < best.narrowest) {
        const c = centerOf(shapes, [a, b]);
        best = { narrowest: d, a, b, at: [c.x, 0, c.z] };
      }
    }
  }
  return best ? { ...best, ms: 0 } : { narrowest: null, ms: 0 };
}

/** How far off each thing's front points from the target, on the floor, in degrees. */
function faces(shapes: Shapes, job: Extract<DeclaredJob, { kind: "faces" }>): DeclaredFound {
  const target = centerOf(shapes, job.toward);
  const found: { id: string; off: number; at: Vec3 }[] = [];
  for (const id of job.ids) {
    const p = shapes.get(id);
    if (!p) continue;
    const front = (AXES[job.fronts[id]] ?? AXES["+z"]).clone().transformDirection(p.matrix);
    const at = p.box.getCenter(new THREE.Vector3());
    const want = new THREE.Vector2(target.x - at.x, target.z - at.z);
    const have = new THREE.Vector2(front.x, front.z);
    const off = want.lengthSq() < 1e-12 || have.lengthSq() < 1e-12 ? 0 : THREE.MathUtils.radToDeg(Math.abs(Math.atan2(have.x * want.y - have.y * want.x, have.dot(want))));
    found.push({ id, off, at: at.toArray() as Vec3 });
  }
  return { found, ms: 0 };
}

/** How much of the target each seat sees from eye height: lines to points on it, seen when the target is the first thing they meet. */
function sees(shapes: Shapes, job: Extract<DeclaredJob, { kind: "sees" }>): DeclaredFound {
  const targets = new Set(job.target);
  const points = job.target.filter((id) => shapes.get(id)).flatMap((id) => shapes.pointsOn(id, Math.ceil(SIGHT_POINTS / job.target.length)));
  const found: { id: string; seen: number; blockedBy: string[]; at: Vec3 }[] = [];
  for (const id of job.from) {
    const p = shapes.get(id);
    if (!p || points.length === 0) continue;
    const c = p.box.getCenter(new THREE.Vector3());
    const eye = new THREE.Vector3(c.x, p.box.min.y + job.eye, c.z);
    let seen = 0;
    const blockers = new Map<string, number>();
    for (const point of points) {
      // a little past the point, so the target itself is met
      const past = point.clone().add(point.clone().sub(eye).setLength(0.01));
      const first = shapes.inTheWay(eye, past, new Set([id]));
      if (first === null || targets.has(first.id)) seen++;
      else blockers.set(first.id, (blockers.get(first.id) ?? 0) + 1);
    }
    found.push({
      id,
      seen: seen / points.length,
      blockedBy: [...blockers.entries()].sort((x, y) => y[1] - x[1]).map(([b]) => b),
      at: eye.toArray() as Vec3,
    });
  }
  return { found, ms: 0 };
}

export function runChecks(view: SceneView, scene: Scene, options: ChecksOptions = {}): ChecksFound {
  const shapes = Shapes.of(view, scene);
  const have = new Set(shapes.ids());
  const shapeless = Object.entries(scene.objects)
    .filter(([id, o]) => o.visible && !have.has(id))
    .map(([id]) => id);
  let t = performance.now();
  const overlapping = shapes.overlapping();
  const overlapMs = performance.now() - t;
  t = performance.now();
  const floating = shapes.floating(new Set(options.hangs ?? []));
  const floatMs = performance.now() - t;
  const declared: Record<string, DeclaredFound> = {};
  for (const job of options.declared ?? []) {
    t = performance.now();
    const found = job.kind === "gap" ? gap(shapes, job) : job.kind === "faces" ? faces(shapes, job) : sees(shapes, job);
    declared[job.name] = { ...found, ms: Math.round(performance.now() - t) };
  }
  return {
    declared,
    floating: { found: floating, ms: Math.round(floatMs) },
    overlapping: { found: overlapping, ms: Math.round(overlapMs) },
    shapeless,
    tolerance: { overlap: OVERLAP_TOLERANCE, touch: TOUCH_TOLERANCE },
  };
}


/** `geumul measure`: what each thing is in the world, and how close two sets come. */
export interface MeasureFound {
  /** Each thing with a shape: its box in the world, and which way its front points there. */
  things: Record<string, { min: Vec3; max: Vec3; front: Vec3 }>;
  /** The closest pair between `a` and `b`, on their real shapes; null with nothing to pair. */
  closest: { a: string; b: string; distance: number; onA: Vec3; onB: Vec3 } | null;
  shapeless: string[];
  ms: number;
}

/** How far apart two boxes are, 0 when they meet: never more than their shapes are. */
function boxGap(a: THREE.Box3, b: THREE.Box3): number {
  const along = (k: "x" | "y" | "z") => Math.max(0, a.min[k] - b.max[k], b.min[k] - a.max[k]);
  return Math.hypot(along("x"), along("y"), along("z"));
}

export function measure(view: SceneView, scene: Scene, a: string[], b: string[], fronts: Record<string, string> = {}): MeasureFound {
  const t = performance.now();
  const shapes = Shapes.of(view, scene);
  const things: MeasureFound["things"] = {};
  const shapeless: string[] = [];
  for (const id of new Set([...a, ...b])) {
    const p = shapes.get(id);
    if (!p) {
      shapeless.push(id);
      continue;
    }
    const front = (AXES[fronts[id]] ?? AXES["+z"]).clone().transformDirection(p.matrix);
    things[id] = { min: p.box.min.toArray() as Vec3, max: p.box.max.toArray() as Vec3, front: front.toArray() as Vec3 };
  }
  let closest: MeasureFound["closest"] = null;
  for (const x of a) {
    const pa = shapes.get(x);
    if (!pa) continue;
    for (const y of b) {
      const pb = shapes.get(y);
      if (!pb || x === y) continue;
      // two shapes are no closer than their boxes: skip a pair that can't beat the best
      if (closest && boxGap(pa.box, pb.box) > closest.distance) continue;
      const c = shapes.closest(pa, pb);
      if (!closest || c.distance < closest.distance) closest = { a: x, b: y, ...c };
    }
  }
  return { things, closest, shapeless, ms: Math.round(performance.now() - t) };
}
