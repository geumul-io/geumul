// Each object's shape as the studio built it, ready to ask what touches what
// (`geumul test`'s floating and overlapping, and `fits` for placing things in
// a layout): one module, so a layout that fits is a scene that passes.
//
// An object's meshes are merged into one geometry in its own space, with a
// three-mesh-bvh index over it. Objects made from the same model share it, so
// 120 chairs index one chair. Trying the object somewhere else is a matrix,
// not a new index.
//
// Lengths are meters, in world space, as the studio's scene is.

import * as THREE from "three";
import { MeshBVH } from "three-mesh-bvh";
import { ConvexHull } from "three/addons/math/ConvexHull.js";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import type { Scene } from "@/scene/types.ts";
import type { SceneView } from "@/studio/scene-view";

/** Two shapes this far into each other or less are touching, not overlapping. */
export const OVERLAP_TOLERANCE = 0.005;
/** Two shapes this close or closer touch; a bottom this near the floor stands on it. */
export const TOUCH_TOLERANCE = 0.01;
/** How many points of a shape are tried against another for how far it passes in. */
const MAX_POINTS = 6000;
/** A shape's faces are sampled this finely, as a part of its size: a big face gets points across it, not only at its corners. */
const SAMPLES_ACROSS = 24;

export type Vec3 = [number, number, number];

/** The smallest move that separates two things' boxes: along which axis, by how much (meters). For a shape that isn't boxy it's the most that's needed, never less, so moving by it always clears them. */
export interface Push {
  axis: "x" | "y" | "z";
  by: number;
}

/** The smallest of the boxes' overlaps along x, y and z. */
export function pushApart(a: THREE.Box3, b: THREE.Box3): Push {
  const along = (k: "x" | "y" | "z") => Math.min(a.max[k], b.max[k]) - Math.max(a.min[k], b.min[k]);
  const axes = (["x", "y", "z"] as const).map((k) => ({ axis: k, by: Math.max(0, along(k)) }));
  return axes.reduce((best, x) => (x.by < best.by ? x : best));
}

/** What one object's shape is, wherever it stands. */
interface Core {
  geometry: THREE.BufferGeometry;
  bvh: MeshBVH;
  /** Its box, in its own space. */
  box: THREE.Box3;
  /** Points on it, in its own space: its corners, and points spread across each face. */
  points: Float32Array;
  /** The corners of its convex hull, in its own space: a turned object's box is measured by these, so it's what it reaches, not its own box turned with it. Made the first time a turned object needs them (`worldBox`), then kept: a model nothing turns never pays for it. */
  hull?: Float32Array;
}

/** An object's box in the world, where `matrix` puts it: what its shape reaches, from its hull's corners. */
export function worldBox(core: Core, matrix: THREE.Matrix4): THREE.Box3 {
  // unturned, or turned by quarter turns: its own box carried over is exactly that
  const e = matrix.elements;
  const quarter = [0, 1, 2].every((r) => [e[r], e[4 + r], e[8 + r]].filter((v) => Math.abs(v) > 1e-9).length <= 1);
  if (quarter) return core.box.clone().applyMatrix4(matrix);
  const box = new THREE.Box3();
  core.hull ??= hullOf(core.geometry.attributes.position.array);
  const h = core.hull;
  for (let i = 0; i < h.length; i += 3) box.expandByPoint(tmp.set(h[i], h[i + 1], h[i + 2]).applyMatrix4(matrix));
  return box;
}

/** The corners of the convex hull of a geometry's points; where it has none (a flat shape), every point, each once. */
function hullOf(pos: ArrayLike<number>): Float32Array {
  const points: THREE.Vector3[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < pos.length; i += 3) {
    const key = `${pos[i]},${pos[i + 1]},${pos[i + 2]}`;
    if (seen.has(key)) continue;
    seen.add(key);
    points.push(new THREE.Vector3(pos[i], pos[i + 1], pos[i + 2]));
  }
  let corners = points;
  try {
    const hull = new ConvexHull().setFromPoints(points);
    // its corners are its faces' (its `vertices` are every point it was given)
    const on = new Set<THREE.Vector3>();
    for (const face of hull.faces) {
      let edge = face.edge;
      do {
        on.add(edge.head().point);
        edge = edge.next;
      } while (edge !== face.edge);
    }
    if (on.size) corners = [...on];
  } catch {
    // a flat or single-point shape has no hull: its own points measure it exactly
  }
  const out = new Float32Array(corners.length * 3);
  corners.forEach((p, i) => p.toArray(out, i * 3));
  return out;
}

