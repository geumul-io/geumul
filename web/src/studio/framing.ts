// Where the camera goes for a named view, and how far back it stands so the
// scene fills the frame. Shared by the studio's viewport and the agent's
// renders, so `geumul render --view iso` frames what the studio frames.
//
// The fit uses the scene's vertices, not its bounding sphere: a sphere around a
// flat logo leaves it small in a wide frame. Each vertex says how far back the
// camera must be for that vertex to land inside the frame, less a margin; the
// farthest of those wins.

import * as THREE from "three";
import type { View } from "@/scene/types.ts";

/** Azimuth (degrees from +Z towards +X) and elevation (degrees above the floor). */
export const VIEWS = {
  front: [0, 0],
  back: [180, 0],
  left: [-90, 0],
  right: [90, 0],
  // Not 90: straight down leaves "up" on screen undefined.
  top: [0, 89.9],
  iso: [45, 30],
} as const satisfies Record<string, [number, number]>;

export type ViewName = keyof typeof VIEWS;

/** "3/4" is the design's name for iso. */
export function viewAngles(view: View | "3/4"): [number, number] {
  if (view === "3/4") return [...VIEWS.iso];
  return typeof view === "string" ? [...VIEWS[view]] : view;
}

export function viewName(view: View | "3/4"): string {
  return typeof view === "string" ? view : `${view[0]},${view[1]}`;
}

/** The unit vector from the target towards the camera. */
export function viewDirection([az, el]: [number, number]): THREE.Vector3 {
  const a = az * (Math.PI / 180);
  const e = el * (Math.PI / 180);
  return new THREE.Vector3(Math.sin(a) * Math.cos(e), Math.sin(e), Math.cos(a) * Math.cos(e));
}

/** The most vertices a fit reads; beyond this it takes every n-th. */
const MAX_POINTS = 60_000;

/** The world-space vertices of every visible mesh under `root`. */
export function worldPoints(root: THREE.Object3D): THREE.Vector3[] {
  root.updateMatrixWorld(true);
  const meshes: THREE.Mesh[] = [];
  let total = 0;
  root.traverseVisible((o) => {
    if (o instanceof THREE.Mesh && !o.userData.marker && o.geometry.attributes.position) {
      meshes.push(o);
      total += o.geometry.attributes.position.count;
    }
  });
  const stride = Math.max(1, Math.ceil(total / MAX_POINTS));
  const out: THREE.Vector3[] = [];
  for (const m of meshes) {
    const pos = m.geometry.attributes.position;
    for (let i = 0; i < pos.count; i += stride) out.push(new THREE.Vector3().fromBufferAttribute(pos, i).applyMatrix4(m.matrixWorld));
  }
  return out;
}

export interface Framing {
  /** Where the camera looks. */
  target: THREE.Vector3;
  /** How far back along the view direction it stands. */
  distance: number;
}

/**
 * Frames `points` from direction `dir` (target → camera) with a vertical field
 * of view `fovDeg` and the frame's `aspect`, so they fill `fit` of the frame
 * (0.85 leaves 7.5% each side). Null when there's nothing to frame.
 */
export function fitPoints(points: THREE.Vector3[], dir: THREE.Vector3, fovDeg: number, aspect: number, fit: number): Framing | null {
  if (!points.length) return null;
  const back = dir.clone().normalize();
  const worldUp = Math.abs(back.y) > 0.999 ? new THREE.Vector3(0, 0, -1) : new THREE.Vector3(0, 1, 0);
  const right = new THREE.Vector3().crossVectors(worldUp, back).normalize();
  const up = new THREE.Vector3().crossVectors(back, right).normalize();
  const tanV = Math.tan((fovDeg / 2) * (Math.PI / 180)) * fit;
  const tanH = tanV * aspect;

  // Centre on the points as the camera sees them: their extent across and up
  // the frame, and their middle in depth.
  const box = new THREE.Box3().setFromPoints(points);
  let target = box.getCenter(new THREE.Vector3());
  const distanceFor = (t: THREE.Vector3) => {
    let d = 0;
    const rel = new THREE.Vector3();
    for (const p of points) {
      rel.subVectors(p, t);
      const x = Math.abs(rel.dot(right));
      const y = Math.abs(rel.dot(up));
      const z = rel.dot(back);
      d = Math.max(d, z + x / tanH, z + y / tanV);
    }
    return d;
  };
  // Twice: once to know the depth, then centred on where the points land on screen.
  let distance = distanceFor(target);
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  const rel = new THREE.Vector3();
  for (const p of points) {
    rel.subVectors(p, target);
    const depth = Math.max(distance - rel.dot(back), 1e-6);
    const sx = rel.dot(right) / depth;
    const sy = rel.dot(up) / depth;
    minX = Math.min(minX, sx);
    maxX = Math.max(maxX, sx);
    minY = Math.min(minY, sy);
    maxY = Math.max(maxY, sy);
  }
  target = target
    .clone()
    .addScaledVector(right, ((minX + maxX) / 2) * distance)
    .addScaledVector(up, ((minY + maxY) / 2) * distance);
  distance = distanceFor(target);
  // A single point, or points in a line seen end on: back off a little anyway.
  return { target, distance: Math.max(distance, 0.05) };
}

/** Puts a camera at a framing; near and far follow the distance. */
export function placeCamera(camera: THREE.PerspectiveCamera, f: Framing, dir: THREE.Vector3) {
  camera.position.copy(f.target).addScaledVector(dir.clone().normalize(), f.distance);
  camera.up.set(0, 1, 0);
  camera.lookAt(f.target);
  camera.near = f.distance / 100;
  camera.far = f.distance * 100;
  camera.updateProjectionMatrix();
}
