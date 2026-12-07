// How a scene's lights, environment and look become three.js: shared by the
// studio and the render page (SceneView) and by the model viewer (ModelView),
// so a model is lit the same way in the viewer as in its pictures.
//
// A model on its own is lit by a lighting setup: a scene's three blocks. Its
// own lighting (geumul-cli's assets/lighting.py, .geumul/lighting/<id>.json),
// or the default every model is lit by, lighting-default.json, which is the
// Python side's DEFAULT (tests/test_lighting.py checks the two match).

import * as THREE from "three";
import { HDRLoader } from "three/addons/loaders/HDRLoader.js";
import { EXRLoader } from "three/addons/loaders/EXRLoader.js";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import DEFAULT_JSON from "./lighting-default.json";
import type { Light, Scene } from "./types.ts";
import { BUILT_IN_HDRIS, checkScene } from "./validate.ts";

const DEG = Math.PI / 180;

/** A lighting setup as written: a scene's lights, environment and look. */
export type LightingRaw = { lights?: unknown; environment?: unknown; look?: unknown };
/** A lighting setup read: every default filled in, as a scene has it. */
export type Lighting = Pick<Scene, "lights" | "environment" | "look">;

/** How every model is lit until it has lighting of its own. */
export const DEFAULT_LIGHTING_RAW: LightingRaw = DEFAULT_JSON;

/** A setup read by the scene's own checks; null with the first problem when it doesn't check out. */
export function readLighting(raw: LightingRaw | null | undefined): { lighting: Lighting } | { error: string } {
  const r = raw ?? DEFAULT_LIGHTING_RAW;
  const read = checkScene({ geumul: 1, units: "m", objects: {}, ...pick(r) });
  const first = read.problems.find((p) => p.level === "error");
  if (!read.scene || first) return { error: first ? `${first.path ? `${first.path}: ` : ""}${first.message}` : "it doesn't read" };
  return { lighting: { lights: read.scene.lights, environment: read.scene.environment, look: read.scene.look } };
}

function pick(r: LightingRaw): LightingRaw {
  const out: LightingRaw = {};
  if (r.lights !== undefined) out.lights = r.lights;
  if (r.environment !== undefined) out.environment = r.environment;
  if (r.look !== undefined) out.look = r.look;
  return out;
}

/** The default, read. */
export function defaultLighting(): Lighting {
  const read = readLighting(DEFAULT_LIGHTING_RAW);
  if ("error" in read) throw new Error(`the default lighting doesn't read: ${read.error}`);
  return read.lighting;
}

/**
 * How a model is lit in the viewer: its own lighting when that reads, else the
 * default; and the project file its environment names, if any, served from
 * `filesBase` (the project's files route, ending in a slash).
 */
export function modelLighting(raw: LightingRaw | undefined, filesBase: string): { lighting: Lighting; files: Record<string, { url: string; mtime: number }> } {
  const read = raw ? readLighting(raw) : null;
  const lighting = read && "lighting" in read ? read.lighting : defaultLighting();
  const hdri = lighting.environment.hdri;
  const files = !(BUILT_IN_HDRIS as readonly string[]).includes(hdri) ? { [hdri]: { url: filesBase + hdri.split("/").map(encodeURIComponent).join("/"), mtime: 0 } } : {};
  return { lighting, files };
}

// ---- lights ----

/** A light, inside a group that also holds a small marker the viewport can pick. */
export function makeLight(type: Light["type"], marker = true): THREE.Object3D {
  const holder = new THREE.Group();
  const light = type === "point" ? new THREE.PointLight() : type === "spot" ? new THREE.SpotLight() : new THREE.DirectionalLight();
  if (light instanceof THREE.PointLight || light instanceof THREE.SpotLight) light.decay = 2;
  holder.add(light);
  if (light instanceof THREE.SpotLight || light instanceof THREE.DirectionalLight) holder.add(light.target);
  if (marker) {
    const m = new THREE.Mesh(new THREE.OctahedronGeometry(0.05), new THREE.MeshBasicMaterial({ color: 0xffd27a, wireframe: true }));
    m.userData.marker = true;
    holder.add(m);
  }
  holder.userData.light = light;
  return holder;
}