/** An object's shape where it stands. */
export interface Placed {
  id: string;
  core: Core;
  /** Its own space to the world. */
  matrix: THREE.Matrix4;
  /** Its box in the world. */
  box: THREE.Box3;
}

/** What an object would hit: another object it passes `depth` meters into, or (with a gap) stands closer to than `gap` asks, on the floor. */
export interface Hit {
  id: string;
  /** How far the two pass into each other, meters: how deep the deepest point of one is inside the other. 0 when it's only the gap. */
  depth: number;
  /** The space between them on the floor, meters, when it's less than the gap asked. */
  gap?: number;
  /** When they pass into each other: the smallest move that separates them. */
  push?: Push;
  /** Where, in the world. */
  at: Vec3;
}

const tmp = new THREE.Vector3();
const tmp2 = new THREE.Vector3();

/** Everything an object shows, merged into one geometry of positions in `holder`'s space; null when it shows nothing. */
function merged(holder: THREE.Object3D): { geometry: THREE.BufferGeometry; signature: string } | null {
  holder.updateMatrixWorld(true);
  const toHolder = holder.matrixWorld.clone().invert();
  const parts: THREE.BufferGeometry[] = [];
  holder.traverseVisible((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh || !mesh.geometry?.attributes.position) return;
    const m = toHolder.clone().multiply(mesh.matrixWorld);
    const g = new THREE.BufferGeometry();
    const flat = mesh.geometry.index ? mesh.geometry.toNonIndexed() : mesh.geometry;
    g.setAttribute("position", flat.attributes.position.clone());
    g.applyMatrix4(m);
    parts.push(g);
  });
  if (parts.length === 0) return null;
  const geometry = parts.length === 1 ? parts[0] : mergeGeometries(parts, false);
  if (!geometry) return null;
  // alike when their points are: two chairs from one model, or two boxes built the same
  const pos = geometry.attributes.position.array;
  let h = 2166136261;
  for (let i = 0; i < pos.length; i++) h = Math.imul(h ^ Math.round(pos[i] * 1e5), 16777619);
  return { geometry, signature: `${pos.length}:${h >>> 0}` };
}

function makeCore(geometry: THREE.BufferGeometry): Core {
  const bvh = new MeshBVH(geometry);
  geometry.boundsTree = bvh;
  geometry.computeBoundingBox();
  const pos = geometry.attributes.position.array;
  const spacing = Math.max(geometry.boundingBox!.getSize(new THREE.Vector3()).length() / SAMPLES_ACROSS, 1e-4);
  // every corner, then points spread across each face: a rod through a box has no corner inside it, but its long faces do
  const all: number[] = Array.from(pos);
  const a = new THREE.Vector3();
  const b = new THREE.Vector3();
  const c = new THREE.Vector3();
  for (let t = 0; t < pos.length; t += 9) {
    a.fromArray(pos, t);
    b.fromArray(pos, t + 3);
    c.fromArray(pos, t + 6);
    const n = Math.min(16, Math.ceil(Math.max(a.distanceTo(b), b.distanceTo(c), c.distanceTo(a)) / spacing));
    for (let i = 0; i <= n; i++) {
      for (let j = 0; i + j <= n; j++) {
        if ((i === 0 && j === 0) || (i === n && j === 0) || (i === 0 && j === n)) continue; // its corners
        const u = i / n;
        const v = j / n;
        const w = 1 - u - v;
        all.push(a.x * w + b.x * u + c.x * v, a.y * w + b.y * u + c.y * v, a.z * w + b.z * u + c.z * v);
      }
    }
  }
  const count = all.length / 3;
  const step = Math.max(1, Math.ceil(count / MAX_POINTS));
  const points = new Float32Array(Math.ceil(count / step) * 3);
  for (let i = 0, j = 0; i < count; i += step, j++) points.set(all.slice(i * 3, i * 3 + 3), j * 3);
  return { geometry, bvh, box: geometry.boundingBox!.clone(), points };
}

const RAYS = [new THREE.Vector3(0.577, 0.578, 0.577).normalize(), new THREE.Vector3(-0.31, 0.12, 0.94).normalize()];

/** Whether a point (in the core's own space) is inside it: a ray out of it crosses its surface an odd number of times, both ways tried. */
function inside(core: Core, p: THREE.Vector3): boolean {
  for (const dir of RAYS) {
    const hits = core.bvh.raycast(new THREE.Ray(p, dir), THREE.DoubleSide);
    if (hits.filter((h) => h.distance > 1e-7).length % 2 === 0) return false;
  }
  return true;
}

