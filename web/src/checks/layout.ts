// `geumul layout`'s collisions, on the studio's own scene in the render page: the
// scene comes with every copy the layout would place already in it, and each is
// tried in order with `fits` (shapes.ts), the same test `geumul test`'s
// overlapping check makes, so a layout that places a copy never fails it.
//
// A copy is placed when it passes into nothing, and stands at least `gap` from
// everything else on the floor. Its own layout's copies count only once placed,
// and only when they pass into it: their spacing is the layout's own rule, so
// two seats closer than `gap` don't block each other.

import type { Scene } from "@/scene/types.ts";
import type { SceneView } from "@/studio/scene-view";
import { Shapes, type Hit } from "./shapes.ts";

export interface LayoutFit {
  /** The copies that fit, in the order tried. */
  placed: string[];
  /** The copies that don't, and what each would hit. */
  skipped: { id: string; by: Hit[] }[];
  /** Copies with no shape to try (their model didn't load): placed, untried. */
  shapeless: string[];
  ms: number;
}

export function fitLayout(view: SceneView, scene: Scene, copies: string[], gap = 0): LayoutFit {
  const t = performance.now();
  const shapes = Shapes.of(view, scene);
  const mine = new Set(copies);
  const placed = new Set<string>();
  const skipped: LayoutFit["skipped"] = [];
  const shapeless: string[] = [];
  for (const id of copies) {
    if (!shapes.get(id)) {
      shapeless.push(id);
      placed.add(id);
      continue;
    }
    const by = shapes.fits(id, undefined, gap).filter((h) => !mine.has(h.id) || (placed.has(h.id) && h.depth > 0));
    if (by.length) skipped.push({ id, by });
    else placed.add(id);
  }
  return { placed: copies.filter((id) => placed.has(id)), skipped, shapeless, ms: Math.round(performance.now() - t) };
}
