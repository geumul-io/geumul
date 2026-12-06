import * as THREE from "three";
import type { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { describe, expect, it } from "vitest";
import { CameraRig, GLIDE, ORTHO_FOV, OPPOSITE_ANGLES, TURN, VIEW_ANGLES } from "@/viewer/camera-rig";

/** The smallest gap in depth a 24-bit depth buffer tells apart at distance `z`: the near plane sets it. */
const depthStep = (camera: THREE.PerspectiveCamera, z: number) => (z * z * (1 / camera.near - 1 / camera.far)) / 2 ** 24;

/** A camera looking at the origin from `at`, over a scene of radius `r`, with `keys` held. */
function rig(at: [number, number, number], r: number, keys: Record<string, string[]> = {}, minElevation?: number) {
  const camera = new THREE.PerspectiveCamera(35, 1.5, 0.01, 1000);
  camera.position.set(...at);
  const controls = { target: new THREE.Vector3(), enabled: true } as unknown as OrbitControls;
  camera.lookAt(controls.target);
  camera.updateMatrixWorld();
  const sphere = new THREE.Sphere(new THREE.Vector3(), r);
  const held = { ...keys };
  const r_ = new CameraRig(camera, controls, { bounds: () => sphere, minElevation });
  r_.held = (id) => held[id] ?? [];
  const run = (seconds: number) => {
    for (let t = 0; t < seconds; t += 1 / 60) {
      r_.tick(1 / 60);
      camera.lookAt(controls.target);
      camera.updateMatrixWorld();
    }
  };
  return { camera, controls, rig: r_, held, run };
}

describe("CameraRig", () => {
  it("keeps the near plane far enough out that surfaces millimetres apart don't flicker through each other", () => {
    // a 50 m campus from 30 m: a floor's finish is 3 mm over its slab, the shadow catcher 4 cm under it
    const campus = rig([0, 15, 26], 25);
    campus.run(1 / 60);
    expect(depthStep(campus.camera, 30)).toBeLessThan(0.0005);
    // and walking up to a wall, inside the scene, nothing a step away is cut off
    const walking = rig([0, 1.6, 1], 25);
    walking.run(1 / 60);
    expect(walking.camera.near).toBeLessThanOrEqual(0.02);
  });

  it("scales its speed to the distance, so a chair and a campus both fly", () => {
    // a 40 cm chair from a metre away, a 300 m campus from 500 m
    expect(rig([0, 0, 1], 0.2).rig.speed()).toBeCloseTo(0.5);
    expect(rig([0, 0, 500], 150).rig.speed()).toBeCloseTo(250);
    // up close it never stalls, far off it never runs away
    expect(rig([0, 0, 1e-4], 150).rig.speed()).toBeCloseTo(1.5);
    expect(rig([0, 0, 1e5], 0.2).rig.speed()).toBeCloseTo(0.8);
  });

  it("moves where it looks, carrying the orbit target, and eases in and out", () => {
    const { camera, controls, held, run } = rig([0, 4, 4], 2, { "camera.move": ["w"] });
    run(0.05);
    const early = camera.position.z;
    expect(early).toBeLessThan(4);
    expect(4 - early).toBeLessThan(0.05 * 0.5 * Math.hypot(4, 4)); // still accelerating
    run(1);
    // Looking down at 45°, W goes down as much as along: look up and W climbs.
    expect(4 - camera.position.y).toBeCloseTo(4 - camera.position.z);
    expect(camera.position.x).toBeCloseTo(0);
    expect(controls.target.z).toBeCloseTo(camera.position.z - 4);
    expect(controls.target.y).toBeCloseTo(camera.position.y - 4);
    held["camera.move"] = [];
    const stop = camera.position.z;
    run(1);
    expect(camera.position.z).toBeLessThan(stop); // it glides to a halt rather than stopping dead
    const rest = camera.position.z;
    run(0.5);
    expect(camera.position.z).toBe(rest);
  });

  it("strafes right with D, rises with PageUp, and goes 4× with Shift", () => {
    const a = rig([0, 0, 10], 5, { "camera.move": ["d"] });
    a.run(2);
    expect(a.camera.position.x).toBeGreaterThan(0);
    expect(a.camera.position.z).toBeCloseTo(10);
    const b = rig([0, 0, 10], 5, { "camera.rise": ["PageUp"] });
    b.run(1);
    const fast = rig([0, 0, 10], 5, { "camera.rise": ["PageUp"], "camera.faster": ["Shift"] });
    fast.run(1);
    expect(b.camera.position.y).toBeGreaterThan(0);
    expect(fast.camera.position.y / b.camera.position.y).toBeGreaterThan(3.5);
  });

  it("looking straight down, D still goes to the right of the screen, level", () => {
    const { camera, run } = rig([0, 10, 0.0001], 5, { "camera.move": ["d"] });
    run(1);
    expect(camera.position.x).toBeGreaterThan(1);
    expect(camera.position.y).toBeCloseTo(10);
  });

  it("turns left with Q and right with E, standing where it is, and comes to rest", () => {
    const { camera, controls, held, run, rig: r } = rig([0, 1, 5], 5, { "camera.turn": ["q"] });
    const look = () => controls.target.clone().sub(camera.position);
    const heading = () => Math.atan2(-look().x, -look().z); // + is to the left of looking down -Z
    const start = heading();
    run(1);
    held["camera.turn"] = [];
    run(1);
    expect(r.busy).toBe(false);
    // About a quarter turn a second, to the left, and the camera hasn't moved.
    expect(heading() - start).toBeGreaterThan(TURN * 0.7);
    expect(heading() - start).toBeLessThan(TURN * 1.3);
    expect(camera.position.toArray()).toEqual([0, 1, 5]);
    // It still looks down at the same slope, and the target is as far away.
    expect(look().y).toBeCloseTo(-1);
    expect(look().length()).toBeCloseTo(Math.hypot(1, 5));
    held["camera.turn"] = ["e"];
    run(1);
    held["camera.turn"] = [];
    run(1);
    expect(heading()).toBeCloseTo(start, 1);
  });

  it("glides to a view about the same point at the same distance, the short way round", () => {
    const { camera, controls, rig: r, run } = rig([0, 0, 5], 1);
    r.view(VIEW_ANGLES[1]); // right
    run(GLIDE / 2);
    expect(camera.position.length()).toBeCloseTo(5);
    expect(camera.position.x).toBeGreaterThan(0);
    expect(camera.position.x).toBeLessThan(5);
    run(GLIDE);
    expect(camera.position.x).toBeCloseTo(5);
    expect(camera.position.z).toBeCloseTo(0);
    expect(controls.target.length()).toBeCloseTo(0);
    r.view(OPPOSITE_ANGLES[2]); // bottom
    run(GLIDE * 1.5);
    expect(camera.position.y).toBeCloseTo(-5, 1);
  });

  it("keeps the studio above its floor, whatever the view asks", () => {
    const { camera, rig: r, run } = rig([0, 2, 5], 1, {}, 0.9);
    r.view(OPPOSITE_ANGLES[2]);
    run(GLIDE * 1.5);
    expect(camera.position.y).toBeGreaterThan(0);
  });

  it("narrows to orthographic and back, backing off so the framing holds", () => {
    const { camera, rig: r, run } = rig([0, 0, 5], 1);
    const shown = () => camera.position.length() * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
    const before = shown();
    r.toggleOrtho();
    run(GLIDE * 1.5);
    expect(camera.fov).toBeCloseTo(ORTHO_FOV);
    expect(r.ortho).toBe(true);
    expect(shown()).toBeCloseTo(before);
    // the speed goes by what the frame shows, not how far back it stands
    expect(r.speed()).toBeCloseTo(2.5);
    r.toggleOrtho();
    run(GLIDE * 1.5);
    expect(camera.fov).toBeCloseTo(35);
    expect(camera.position.length()).toBeCloseTo(5);
  });

  it("frames a sphere from where it looks now", () => {
    const { camera, controls, rig: r, run } = rig([10, 0, 0], 1);
    r.frameSphere(new THREE.Sphere(new THREE.Vector3(0, 1, 0), 0.5));
    run(GLIDE * 1.5);
    expect(controls.target.y).toBeCloseTo(1);
    expect(camera.position.y).toBeCloseTo(1);
    expect(camera.position.x).toBeGreaterThan(1);
    expect(camera.position.x).toBeLessThan(3);
  });

  it("moving cuts a glide short, so the keys always answer", () => {
    const { rig: r, held, run } = rig([0, 0, 5], 1);
    r.view(VIEW_ANGLES[1]);
    run(GLIDE / 4);
    held["camera.move"] = ["w"];
    run(0.1);
    expect(r.busy).toBe(true);
    held["camera.move"] = [];
    run(2);
    expect(r.busy).toBe(false);
  });
});
