import * as THREE from "three";
import type { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { afterEach, describe, expect, it } from "vitest";
import { setCameraStyle } from "@/lib/keymap";
import { CameraRig, GLIDE, ORTHO_FOV, OPPOSITE_ANGLES, VIEW_ANGLES } from "@/viewer/camera-rig";

/** The smallest gap in depth a 24-bit depth buffer tells apart at distance `z`: the near plane sets it. */
const depthStep = (camera: THREE.PerspectiveCamera, z: number) => (z * z * (1 / camera.near - 1 / camera.far)) / 2 ** 24;

/** A camera looking at the origin from `at`, over a scene of radius `r`, with `keys` held. */
function rig(at: [number, number, number], r: number, keys: Record<string, string[]> = {}, minElevation?: number) {
  const camera = new THREE.PerspectiveCamera(35, 1.5, 0.01, 1000);
  camera.position.set(...at);
  const controls = Object.assign(new THREE.EventDispatcher(), {
    target: new THREE.Vector3(),
    enabled: true,
    enableRotate: true,
    rotateSpeed: 1,
    minPolarAngle: 0,
    maxPolarAngle: minElevation === undefined ? Math.PI : THREE.MathUtils.degToRad(90 - minElevation),
  }) as unknown as OrbitControls;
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

  it("moves level where it looks, carrying the orbit target, and eases in and out", () => {
    const { camera, controls, held, run } = rig([0, 4, 4], 2, { "camera.move": ["w"] });
    run(0.05);
    const early = camera.position.z;
    expect(early).toBeLessThan(4);
    expect(4 - early).toBeLessThan(0.05 * 0.5 * Math.hypot(4, 4)); // still accelerating
    run(1);
    // Looking down at 45°, W goes along the floor, not into it (Julia, ea757aba: "feels like zooming in").
    expect(4 - camera.position.z).toBeGreaterThan(1);
    expect(camera.position.y).toBe(4);
    expect(camera.position.x).toBeCloseTo(0);
    expect(controls.target.z).toBeCloseTo(camera.position.z - 4);
    expect(controls.target.y).toBe(0);
    held["camera.move"] = [];
    const stop = camera.position.z;
    run(1);
    expect(camera.position.z).toBeLessThan(stop); // it glides to a halt rather than stopping dead
    const rest = camera.position.z;
    run(0.5);
    expect(camera.position.z).toBe(rest);
  });

  afterEach(() => setCameraStyle("gaming"));

  it("strafes right with D, rises with Space, and goes 4× with Shift", () => {
    const a = rig([0, 0, 10], 5, { "camera.move": ["d"] });
    a.run(2);
    expect(a.camera.position.x).toBeGreaterThan(0);
    expect(a.camera.position.z).toBeCloseTo(10);
    const b = rig([0, 0, 10], 5, { "camera.rise": ["Space"] });
    b.run(1);
    const fast = rig([0, 0, 10], 5, { "camera.rise": ["Space"], "camera.faster": ["Shift"] });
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

  it("goes down with C, straight down, looking the same way; in 3D, Q down and E up", () => {
    const { camera, controls, run } = rig([0, 4, 4], 2, { "camera.rise": ["c"] });
    run(0.5);
    expect(camera.position.y).toBeLessThan(4);
    expect(camera.position.z).toBe(4);
    expect(controls.target.y).toBeCloseTo(camera.position.y - 4);
    setCameraStyle("3d");
    const q = rig([0, 4, 4], 2, { "camera.rise": ["q"] });
    q.run(0.5);
    expect(q.camera.position.y).toBeLessThan(4);
    const e = rig([0, 4, 4], 2, { "camera.rise": ["e"] });
    e.run(0.5);
    expect(e.camera.position.y).toBeGreaterThan(4);
  });

  it("turns left with Q where it stands, a quarter turn a second, and glides to rest", () => {
    const { camera, controls, rig: r, run } = rig([0, 0, 10], 5, { "camera.turn": ["q"] });
    run(1);
    expect(camera.position.toArray().map((x) => +x.toFixed(6))).toEqual([0, 0, 10]);
    // looking down -Z, a turn to the left looks towards -X
    const look = controls.target.clone().sub(camera.position);
    expect(look.x).toBeLessThan(0);
    expect(look.length()).toBeCloseTo(10);
    const angle = Math.atan2(-look.x, -look.z);
    expect(angle).toBeGreaterThan(Math.PI / 4);
    expect(angle).toBeLessThan(Math.PI / 2);
    expect(r.busy).toBe(true);
  });

  it("the rail's Up holds Space down as the key would, until it's let go", () => {
    const { camera, rig: r, run } = rig([0, 0, 10], 5);
    r.press("camera.rise", "Space", true);
    run(0.5);
    const up = camera.position.y;
    expect(up).toBeGreaterThan(0);
    r.press("camera.rise", "Space", false);
    run(1);
    expect(r.busy).toBe(false);
    expect(camera.position.y - up).toBeLessThan(up); // it glides to a halt
  });

  it("a drag turns the view about the point it grabbed, which holds its place on screen", () => {
    const { camera, controls, rig: r } = rig([0, 2, 6], 5);
    // grabbed: a point right of where the camera looks, nearer than the target
    const pivot = new THREE.Vector3(1, 0.5, 2);
    const onScreen = () => pivot.clone().project(camera);
    const before = onScreen();
    const forward = camera.getWorldDirection(new THREE.Vector3());
    const depth = pivot.clone().sub(camera.position).dot(forward);
    r.swing({ pivot, depth }, 0.6, -0.3);
    camera.updateMatrixWorld();
    const after = onScreen();
    expect(after.x).toBeCloseTo(before.x);
    expect(after.y).toBeCloseTo(before.y);
    expect(camera.position.distanceTo(pivot)).toBeCloseTo(Math.hypot(1, 1.5, 4));
    // the orbit target is on the line of sight, at the pivot's depth: the wheel carries on from there
    const look = controls.target.clone().sub(camera.position);
    expect(look.length()).toBeCloseTo(depth);
    expect(look.normalize().dot(camera.getWorldDirection(new THREE.Vector3()))).toBeCloseTo(1);
    // level still: no roll
    expect(new THREE.Vector3(1, 0, 0).applyQuaternion(camera.quaternion).y).toBeCloseTo(0);
  });

  it("a drag stops at the studio's floor", () => {
    const { camera, rig: r } = rig([0, 2, 6], 5, {}, 0.9);
    const pivot = new THREE.Vector3(0, 0, 0);
    r.swing({ pivot, depth: camera.position.length() }, 0, 3);
    expect(camera.position.y).toBeGreaterThan(0);
    expect(camera.getWorldDirection(new THREE.Vector3()).y).toBeLessThan(0);
  });

  it("takes a press the pivot answers, and leaves the rest to the controls", () => {
    const { camera, controls, rig: r } = rig([0, 2, 6], 5);
    // the canvas, as far as the rig hears it: presses and a height
    const el = Object.assign(new EventTarget(), { clientHeight: 600 }) as unknown as HTMLElement;
    let pivot: THREE.Vector3 | null = null;
    r.orbitAbout(el, () => pivot);
    const ends: string[] = [];
    controls.addEventListener("end", () => ends.push("end"));
    const press = (type: string, x: number, more: object = {}) => el.dispatchEvent(Object.assign(new Event(type), { button: 0, clientX: x, clientY: 300, pointerId: 1, ...more }));
    // over nothing: the controls orbit as ever
    press("pointerdown", 100);
    expect(controls.enableRotate).toBe(true);
    press("pointerup", 100);
    // over a point: this drag is the rig's
    pivot = new THREE.Vector3(1, 0, 0);
    const from = camera.position.clone();
    press("pointerdown", 100);
    expect(controls.enableRotate).toBe(false);
    press("pointermove", 160);
    expect(camera.position.distanceTo(from)).toBeGreaterThan(0.1);
    press("pointerup", 160);
    expect(controls.enableRotate).toBe(true);
    expect(ends).toEqual(["end"]);
    // with Shift the left button pans: the controls' own
    press("pointerdown", 100, { shiftKey: true });
    expect(controls.enableRotate).toBe(true);
    r.dispose();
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