/** Sets a light made by makeLight from its definition; `objects` places a spot aimed at an object by name. */
export function setLight(holder: THREE.Object3D, def: Light, objects: Scene["objects"] = {}) {
  const light = holder.userData.light as THREE.PointLight | THREE.SpotLight | THREE.DirectionalLight;
  light.color.set(def.color);
  // glTF's units are three's physical units: candela for point and spot, lux for directional.
  light.intensity = def.intensity;
  light.castShadow = def.shadow;
  holder.visible = true;
  if (light instanceof THREE.DirectionalLight) {
    aimDirectional(holder, light, def.direction);
  } else {
    holder.position.set(...def.at);
    if (light instanceof THREE.SpotLight) {
      light.angle = def.angle * DEG;
      light.penumbra = 0.25;
      const target =
        typeof def.target === "string" ? new THREE.Vector3(...(objects[def.target]?.at ?? [0, 0, 0])) : def.target ? new THREE.Vector3(...def.target) : new THREE.Vector3();
      light.target.position.copy(target);
      light.target.updateMatrixWorld();
    }
  }
  if (light.shadow) {
    // A directional light's map size and shadow box are fitted to the scene before it draws (fitDirectionalShadow).
    if (!(light instanceof THREE.DirectionalLight)) light.shadow.mapSize.set(1024, 1024);
    light.shadow.bias = -0.0005;
  }
}

/**
 * Points a directional light's holder along `direction`, 6 m from the origin, its +z (and its marker) facing the
 * origin. The light sits on the holder and its target at the origin, so it travels along `direction`. (A
 * DirectionalLight starts at (0, 1, 0): left there, it travelled along the holder's -y, at right angles to it.)
 */
export function aimDirectional(holder: THREE.Object3D, light: THREE.DirectionalLight, direction: readonly [number, number, number]) {
  holder.position.copy(new THREE.Vector3(...direction).normalize().multiplyScalar(-6));
  holder.lookAt(0, 0, 0);
  light.position.set(0, 0, 0);
  light.target.position.set(0, 0, holder.position.length());
}

/** The longest side of a box, at least a metre. */
export function boxReach(box: THREE.Box3): number {
  const size = box.getSize(new THREE.Vector3());
  return Math.max(size.x, size.y, size.z, 1);
}

/**
 * Fits a directional light's shadow camera to `box` (in world space, the light's matrices current): what casts, and
 * where its shadow lands on the floor (y = 0). The camera stays on the light's line, so its marker stays put: an
 * orthographic box can sit off its axis, and its near plane behind it. A fixed box clips a big scene's shadow to a
 * wedge, and blurs a small one's.
 */
export function fitDirectionalShadow(light: THREE.DirectionalLight, box: THREE.Box3) {
  const reach = boxReach(box);
  const corners: THREE.Vector3[] = [];
  for (const x of [box.min.x, box.max.x]) for (const y of [box.min.y, box.max.y]) for (const z of [box.min.z, box.max.z]) corners.push(new THREE.Vector3(x, y, z));
  const from = light.getWorldPosition(new THREE.Vector3());
  const to = light.target.getWorldPosition(new THREE.Vector3());
  const travel = to.clone().sub(from).normalize();
  const points = [...corners];
  if (travel.y < -1e-3) for (const c of corners) if (c.y > 0) points.push(c.clone().addScaledVector(travel, -c.y / travel.y));
  // The shadow camera's view, as three sets it: at the light, looking at the target, y up.
  const cam = light.shadow.camera;
  cam.position.copy(from);
  cam.lookAt(to);
  cam.updateMatrixWorld();
  const view = cam.matrixWorldInverse;
  const inView = new THREE.Box3().setFromPoints(points.map((p) => p.clone().applyMatrix4(view)));
  const margin = reach * 0.02;
  cam.left = inView.min.x - margin;
  cam.right = inView.max.x + margin;
  cam.bottom = inView.min.y - margin;
  cam.top = inView.max.y + margin;
  // The camera looks down -z.
  cam.near = -inView.max.z - margin;
  cam.far = -inView.min.z + margin;
  cam.updateProjectionMatrix();
  // Past a room's size, a bigger map keeps the texels from growing past a few centimetres.
  const map = reach > 12 ? 2048 : 1024;
  if (light.shadow.mapSize.x !== map) {
    light.shadow.mapSize.set(map, map);
    light.shadow.map?.dispose();
    light.shadow.map = null;
  }
  // A texel spans more of a big scene: push the lookup out along the normal by about one, or a flat floor shadows itself.
  light.shadow.normalBias = (Math.max(cam.right - cam.left, cam.top - cam.bottom) / map) * 1.5;
}

// ---- environment and look ----

type Files = Record<string, { url: string; mtime: number }>;

/** Where a built-in HDRI is served from: web/public/hdri/ (Poly Haven, CC0; see NOTICE). */
export const BUILT_IN_HDRI_URL = (name: string) => `/hdri/${name}.hdr`;
const SHIPPED = new Set(["overcast", "sunset", "warehouse"]);