/** How far `a` passes into `b`, in meters, and where: the deepest of a's points inside b. */
function into(a: Core, ma: THREE.Matrix4, b: Core, mb: THREE.Matrix4, worldOverlap: THREE.Box3): { depth: number; at: THREE.Vector3 } | null {
  const toB = mb.clone().invert().multiply(ma);
  const p = new THREE.Vector3();
  let best: { depth: number; at: THREE.Vector3 } | null = null;
  const closest = { point: new THREE.Vector3(), distance: 0, faceIndex: 0 };
  for (let i = 0; i < a.points.length; i += 3) {
    p.set(a.points[i], a.points[i + 1], a.points[i + 2]);
    tmp.copy(p).applyMatrix4(ma);
    if (!worldOverlap.containsPoint(tmp)) continue;
    p.applyMatrix4(toB);
    if (!b.box.containsPoint(p) || !inside(b, p)) continue;
    b.bvh.closestPointToPoint(p, closest);
    // measured in the world, so a scaled object's depth is in meters
    const depth = tmp2.copy(closest.point).applyMatrix4(mb).distanceTo(tmp);
    if (!best || depth > best.depth) best = { depth, at: tmp.clone() };
  }
  return best;
}

/** An object's footprint: its own box's four corners on the floor, turned with it. */
function footprint(s: { core: Core; matrix: THREE.Matrix4 }): THREE.Vector2[] {
  const { min, max } = s.core.box;
  const y = (min.y + max.y) / 2;
  return [
    [min.x, min.z],
    [max.x, min.z],
    [max.x, max.z],
    [min.x, max.z],
  ].map(([x, z]) => {
    tmp.set(x, y, z).applyMatrix4(s.matrix);
    return new THREE.Vector2(tmp.x, tmp.z);
  });
}

function segmentDistance(p: THREE.Vector2, a: THREE.Vector2, b: THREE.Vector2): number {
  const ab = b.clone().sub(a);
  const t = THREE.MathUtils.clamp(p.clone().sub(a).dot(ab) / Math.max(ab.lengthSq(), 1e-12), 0, 1);
  return a.clone().addScaledVector(ab, t).distanceTo(p);
}

function containsPoint(poly: THREE.Vector2[], p: THREE.Vector2): boolean {
  let sign = 0;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    const cross = (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x);
    if (Math.abs(cross) < 1e-12) continue;
    if (sign === 0) sign = Math.sign(cross);
    else if (Math.sign(cross) !== sign) return false;
  }
  return true;
}

function crosses(p1: THREE.Vector2, p2: THREE.Vector2, q1: THREE.Vector2, q2: THREE.Vector2): boolean {
  const side = (a: THREE.Vector2, b: THREE.Vector2, c: THREE.Vector2) => Math.sign((b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x));
  return side(p1, p2, q1) !== side(p1, p2, q2) && side(q1, q2, p1) !== side(q1, q2, p2);
}

/** The space between two footprints on the floor, meters: 0 when they overlap. */
export function floorGap(a: THREE.Vector2[], b: THREE.Vector2[]): number {
  if (a.some((p) => containsPoint(b, p)) || b.some((p) => containsPoint(a, p))) return 0;
  // a cross: edges that cross, though no corner is inside
  for (let i = 0; i < a.length; i++) for (let j = 0; j < b.length; j++) if (crosses(a[i], a[(i + 1) % a.length], b[j], b[(j + 1) % b.length])) return 0;
  let best = Infinity;
  for (const [from, to] of [
    [a, b],
    [b, a],
  ]) {
    for (const p of from) for (let i = 0; i < to.length; i++) best = Math.min(best, segmentDistance(p, to[i], to[(i + 1) % to.length]));
  }
  return best;
}

/**
 * Where two boxes meet: on each axis, the middle of where they overlap, or of the gap
 * between them when a touch tolerance lets them be a little apart.
 */
function meeting(a: THREE.Box3, b: THREE.Box3): Vec3 {
  const mid = (k: "x" | "y" | "z") => (Math.max(a.min[k], b.min[k]) + Math.min(a.max[k], b.max[k])) / 2;
  return [mid("x"), mid("y"), mid("z")];
}

export class Shapes {
  private placed = new Map<string, Placed>();

