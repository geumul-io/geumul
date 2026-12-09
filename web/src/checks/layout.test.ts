import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { checkScene } from "@/scene/validate.ts";
import { SceneView } from "@/studio/scene-view";
import { fitLayout } from "./layout.ts";

/** The studio's scene, as the render page builds it (no WebGL here: the renderer and environment stood in for). */
function studio(objects: Record<string, unknown>) {
  const renderer = { shadowMap: { enabled: false, type: 0 } } as unknown as THREE.WebGLRenderer;
  const v = new SceneView(new THREE.Scene(), renderer, () => {});
  (v as unknown as { pmrem: unknown }).pmrem = { fromScene: () => ({ texture: new THREE.Texture() }), dispose: () => {} };
  const { scene, problems } = checkScene({ geumul: 1, objects, environment: { hdri: "none" } });
  expect(problems.filter((p) => p.level === "error")).toEqual([]);
  v.apply(scene!, {});
  return { v, scene: scene! };
}

const seat = (x: number, z = 0) => ({ build: { primitive: "box", size: [0.5, 0.9, 0.5] }, at: [x, 0.45, z] });

describe("a layout's collisions", () => {
  it("skips a copy a pillar stands in, and says what it would hit", () => {
    const { v, scene } = studio({
      pillar: { build: { primitive: "cylinder", radius: 0.2, height: 3 }, at: [1.1, 1.5, 0] },
      "chair-A1": seat(0),
      "chair-A2": seat(0.55),
      "chair-A3": seat(1.1),
    });
    const fit = fitLayout(v, scene, ["chair-A1", "chair-A2", "chair-A3"]);
    expect(fit.placed).toEqual(["chair-A1", "chair-A2"]);
    expect(fit.skipped.map((s) => [s.id, s.by.map((h) => h.id)])).toEqual([["chair-A3", ["pillar"]]]);
    expect(fit.skipped[0].by[0].depth).toBeGreaterThan(0.1);
  });

  it("holds a gap from everything else, but not between its own copies", () => {
    const { v, scene } = studio({
      wall: { build: { primitive: "box", size: [0.2, 3, 4] }, at: [1.9, 1.5, 0] },
      "chair-A1": seat(0),
      "chair-A2": seat(0.55), // 5 cm from A1: closer than the gap, and that's the layout's own spacing
      "chair-A3": seat(1.4), // its side at 1.65 m, the wall's at 1.8 m: 15 cm
    });
    const fit = fitLayout(v, scene, ["chair-A1", "chair-A2", "chair-A3"], 0.5);
    expect(fit.placed).toEqual(["chair-A1", "chair-A2"]);
    expect(fit.skipped[0].by).toEqual([expect.objectContaining({ id: "wall", depth: 0 })]);
    expect(fit.skipped[0].by[0].gap).toBeCloseTo(0.15, 3);
  });

  it("lets the first of two copies that pass into each other stand, and skips the second", () => {
    const { v, scene } = studio({ "chair-A1": seat(0), "chair-A2": seat(0.3) });
    const fit = fitLayout(v, scene, ["chair-A1", "chair-A2"]);
    expect(fit.placed).toEqual(["chair-A1"]);
    expect(fit.skipped.map((s) => s.by.map((h) => h.id))).toEqual([["chair-A1"]]);
  });
});
