import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { checkScene } from "@/scene/validate.ts";
import { SceneView } from "@/studio/scene-view";
import { measure, runChecks } from "./run.ts";
import { floorGap, Shapes } from "./shapes.ts";

/** The studio's scene, as the render page builds it (no WebGL here: the renderer and environment stood in for). */
function studio(objects: Record<string, unknown>, units = "m") {
  const renderer = { shadowMap: { enabled: false, type: 0 } } as unknown as THREE.WebGLRenderer;
  const v = new SceneView(new THREE.Scene(), renderer, () => {});
  (v as unknown as { pmrem: unknown }).pmrem = { fromScene: () => ({ texture: new THREE.Texture() }), dispose: () => {} };
  const { scene, problems } = checkScene({ geumul: 1, units, objects, environment: { hdri: "none" } });
  expect(problems.filter((p) => p.level === "error")).toEqual([]);
  v.apply(scene!, {});
  return { v, scene: scene! };
}

const box = (size: number | number[], at: number[], more: Record<string, unknown> = {}) => ({ build: { primitive: "box", size }, at, ...more });

describe("shapes", () => {
  it("finds two boxes passing into each other, and how far; stacked boxes only touch", () => {
    const { v, scene } = studio({
      a: box(1, [0, 0.5, 0]),
      b: box(1, [0.9, 0.5, 0]), // 10 cm into a
      top: box(1, [0, 1.5, 0]), // standing on a
    });
    const found = Shapes.of(v, scene).overlapping();
    expect(found.map((p) => [p.a, p.b])).toEqual([["a", "b"]]);
    expect(found[0].depth).toBeCloseTo(0.1, 3);
    expect(found[0].push.axis).toBe("x");
    expect(found[0].push.by).toBeCloseTo(0.1, 6);
  });

  it("says the move that clears two thin things, not only how deep they are", () => {
    // two 45 cm chair-like slabs, 4 cm thick, 17.5 cm into each other side by side: 2 cm deep, 17.5 cm to clear
    const { v, scene } = studio({ a: box([0.45, 0.04, 0.45], [0, 0.45, 0]), b: box([0.45, 0.04, 0.45], [0.275, 0.45, 0]) });
    const [p] = Shapes.of(v, scene).overlapping();
    expect(p.depth).toBeCloseTo(0.02, 3);
    expect(p.push.axis).not.toBe("x"); // 4 cm thick: lifting one clears it soonest
    expect(p.push).toEqual({ axis: "y", by: expect.closeTo(0.04, 6) });
  });

  it("finds a rod through a box, though no corner of either is inside the other", () => {
    const { v, scene } = studio({
      block: box([1, 1, 1], [0, 0.5, 0]),
      rod: { build: { primitive: "cylinder", radius: 0.05, height: 3 }, at: [0, 0.5, 0], rotate: [0, 0, 90] },
    });
    const found = Shapes.of(v, scene).overlapping();
    expect(found).toHaveLength(1);
    expect(found[0].depth).toBeGreaterThan(0.04);
  });

  it("measures a turned object by what it reaches, not its own box turned with it", () => {
    // a round post 1 m across, turned 45° about the vertical: still 1 m across, where its box turned would be 1.41 m
    const { v, scene } = studio({ post: { build: { primitive: "cylinder", radius: 0.5, height: 1 }, at: [0, 0.5, 0], rotate: [0, 45, 0] } });
    const size = Shapes.of(v, scene).get("post")!.box.getSize(new THREE.Vector3());
    expect(size.x).toBeLessThanOrEqual(1 + 1e-6);
    expect(size.x).toBeGreaterThan(0.99);
    expect(size.y).toBeCloseTo(1, 6);
  });

  it("measures depth in meters for a scaled object and in a scene in centimeters", () => {
    const { v, scene } = studio({ a: box(100, [0, 50, 0]), b: box(10, [0, 50, 52], { scale: [10, 10, 10] }) }, "cm");
    const found = Shapes.of(v, scene).overlapping();
    // b is 1 m across (10 cm, scaled 10) at z 52 cm: from z 2 cm to a's face at 50 cm, 0.48 m into a
    expect(found[0].depth).toBeCloseTo(0.48, 2);
  });

  it("calls a thing floating when it's off the floor and touches nothing; standing on something isn't", () => {
    const { v, scene } = studio({
      table: box([1.2, 0.75, 0.8], [0, 0.375, 0]),
      cup: box(0.1, [0, 0.8, 0]), // on the table
      lamp: box(0.2, [3, 2.5, 0]), // in the air
      ball: { build: { primitive: "sphere", radius: 0.1 }, at: [-3, 0.15, 0] }, // 5 cm up
      pendant: box(0.2, [5, 2.5, 0]),
    });
    const found = Shapes.of(v, scene).floating(new Set(["pendant"]));
    expect(found.map((f) => f.id)).toEqual(["lamp", "ball"]);
    expect(found[0].height).toBeCloseTo(2.4, 4);
    expect(found[1].height).toBeCloseTo(0.05, 2);
  });

  it("shares one shape between objects made alike", () => {
    const { v, scene } = studio({ c1: box(0.5, [0, 0.25, 0]), c2: box(0.5, [2, 0.25, 0]) });
    const s = Shapes.of(v, scene);
    expect(s.get("c1")!.core).toBe(s.get("c2")!.core);
  });

  it("fits: what a thing would hit somewhere else, and what's closer than a gap on the floor", () => {
    const { v, scene } = studio({ chair: box(0.5, [0, 0.25, 0]), other: box(0.5, [2, 0.25, 0]), wall: box([0.2, 3, 6], [3, 1.5, 0]) });
    const s = Shapes.of(v, scene);
    expect(s.fits("chair")).toEqual([]);
    // moved 10 cm into the other chair
    const into = new THREE.Matrix4().makeTranslation(1.6, 0.25, 0);
    const hits = s.fits("chair", into);
    expect(hits.map((h) => h.id)).toEqual(["other"]);
    expect(hits[0].depth).toBeCloseTo(0.1, 3);
    // deeper than half their width: depth is how far the deepest point of one is inside the other (20 cm from the far side here), not how far apart to move them
    expect(s.fits("chair", new THREE.Matrix4().makeTranslation(1.8, 0.25, 0))[0].depth).toBeCloseTo(0.2, 3);
    // 1 m from the other, turned 45°: no overlap, but closer than a 1.2 m gap
    const near = new THREE.Matrix4().makeRotationY(Math.PI / 4).setPosition(0.5, 0.25, 0);
    const gapHits = s.fits("chair", near, 1.2);
    expect(gapHits.map((h) => [h.id, h.depth])).toEqual([["other", 0]]);
    expect(gapHits[0].gap).toBeCloseTo(2 - 0.25 - 0.5 - Math.SQRT2 * 0.25, 3);
  });

  it("measures the gap between footprints, 0 when they overlap", () => {
    const sq = (x: number, z: number, h = 0.5) => [new THREE.Vector2(x - h, z - h), new THREE.Vector2(x + h, z - h), new THREE.Vector2(x + h, z + h), new THREE.Vector2(x - h, z + h)];
    expect(floorGap(sq(0, 0), sq(2, 0))).toBeCloseTo(1);
    expect(floorGap(sq(0, 0), sq(0.5, 0.5))).toBe(0);
    // a cross: edges meet, no corner inside
    const long = [new THREE.Vector2(-2, -0.1), new THREE.Vector2(2, -0.1), new THREE.Vector2(2, 0.1), new THREE.Vector2(-2, 0.1)];
    const tall = [new THREE.Vector2(-0.1, -2), new THREE.Vector2(0.1, -2), new THREE.Vector2(0.1, 2), new THREE.Vector2(-0.1, 2)];
    expect(floorGap(long, tall)).toBe(0);
  });

  it("runChecks: what floats and what overlaps, and what has no shape to check", () => {
    const { v, scene } = studio({ a: box(1, [0, 0.5, 0]), b: box(1, [0.5, 0.5, 0]), up: box(0.2, [5, 1, 0]), hidden: box(1, [9, 3, 0], { visible: false }) });
    const found = runChecks(v, scene, {});
    expect(found.overlapping.found.map((p) => [p.a, p.b])).toEqual([["a", "b"]]);
    expect(found.floating.found.map((f) => f.id)).toEqual(["up"]);
    expect(found.shapeless).toEqual([]);
  });

  it("gap: the narrowest space on the floor between two sets, and between things in one", () => {
    const { v, scene } = studio({
      l1: box(0.5, [-1.05, 0.25, 0]),
      l2: box(0.5, [-1.6, 0.25, 0]),
      r1: box(0.5, [0.85, 0.25, 0]),
      r2: box(0.5, [1.4, 0.25, 0]),
    });
    const found = runChecks(v, scene, {
      declared: [
        { name: "aisle", kind: "gap", a: ["l1", "l2"], b: ["r1", "r2"], min: 1 },
        { name: "spacing", kind: "gap", a: ["l1", "l2"], b: ["l1", "l2"], min: 0.1 },
      ],
    }).declared;
    expect(found.aisle).toMatchObject({ a: "l1", b: "r1" });
    expect((found.aisle as { narrowest: number }).narrowest).toBeCloseTo(1.4, 6);
    expect((found.spacing as { narrowest: number }).narrowest).toBeCloseTo(0.05, 6);
  });

  it("faces: how far each front points from the target, on the floor", () => {
    const { v, scene } = studio({
      stage: box([4, 0.6, 2], [0, 0.3, -6]),
      toward: box(0.5, [0, 0.25, 0], { rotate: [0, 180, 0] }), // +Z turned to -Z: at the stage
      sideways: box(0.5, [2, 0.25, 0], { rotate: [0, 90, 0] }),
      own: box(0.5, [-2, 0.25, 0], { rotate: [0, -90, 0] }), // its front is -x, as its meta says: turned -90°, -x points at -z
    });
    const found = runChecks(v, scene, {
      declared: [{ name: "face stage", kind: "faces", ids: ["toward", "sideways", "own"], toward: ["stage"], within: 15, fronts: { own: "-x" } }],
    }).declared["face stage"] as { found: { id: string; off: number }[] };
    const off = Object.fromEntries(found.found.map((f) => [f.id, f.off]));
    expect(off.toward).toBeCloseTo(0, 4);
    // turned 90° at x 2: +Z is now +x, the stage is ahead-left at -z: 90° + atan(2/6)
    expect(off.sideways).toBeCloseTo(90 + THREE.MathUtils.radToDeg(Math.atan2(2, 6)), 3);
    expect(off.own).toBeCloseTo(THREE.MathUtils.radToDeg(Math.atan2(2, 6)), 3);
  });

  it("sees: how much of the target each seat sees from eye height, and what's in the way", () => {
    const { v, scene } = studio({
      screen: box([2, 1, 0.05], [0, 2, -6]),
      open: box(0.45, [3, 0.225, 0]),
      behind: box(0.45, [0, 0.225, 0]),
      pillar: { build: { primitive: "cylinder", radius: 0.6, height: 4 }, at: [0, 2, -3] },
    });
    const found = runChecks(v, scene, {
      declared: [{ name: "see screen", kind: "sees", target: ["screen"], from: ["open", "behind"], eye: 1.2, min: 0.5 }],
    }).declared["see screen"] as { found: { id: string; seen: number; blockedBy: string[] }[] };
    const by = Object.fromEntries(found.found.map((f) => [f.id, f]));
    expect(by.open.seen).toBeGreaterThan(0.45); // the front of it; its back is behind itself
    expect(by.open.blockedBy).toEqual([]);
    expect(by.behind.seen).toBeLessThan(by.open.seen);
    expect(by.behind.blockedBy).toEqual(["pillar"]);
  });

  it("measure: each thing's box and front, and the closest points between two sets", () => {
    const { v, scene } = studio({
      chair: box(0.5, [0, 0.25, 0], { rotate: [0, 180, 0] }), // +Z turned to -Z
      stage: box([4, 0.6, 2], [0, 0.3, -6]),
      far: box(0.5, [10, 0.25, 0]),
      under: box([1, 0.1, 1], [0, 0.65, -6]), // sits on the stage
    });
    const m = measure(v, scene, ["chair", "far"], ["stage"], { far: "-x" });
    expect(m.things.chair.min[1]).toBeCloseTo(0, 6);
    expect(m.things.chair.max[1]).toBeCloseTo(0.5, 6);
    expect(m.things.chair.front[2]).toBeCloseTo(-1, 6);
    expect(m.things.far.front[0]).toBeCloseTo(-1, 6);
    // the chair's front face is at z -0.25, the stage's back at z -5: 4.75 m apart
    expect(m.closest).toMatchObject({ a: "chair", b: "stage" });
    expect(m.closest!.distance).toBeCloseTo(4.75, 4);
    expect(m.closest!.onA[2]).toBeCloseTo(-0.25, 4);
    expect(m.closest!.onB[2]).toBeCloseTo(-5, 4);
    // touching is 0 apart
    const touching = measure(v, scene, ["under"], ["stage"]).closest!;
    expect(touching.distance).toBe(0);
    expect(touching.onA[1]).toBeCloseTo(0.6, 6); // on the stage's top, where they meet, not a tolerance above it
    expect(touching.onA[2]).toBeCloseTo(-6, 4);
    expect(measure(v, scene, ["chair"], ["nothing"]).shapeless).toEqual(["nothing"]);
  });
});