  /** The shapes of a scene's shown objects, as the view built them. */
  static of(view: SceneView, scene: Scene): Shapes {
    const shapes = new Shapes();
    const cores = new Map<string, Core>();
    view.root.updateMatrixWorld(true);
    for (const [id, def] of Object.entries(scene.objects)) {
      if (!def.visible) continue;
      const holder = view.objectFor(`objects.${id}`);
      if (!holder) continue;
      const m = merged(holder);
      if (!m) continue;
      let core = cores.get(m.signature);
      if (!core) {
        core = makeCore(m.geometry);
        cores.set(m.signature, core);
      }
      const matrix = holder.matrixWorld.clone();
      shapes.placed.set(id, { id, core, matrix, box: worldBox(core, matrix) });
    }
    return shapes;
  }

  ids(): string[] {
    return [...this.placed.keys()];
  }

  get(id: string): Placed | undefined {
    return this.placed.get(id);
  }

  /** How far two placed shapes pass into each other, meters, and where; null when they don't, or only touch. */
  depth(a: Placed, b: Placed): { depth: number; at: Vec3; push: Push } | null {
    const overlap = a.box.clone().intersect(b.box);
    if (overlap.isEmpty()) return null;
    overlap.expandByScalar(1e-6);
    const one = into(a.core, a.matrix, b.core, b.matrix, overlap);
    const two = into(b.core, b.matrix, a.core, a.matrix, overlap);
    const deeper = !one ? two : !two ? one : one.depth >= two.depth ? one : two;
    if (!deeper || deeper.depth <= OVERLAP_TOLERANCE) return null;
    return { depth: deeper.depth, at: deeper.at.toArray() as Vec3, push: pushApart(a.box, b.box) };
  }

  /**
   * The closest points of two placed shapes, in the world, and how far apart they
   * are in meters: 0 when they touch or pass into each other.
   */
  closest(a: Placed, b: Placed): { distance: number; onA: Vec3; onB: Vec3 } {
    if (this.depth(a, b) !== null) {
      const at = meeting(a.box, b.box);
      return { distance: 0, onA: at, onB: at };
    }
    const bToA = a.matrix.clone().invert().multiply(b.matrix);
    const onA = { point: new THREE.Vector3(), distance: 0, faceIndex: 0 };
    const onB = { point: new THREE.Vector3(), distance: 0, faceIndex: 0 };
    a.core.bvh.closestPointToGeometry(b.core.geometry, bToA, onA, onB);
    // each point in its own object's space; measured in the world, so a scaled object's distance is in meters
    const pa = onA.point.applyMatrix4(a.matrix);
    const pb = onB.point.applyMatrix4(b.matrix);
    const d = pa.distanceTo(pb);
    if (d > TOUCH_TOLERANCE) return { distance: d, onA: pa.toArray() as Vec3, onB: pb.toArray() as Vec3 };
    // touching: where they meet, the middle of their boxes' shared face (the closest points of two touching shapes can be anywhere on it)
    const at = meeting(a.box, b.box);
    return { distance: 0, onA: at, onB: at };
  }

  /** Whether two placed shapes touch: no further apart than TOUCH_TOLERANCE. */
  touch(a: Placed, b: Placed): boolean {
    if (!a.box.clone().expandByScalar(TOUCH_TOLERANCE).intersectsBox(b.box)) return false;
    const bToA = a.matrix.clone().invert().multiply(b.matrix);
    const onA = { point: new THREE.Vector3(), distance: 0, faceIndex: 0 };
    const onB = { point: new THREE.Vector3(), distance: 0, faceIndex: 0 };
    if (!a.core.bvh.closestPointToGeometry(b.core.geometry, bToA, onA, onB)) return false;
    // each point in its own object's space; measured in the world, so a scaled object's distance is in meters
    return onA.point.applyMatrix4(a.matrix).distanceTo(onB.point.applyMatrix4(b.matrix)) <= TOUCH_TOLERANCE;
  }