/** The environment map a scene lights with: made or loaded once per HDRI, and swapped when it changes. */
export class EnvironmentMap {
  private key = "";
  private texture: THREE.Texture | null = null;
  /** Loads still running. */
  pending = 0;

  constructor(
    private scene: THREE.Scene,
    /** Asked for when a map is made: whoever owns it can swap it (the studio's tests do). */
    private pmrem: () => THREE.PMREMGenerator,
    private onChange: () => void,
    private onFail: (why: string) => void = () => {},
  ) {}

  apply(env: Scene["environment"], files: Files) {
    const { hdri, intensity, rotate } = env;
    const file = SHIPPED.has(hdri) ? { url: BUILT_IN_HDRI_URL(hdri), mtime: 0 } : hdri !== "studio" && hdri !== "none" ? files[hdri] : undefined;
    const key = file ? `${file.url}?v=${file.mtime}` : hdri;
    this.scene.environmentIntensity = intensity;
    this.scene.environmentRotation.set(0, rotate * DEG, 0);
    if (key === this.key) return;
    this.key = key;
    this.texture?.dispose();
    this.texture = null;
    this.scene.environment = null;
    if (hdri === "none") return;
    if (hdri === "studio") {
      const room = new RoomEnvironment();
      this.texture = this.pmrem().fromScene(room, 0.04).texture;
      room.dispose();
      this.scene.environment = this.texture;
      return;
    }
    if (!file) return;
    this.pending++;
    (/\.exr$/i.test(hdri) ? new EXRLoader() : new HDRLoader()).load(
      key,
      (hdr) => {
        this.pending--;
        if (this.key !== key) return hdr.dispose();
        this.texture = this.pmrem().fromEquirectangular(hdr).texture;
        hdr.dispose();
        this.scene.environment = this.texture;
        this.onChange();
      },
      undefined,
      () => {
        this.pending--;
        this.onFail(`couldn't load ${hdri}`);
      },
    );
  }

  dispose() {
    this.texture?.dispose();
    this.texture = null;
    this.key = "";
  }
}

/** A scene's look on the renderer: its tone mapping and exposure (in stops). */
export function applyLook(renderer: THREE.WebGLRenderer, look: Scene["look"]) {
  renderer.toneMapping = look.toneMapping === "pbr-neutral" ? THREE.NeutralToneMapping : THREE.NoToneMapping;
  renderer.toneMappingExposure = 2 ** look.exposure;
}

/**
 * A lighting setup's lights, environment and look, on a scene that isn't a
 * scene file: the model viewer's. Lights have no markers, and each directional
 * light's shadow is fitted to what `bounds` says is there.
 */
export class LightRig {
  readonly group = new THREE.Group();
  private lights = new Map<string, { type: Light["type"]; holder: THREE.Object3D }>();
  private env: EnvironmentMap;
  private pmrem: THREE.PMREMGenerator;

  constructor(
    private scene: THREE.Scene,
    private renderer: THREE.WebGLRenderer,
    onChange: () => void,
  ) {
    this.group.name = "lighting";
    scene.add(this.group);
    this.pmrem = new THREE.PMREMGenerator(renderer);
    this.env = new EnvironmentMap(scene, () => this.pmrem, onChange);
  }

  apply(lighting: Lighting, files: Files = {}) {
    for (const [name, def] of Object.entries(lighting.lights)) {
      let at = this.lights.get(name);
      if (!at || at.type !== def.type) {
        if (at) this.group.remove(at.holder);
        at = { type: def.type, holder: makeLight(def.type, false) };
        at.holder.name = name;
        this.group.add(at.holder);
        this.lights.set(name, at);
      }
      setLight(at.holder, def);
    }
    for (const [name, at] of this.lights) {
      if (lighting.lights[name]) continue;
      this.group.remove(at.holder);
      this.lights.delete(name);
    }
    this.env.apply(lighting.environment, files);
    applyLook(this.renderer, lighting.look);
  }

  /** Fits each directional light's shadow to `box` (the model, in world space). */
  fitShadows(box: THREE.Box3) {
    if (box.isEmpty()) return;
    this.group.updateMatrixWorld(true);
    for (const { holder } of this.lights.values()) {
      const light = holder.userData.light as THREE.Light;
      if (light instanceof THREE.DirectionalLight && light.castShadow) fitDirectionalShadow(light, box);
    }
  }

  dispose() {
    this.scene.remove(this.group);
    this.env.dispose();
    this.pmrem.dispose();
  }
}
