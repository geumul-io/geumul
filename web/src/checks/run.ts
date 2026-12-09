// `geumul test`'s checks that need the scene's shapes, run on the studio's own
// scene in the render page. They return what they found, in meters and world
// space; the server words it (geumul/scene/checks.py), next to the checks it
// runs itself (sizes), so `geumul test` and the render's strip say the same.

import type { Scene } from "@/scene/types.ts";
import type { SceneView } from "@/studio/scene-view";
import { OVERLAP_TOLERANCE, Shapes, TOUCH_TOLERANCE, type Vec3 } from "./shapes.ts";

export interface FoundFloating {
  id: string;
  /** How high its bottom is above the floor, meters. */
  height: number;
  at: Vec3;
}

export interface FoundOverlap {
  a: string;
  b: string;
  /** How far they pass into each other, meters. */
  depth: number;
  at: Vec3;
}

export interface ChecksFound {
  floating: { found: FoundFloating[]; ms: number };
  overlapping: { found: FoundOverlap[]; ms: number };
  /** Objects with no shape to check (nothing loaded, or nothing shown). */
  shapeless: string[];
  tolerance: { overlap: number; touch: number };
}

export interface ChecksOptions {
  /** Objects that hang on purpose (a ceiling lamp): not floating. */
  hangs?: string[];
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
  return {
    floating: { found: floating, ms: Math.round(floatMs) },
    overlapping: { found: overlapping, ms: Math.round(overlapMs) },
    shapeless,
    tolerance: { overlap: OVERLAP_TOLERANCE, touch: TOUCH_TOLERANCE },
  };
}