  /**
   * What object `id` would hit standing at `pose` (its own space to the world;
   * where it stands now when left out): every other object it passes into, and,
   * with a `gap` in meters, every one closer than that on the floor. Touching
   * isn't a hit.
   */
  fits(id: string, pose?: THREE.Matrix4, gap = 0): Hit[] {
    const self = this.placed.get(id);
    if (!self) throw new Error(`no object "${id}" with a shape`);
    const matrix = pose ?? self.matrix;
    const moved: Placed = { ...self, matrix, box: worldBox(self.core, matrix) };
    const hits: Hit[] = [];
    const reach = moved.box.clone();
    reach.min.x -= gap;
    reach.min.z -= gap;
    reach.max.x += gap;
    reach.max.z += gap;
    for (const other of this.placed.values()) {
      if (other.id === id || !reach.intersectsBox(other.box)) continue;
      const d = this.depth(moved, other);
      if (d) {
        hits.push({ id: other.id, depth: d.depth, at: d.at, push: d.push });
        continue;
      }
      if (gap > 0) {
        const between = floorGap(footprint(moved), footprint(other));
        if (between < gap) {
          const c = moved.box.getCenter(new THREE.Vector3()).add(other.box.getCenter(new THREE.Vector3())).multiplyScalar(0.5);
          hits.push({ id: other.id, depth: 0, gap: between, at: c.toArray() as Vec3 });
        }
      }
    }
    return hits;
  }

  /** An object's footprint on the floor: its own box's corners, turned with it. */
  footprintOf(id: string): THREE.Vector2[] {
    return footprint(this.placed.get(id)!);
  }

  /**
   * The first object a straight line from `from` to `to` meets on the way, and
   * how far along (meters); null when nothing is in the way. `skip` are left
   * out (the seat itself, what it looks at).
   */
  inTheWay(from: THREE.Vector3, to: THREE.Vector3, skip: ReadonlySet<string>): { id: string; distance: number } | null {
    const dir = to.clone().sub(from);
    const far = dir.length();
    if (far < 1e-9) return null;
    dir.divideScalar(far);
    const ray = new THREE.Ray(from, dir);
    let best: { id: string; distance: number } | null = null;
    const local = new THREE.Ray();
    const inv = new THREE.Matrix4();
    const hitAt = new THREE.Vector3();
    for (const p of this.placed.values()) {
      if (skip.has(p.id)) continue;
      if (!ray.intersectBox(p.box, hitAt) || hitAt.distanceTo(from) > far) continue;
      inv.copy(p.matrix).invert();
      local.copy(ray).applyMatrix4(inv);
      const hit = p.core.bvh.raycastFirst(local, THREE.DoubleSide);
      if (!hit) continue;
      // measured in the world, so a scaled object's distance is in meters
      const d = hit.point.clone().applyMatrix4(p.matrix).distanceTo(from);
      if (d < far - 1e-6 && (!best || d < best.distance)) best = { id: p.id, distance: d };
    }
    return best;
  }

  /** Points on an object, in the world: up to `most`, spread over it. */
  pointsOn(id: string, most: number): THREE.Vector3[] {
    const p = this.placed.get(id)!;
    const all = p.core.points;
    const count = all.length / 3;
    const step = Math.max(1, Math.floor(count / most));
    const out: THREE.Vector3[] = [];
    for (let i = 0; i < count && out.length < most; i += step) out.push(new THREE.Vector3(all[i * 3], all[i * 3 + 1], all[i * 3 + 2]).applyMatrix4(p.matrix));
    return out;
  }

  /** Pairs of objects that pass into each other, deepest first. */
  overlapping(): { a: string; b: string; depth: number; at: Vec3; push: Push }[] {
    const all = [...this.placed.values()];
    const pairs: { a: string; b: string; depth: number; at: Vec3; push: Push }[] = [];
    for (let i = 0; i < all.length; i++) {
      for (let j = i + 1; j < all.length; j++) {
        if (!all[i].box.intersectsBox(all[j].box)) continue;
        const d = this.depth(all[i], all[j]);
        if (d) pairs.push({ a: all[i].id, b: all[j].id, ...d });
      }
    }
    return pairs.sort((x, y) => y.depth - x.depth);
  }

  /** Objects in the air: not standing on the floor and touching nothing, highest first. `exempt` hang on purpose. */
  floating(exempt: ReadonlySet<string> = new Set()): { id: string; height: number; at: Vec3 }[] {
    const out: { id: string; height: number; at: Vec3 }[] = [];
    for (const self of this.placed.values()) {
      if (exempt.has(self.id) || self.box.min.y <= TOUCH_TOLERANCE) continue;
      let held = false;
      for (const other of this.placed.values()) {
        if (other !== self && this.touch(self, other)) {
          held = true;
          break;
        }
      }
      if (held) continue;
      const c = self.box.getCenter(new THREE.Vector3());
      out.push({ id: self.id, height: self.box.min.y, at: [c.x, self.box.min.y, c.z] });
    }
    return out.sort((x, y) => y.height - x.height);
  }
}
