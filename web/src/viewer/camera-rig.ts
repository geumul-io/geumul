// The keyboard's camera, shared by the viewer and the studio: WASD fly where
// the camera looks (look up and press W to climb), Q/E turn left and right as
// in a game, PageUp/PageDown go straight up and down, O walks with the mouse, and F, Home, 0 and 1–5 glide the camera to a
// new view rather than jump. It drives the same PerspectiveCamera and
// OrbitControls the mouse does, so the two never disagree: flying carries the
// orbit target along, and a drag afterwards orbits where you've got to.
//
// The speed rule: the camera covers 0.5 × the distance to what it orbits each
// second (×4 with Shift), clamped to between 1/100 and 4 × the scene's radius.
// That distance is what the wheel changes, so zooming in slows you down and
// zooming out speeds you up: a 40 cm chair framed from a metre away moves at
// 0.5 m/s, a 300 m campus framed from 500 m at 250 m/s, and
// wheeling in to a doorway gets you walking pace. In the near-orthographic
// view (5) the distance counts as what the frame shows, not how far back the
// camera has had to stand.

import * as THREE from "three";
import type { OrbitControls } from "three/addons/controls/OrbitControls.js";

/** Which keys of a held action are down now ("w", "d"). */
export type HeldKeys = (id: string) => readonly string[];

export interface RigOptions {
  /** The scene's extent, for the speed's clamp and the clip planes; null before anything has loaded. */
  bounds: () => THREE.Sphere | null;
  /** The lowest the camera may look from, in degrees above the floor (the studio stays above its floor). */
  minElevation?: number;
}

/** A view as azimuth (degrees from +Z towards +X) and elevation (degrees above the floor). */
export type Angles = readonly [number, number];

/** 1–4: front, right, top, iso; with Shift, the opposite side. */
/** The near plane, as a fraction of the camera's distance: see fitClipPlanes. */
export const NEAR_FRACTION = 100;

export const VIEW_ANGLES: readonly Angles[] = [[0, 0], [90, 0], [0, 89.9], [45, 30]];
export const OPPOSITE_ANGLES: readonly Angles[] = [[180, 0], [-90, 0], [0, -89.9], [-135, 30]];

/** How long a glide takes, in seconds. */
export const GLIDE = 0.35;
/** The field of view that stands for orthographic: narrow enough to read as flat. */
export const ORTHO_FOV = 2;
const SPEED_PER_DISTANCE = 0.5;
const FAST = 4;
/** How quickly the camera reaches its speed, and comes to rest (per second). */
const ACCELERATE = 10;
const BRAKE = 6;
/** Radians of turn per pixel of mouse, walking. */
const LOOK = 0.0022;
/** Q/E: how fast the camera turns, in radians a second (×2 with Shift). */
export const TURN = Math.PI / 2;
const TURN_FAST = 2;

const ease = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);
const UP = new THREE.Vector3(0, 1, 0);

interface Glide {
  t: number;
  from: { target: THREE.Vector3; dir: THREE.Spherical; fov: number };
  to: { target: THREE.Vector3; dir: THREE.Spherical; fov: number };
}

export class CameraRig {
  /** Read each frame: the keys held down. */
  held: HeldKeys = () => [];
  /** Called once the camera comes to rest after the keys moved it (not after a mouse drag: the controls say that). */
  onSettle?: () => void;
  /** The field of view the perspective view returns to. */
  baseFov: number;

  private velocity = new THREE.Vector3();
  /** Radians a second the camera is turning, + to the left. */
  private spin = 0;
  private glide?: Glide;
  private flying = false;
  private looked = false;
  private walking?: { el: HTMLElement; cleanup: () => void };

  constructor(
    private camera: THREE.PerspectiveCamera,
    private controls: OrbitControls,
    private opts: RigOptions,
  ) {
    this.baseFov = camera.fov;
  }

  /** A new lens to call perspective (the studio's scene camera has its own). */
  setBaseFov(fov: number): void {
    this.baseFov = fov;
  }

  get ortho(): boolean {
    return this.camera.fov < this.baseFov / 2;
  }

  get walkingNow(): boolean {
    return this.walking !== undefined;
  }

  /** Metres a second, for the distance the camera stands back now. */
  speed(): number {
    const d = this.camera.position.distanceTo(this.controls.target);
    const shown = d * (Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2)) / Math.tan(THREE.MathUtils.degToRad(this.baseFov / 2)));
    const r = this.opts.bounds()?.radius || 1;
    return THREE.MathUtils.clamp(SPEED_PER_DISTANCE * shown, r / 100, r * 4);
  }

  /** Advance by `dt` seconds. True if the camera moved, and wants a draw (and the controls' update). */
  tick(dt: number): boolean {
    dt = Math.min(dt, 0.1);
    let moved = false;

    const keys = this.held("camera.move");
    const rise = this.held("camera.rise");
    const fast = this.held("camera.faster").length > 0;
    const want = new THREE.Vector3();
    if (keys.length || rise.length) {
      // Forward is where the camera looks, up or down too: look up and W climbs.
      const forward = new THREE.Vector3();
      this.camera.getWorldDirection(forward);
      // Right stays level; looking straight down, it's the screen's right.
      const level = forward.clone().setY(0);
      if (level.lengthSq() < 1e-6) level.copy(UP).applyQuaternion(this.camera.quaternion).setY(0);
      const right = new THREE.Vector3().crossVectors(level.normalize(), UP).normalize();
      for (const k of keys) {
        if (k === "w") want.add(forward);
        if (k === "s") want.sub(forward);
        if (k === "d") want.add(right);
        if (k === "a") want.sub(right);
      }
      for (const k of rise) want.y += k === "PageUp" ? 1 : -1;
      if (want.lengthSq() > 0) want.normalize().multiplyScalar(this.speed() * (fast ? FAST : 1));
    }

    // Q/E: turn about where the camera stands, as in a game; the orbit target swings round with it.
    let wantSpin = 0;
    for (const k of this.held("camera.turn")) wantSpin += k === "q" ? 1 : -1;
    wantSpin *= TURN * (fast ? TURN_FAST : 1);
    this.spin += (wantSpin - this.spin) * (1 - Math.exp(-(wantSpin ? ACCELERATE : BRAKE) * dt));
    if (!wantSpin && Math.abs(this.spin) < TURN * 0.01) this.spin = 0;
    if (this.spin) {
      this.glide = undefined;
      const look = this.controls.target.clone().sub(this.camera.position).applyAxisAngle(UP, this.spin * dt);
      this.controls.target.copy(this.camera.position).add(look);
      this.camera.lookAt(this.controls.target);
      moved = true;
    }

    const going = want.lengthSq() > 0;
    if (going) this.glide = undefined;
    this.velocity.lerp(want, 1 - Math.exp(-(going ? ACCELERATE : BRAKE) * dt));
    if (!going && this.velocity.length() < this.speed() * 0.01) this.velocity.set(0, 0, 0);
    if (this.spin) this.flying = true;
    if (this.velocity.lengthSq() > 0) {
      const step = this.velocity.clone().multiplyScalar(dt);
      this.camera.position.add(step);
      this.controls.target.add(step);
      this.flying = true;
      moved = true;
    } else if (this.flying && !this.spin) {
      this.flying = false;
      this.onSettle?.();
    }

    if (this.glide) {
      const g = this.glide;
      g.t = Math.min(1, g.t + dt / GLIDE);
      const e = ease(g.t);
      const target = g.from.target.clone().lerp(g.to.target, e);
      let dTheta = g.to.dir.theta - g.from.dir.theta;
      dTheta = Math.atan2(Math.sin(dTheta), Math.cos(dTheta)); // the short way round
      const s = new THREE.Spherical(
        g.from.dir.radius * (g.to.dir.radius / g.from.dir.radius) ** e,
        THREE.MathUtils.lerp(g.from.dir.phi, g.to.dir.phi, e),
        g.from.dir.theta + dTheta * e,
      );
      this.controls.target.copy(target);
      this.camera.position.setFromSpherical(s).add(target);
      this.camera.fov = THREE.MathUtils.lerp(g.from.fov, g.to.fov, e);
      this.camera.updateProjectionMatrix();
      moved = true;
      if (g.t >= 1) {
        this.glide = undefined;
        this.onSettle?.();
      }
    }

    if (this.looked) {
      this.looked = false;
      moved = true;
    }
    this.fitClipPlanes();
    return moved;
  }

  /** True while something is moving the camera, so an on-demand renderer keeps drawing. */
  get busy(): boolean {
    return (
      this.glide !== undefined ||
      this.velocity.lengthSq() > 0 ||
      this.spin !== 0 ||
      this.held("camera.move").length > 0 ||
      this.held("camera.rise").length > 0 ||
      this.held("camera.turn").length > 0
    );
  }

  /** Glide to look at `target` from `position`, with `fov` (default: as now). */
  flyTo(position: THREE.Vector3, target: THREE.Vector3, fov = this.camera.fov): void {
    const from = { target: this.controls.target.clone(), dir: new THREE.Spherical().setFromVector3(this.camera.position.clone().sub(this.controls.target)), fov: this.camera.fov };
    const to = { target: target.clone(), dir: new THREE.Spherical().setFromVector3(position.clone().sub(target)), fov };
    this.velocity.set(0, 0, 0);
    this.glide = { t: 0, from, to };
  }

  /** Glide to look from a named side, at the same distance, about the same point. */
  view([az, el]: Angles): void {
    const min = this.opts.minElevation ?? -90;
    const dir = direction(az, Math.max(min, el));
    const d = this.camera.position.distanceTo(this.controls.target);
    this.flyTo(this.controls.target.clone().addScaledVector(dir, d), this.controls.target);
  }

  /** Between perspective and (nearly) orthographic: the camera backs off as the lens narrows, so the framing holds. */
  toggleOrtho(): void {
    const to = this.ortho ? this.baseFov : ORTHO_FOV;
    const d = this.camera.position.distanceTo(this.controls.target);
    const scale = Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2)) / Math.tan(THREE.MathUtils.degToRad(to / 2));
    const dir = this.camera.position.clone().sub(this.controls.target).normalize();
    this.flyTo(this.controls.target.clone().addScaledVector(dir, d * scale), this.controls.target, to);
  }

  /** Glide to frame a sphere, looking from the side the camera is on now (or from `dir`). */
  frameSphere(sphere: THREE.Sphere, dir?: THREE.Vector3): void {
    const back = (dir ?? this.camera.position.clone().sub(this.controls.target)).clone().normalize();
    const vFov = THREE.MathUtils.degToRad(this.camera.fov / 2);
    const hFov = Math.atan(Math.tan(vFov) * this.camera.aspect);
    const d = (sphere.radius || 1) / Math.sin(Math.min(vFov, hFov)) * 1.05;
    this.flyTo(sphere.center.clone().addScaledVector(back, d), sphere.center);
  }

  /** O: look with the mouse (pointer lock) while WASD moves; Esc, or O again, stops. */
  toggleWalk(el: HTMLElement): void {
    if (this.walking) {
      this.stopWalk();
      return;
    }
    const d = Math.max(this.camera.position.distanceTo(this.controls.target), 1e-3);
    const onMove = (e: MouseEvent) => {
      if (document.pointerLockElement !== el) return;
      const look = this.controls.target.clone().sub(this.camera.position).normalize();
      const s = new THREE.Spherical().setFromVector3(look);
      s.theta -= e.movementX * LOOK;
      s.phi = THREE.MathUtils.clamp(s.phi + e.movementY * LOOK, 0.01, Math.PI - 0.01);
      this.controls.target.copy(this.camera.position).add(new THREE.Vector3().setFromSpherical(s).multiplyScalar(d));
      this.camera.lookAt(this.controls.target);
      this.looked = true;
    };
    const onLock = () => {
      if (document.pointerLockElement !== el) this.stopWalk();
    };
    const wasEnabled = this.controls.enabled;
    this.controls.enabled = false;
    document.addEventListener("mousemove", onMove);
    document.addEventListener("pointerlockchange", onLock);
    this.walking = {
      el,
      cleanup: () => {
        document.removeEventListener("mousemove", onMove);
        document.removeEventListener("pointerlockchange", onLock);
        this.controls.enabled = wasEnabled;
        if (document.pointerLockElement === el) document.exitPointerLock?.();
      },
    };
    // Some browsers return a promise, some nothing; a refusal (no user gesture, a test's DOM) ends the walk.
    try {
      const p = el.requestPointerLock?.() as unknown as Promise<void> | undefined;
      p?.catch?.(() => this.stopWalk());
    } catch {
      this.stopWalk();
    }
  }

  stopWalk(): void {
    const w = this.walking;
    this.walking = undefined;
    w?.cleanup();
  }

  dispose(): void {
    this.stopWalk();
  }

  /**
   * Near and far follow the camera, so a chair up close and a campus from afar both draw without clipping. Near is a
   * hundredth of the distance (or of the scene's radius, if that's less): any closer and the depth buffer can't tell
   * surfaces a few millimetres apart (a floor's finish over its slab, the shadow catcher under it), and they flicker
   * in and out of each other as the camera moves.
   */
  private fitClipPlanes(): void {
    const bounds = this.opts.bounds();
    if (!bounds) return;
    const d = Math.max(this.camera.position.distanceTo(this.controls.target), 1e-4);
    const far = (this.camera.position.distanceTo(bounds.center) + bounds.radius * 2) * 1.5;
    const near = Math.min(d, bounds.radius) / NEAR_FRACTION;
    if (Math.abs(this.camera.far - far) / far > 0.05 || Math.abs(this.camera.near - near) / near > 0.05) {
      this.camera.near = near;
      this.camera.far = Math.max(far, near * 10);
      this.camera.updateProjectionMatrix();
    }
  }
}

/** The unit vector from the target towards the camera, for a view's angles. */
export function direction(az: number, el: number): THREE.Vector3 {
  const a = THREE.MathUtils.degToRad(az);
  const e = THREE.MathUtils.degToRad(el);
  return new THREE.Vector3(Math.sin(a) * Math.cos(e), Math.sin(e), Math.cos(a) * Math.cos(e));
}
