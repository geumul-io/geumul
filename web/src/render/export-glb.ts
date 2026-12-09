// A scene as one GLB, from the studio's own SceneView (issue #179): what the
// studio drew, so placement, shapes and materials can't drift from it.
//
// Each group part is a named node ("Floor 2", then "Kitchen" under it), each
// object a node named by its id, its extras `{ ...meta, geumul: { id, group?,
// source | build } }`: an object's `meta` at the top, as its USD prim's own
// customData has it (#203), ours under `geumul`. Lights go out as
// KHR_lights_punctual, aimed down their -Z as glTF has it; the camera as a glTF camera where the studio's framing puts it.
// Nothing of the editor goes out: grid, light markers, shadow catcher.
//
// Like content is written once (#214): geometry with the same vertices, and images
// with the same pixels, become one before GLTFExporter runs, and it writes an object
// it has seen once. A model's animation clips (the studio holds them in userData) aren't
// copied into extras: glTF's own animations would bind to one instance's bones, so
// they're left out and said once a model.

import * as THREE from "three";
import { GLTFExporter } from "three/addons/exporters/GLTFExporter.js";
import { groupPath, type Scene } from "@/scene/types.ts";
import type { SceneView } from "@/studio/scene-view";

export interface ExportCamera {
  position: [number, number, number];
  target: [number, number, number];
  /** Vertical, degrees. */
  fov: number;
  aspect: number;
}

export interface ExportResult {
  /** Base64 GLB. */
  glb: string;
  /** What the file doesn't have, one line each: "lamp: hidden". */
  leftOut: string[];
  objects: number;
  groups: number;
  lights: number;
}

/** Keeps what JSON can hold of a node's userData: GLTFExporter writes it as extras, and the studio's (a material, a selection key) isn't the file's. */
function plainUserData(root: THREE.Object3D) {
  root.traverse((o) => {
    const kept: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(o.userData)) {
      if (k === "select" || k === "ownMaterial" || k === "light" || k === "marker" || k === "animations") continue;
      if (v === null || ["string", "number", "boolean"].includes(typeof v)) kept[k] = v;
      else if (typeof v === "object" && (Array.isArray(v) || Object.getPrototypeOf(v) === Object.prototype)) {
        try {
          kept[k] = JSON.parse(JSON.stringify(v));
        } catch {
          // not JSON: not the file's
        }
      }
    }
    o.userData = kept;
  });
}

/** FNV-1a over an array's bytes, as a key part; equal keys are compared in full after. */
function hashBytes(view: ArrayBufferView, h = 0x811c9dc5): number {
  const b = new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
  for (let i = 0; i < b.length; i++) h = Math.imul(h ^ b[i], 0x01000193);
  return h >>> 0;
}

function sameBytes(a: ArrayBufferView, b: ArrayBufferView): boolean {
  if (a.byteLength !== b.byteLength || a.constructor !== b.constructor) return false;
  const x = new Uint8Array(a.buffer, a.byteOffset, a.byteLength);
  const y = new Uint8Array(b.buffer, b.byteOffset, b.byteLength);
  for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return false;
  return true;
}

/** What makes two geometries write the same: attributes (with morphs), index, groups. */
function geometryParts(g: THREE.BufferGeometry): { key: string; arrays: ArrayBufferView[] } {
  const arrays: ArrayBufferView[] = [];
  const shape: unknown[] = [];
  const attr = (name: string, a: THREE.BufferAttribute | THREE.InterleavedBufferAttribute) => {
    if (a instanceof THREE.InterleavedBufferAttribute) {
      shape.push(name, "interleaved", a.data.stride, a.offset, a.itemSize, a.normalized, a.count);
      arrays.push(a.data.array);
    } else {
      shape.push(name, a.itemSize, a.normalized, a.count);
      arrays.push(a.array);
    }
  };
  for (const name of Object.keys(g.attributes).sort()) attr(name, g.attributes[name]);
  const morphs = g.morphAttributes as Record<string, (THREE.BufferAttribute | THREE.InterleavedBufferAttribute)[]>;
  for (const name of Object.keys(morphs).sort()) morphs[name].forEach((a, i) => attr(`${name}.${i}`, a));
  if (g.index) attr("index", g.index);
  shape.push(g.groups, g.morphTargetsRelative, g.drawRange);
  const hashes = arrays.map((a) => hashBytes(a));
  return { key: JSON.stringify([shape, hashes]), arrays };
}

/** Geometry with the same content becomes one object, so GLTFExporter writes it once. */
export function shareGeometry(root: THREE.Object3D): number {
  const seen = new Map<string, { geometry: THREE.BufferGeometry; arrays: ArrayBufferView[] }[]>();
  const done = new Map<THREE.BufferGeometry, THREE.BufferGeometry>();
  let shared = 0;
  root.traverse((o) => {
    if (!(o instanceof THREE.Mesh || o instanceof THREE.Line || o instanceof THREE.Points)) return;
    const g = o.geometry as THREE.BufferGeometry;
    let one = done.get(g);
    if (!one) {
      const { key, arrays } = geometryParts(g);
      const alike = seen.get(key) ?? [];
      one = alike.find((c) => c.arrays.length === arrays.length && c.arrays.every((a, i) => sameBytes(a, arrays[i])))?.geometry;
      if (!one) {
        alike.push({ geometry: g, arrays });
        seen.set(key, alike);
        one = g;
      }
      done.set(g, one);
    }
    if (one !== g) {
      o.geometry = one;
      shared++;
    }
  });
  return shared;
}

const TEXTURE_SLOTS = ["map", "normalMap", "roughnessMap", "metalnessMap", "aoMap", "emissiveMap", "alphaMap", "bumpMap", "displacementMap", "lightMap", "clearcoatMap", "clearcoatNormalMap", "clearcoatRoughnessMap", "sheenColorMap", "sheenRoughnessMap", "specularColorMap", "specularIntensityMap", "transmissionMap", "thicknessMap", "iridescenceMap", "iridescenceThicknessMap", "anisotropyMap"] as const;

/** An image's pixels, where they can be read: a DataTexture's data, or drawn to a canvas in the browser. */
function pixels(image: unknown): ArrayBufferView | null {
  const im = image as { data?: ArrayBufferView; width?: number; height?: number };
  if (!im || !im.width || !im.height) return null;
  if (im.data && ArrayBuffer.isView(im.data)) return im.data;
  if (typeof OffscreenCanvas === "undefined") return null;
  try {
    const c = new OffscreenCanvas(im.width, im.height);
    const ctx = c.getContext("2d");
    if (!ctx) return null;
    ctx.drawImage(image as CanvasImageSource, 0, 0);
    return ctx.getImageData(0, 0, im.width, im.height).data;
  } catch {
    return null; // not drawable here: it stays as it is
  }
}

/** Textures whose images have the same pixels share one image, so GLTFExporter writes it once. */
export function shareImages(root: THREE.Object3D): number {
  const seen = new Map<string, { image: unknown; data: ArrayBufferView }[]>();
  const done = new Map<unknown, unknown>();
  let shared = 0;
  const one = (image: unknown): unknown => {
    if (done.has(image)) return done.get(image);
    let found = image;
    const data = pixels(image);
    if (data) {
      const im = image as { width: number; height: number };
      const key = `${im.width}x${im.height}:${hashBytes(data)}`;
      const alike = seen.get(key) ?? [];
      const same = alike.find((c) => sameBytes(c.data, data));
      if (same) found = same.image;
      else seen.set(key, [...alike, { image, data }]);
    }
    done.set(image, found);
    return found;
  };
  const textures = new Set<THREE.Texture>();
  root.traverse((o) => {
    const m = (o as THREE.Mesh).material;
    for (const mat of Array.isArray(m) ? m : m ? [m] : []) {
      for (const slot of TEXTURE_SLOTS) {
        const t = (mat as unknown as Record<string, unknown>)[slot];
        if (t instanceof THREE.Texture) textures.add(t);
      }
    }
  });
  for (const t of textures) {
    const image = one(t.image);
    if (image !== t.image) {
      // the exporter keys images by the image object, so pointing at the first is enough
      t.source = new THREE.Source(image);
      shared++;
    }
  }
  return shared;
}

/** A texture whose image didn't load has none, and GLTFExporter refuses the whole file for
 *  it. Such a slot is left empty on a copy of the material (the studio's materials are
 *  shared), and said once a material. */
export function dropUnloaded(root: THREE.Object3D, leftOut: string[]): void {
  const copies = new Map<THREE.Material, THREE.Material>();
  const fix = (mat: THREE.Material): THREE.Material => {
    const own = mat as unknown as Record<string, unknown>;
    const empty = TEXTURE_SLOTS.filter((slot) => own[slot] instanceof THREE.Texture && !(own[slot] as THREE.Texture).image);
    if (!empty.length) return mat;
    let copy = copies.get(mat);
    if (!copy) {
      copy = mat.clone();
      for (const slot of empty) (copy as unknown as Record<string, unknown>)[slot] = null;
      copies.set(mat, copy);
      leftOut.push(`material ${mat.name || "(unnamed)"}: its ${empty.join(", ")}, which didn't load`);
    }
    return copy;
  };
  root.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.material) return;
    m.material = Array.isArray(m.material) ? m.material.map(fix) : fix(m.material);
  });
}

/** A light as glTF has it: at the light's world place, aimed down its own -Z at what it lit in the studio. */
function exportLight(name: string, holder: THREE.Object3D): THREE.Light | null {
  const lit = holder.userData.light as THREE.PointLight | THREE.SpotLight | THREE.DirectionalLight | undefined;
  if (!lit) return null;
  holder.updateMatrixWorld(true);
  const at = lit.getWorldPosition(new THREE.Vector3());
  let out: THREE.Light;
  if (lit instanceof THREE.PointLight) {
    out = new THREE.PointLight(lit.color, lit.intensity, lit.distance, lit.decay);
  } else if (lit instanceof THREE.SpotLight) {
    out = new THREE.SpotLight(lit.color, lit.intensity, lit.distance, lit.angle, lit.penumbra, lit.decay);
  } else {
    out = new THREE.DirectionalLight(lit.color, lit.intensity);
  }
  out.name = name;
  out.position.copy(at);
  if (lit instanceof THREE.SpotLight || lit instanceof THREE.DirectionalLight) {
    const target = lit.target.getWorldPosition(new THREE.Vector3());
    // a light's lookAt turns its -Z to the point, as a camera's does
    out.lookAt(target);
    const aim = (out as THREE.SpotLight | THREE.DirectionalLight).target;
    aim.position.set(0, 0, -1);
    out.add(aim);
  }
  return out;
}

export async function exportScene(view: SceneView, data: Scene, camera: ExportCamera | null): Promise<ExportResult> {
  const out = new THREE.Scene();
  out.name = "scene";
  const leftOut: string[] = [];
  const groups = new Map<string, THREE.Object3D>();
  const parentFor = (group: string | undefined): THREE.Object3D => {
    let parent: THREE.Object3D = out;
    const parts = groupPath(group);
    for (let i = 0; i < parts.length; i++) {
      const path = parts.slice(0, i + 1).join(" / ");
      let g = groups.get(path);
      if (!g) {
        g = new THREE.Group();
        g.name = parts[i];
        g.userData = { geumul: { group: path } };
        parent.add(g);
        groups.set(path, g);
      }
      parent = g;
    }
    return parent;
  };

  view.root.updateMatrixWorld(true);
  let objects = 0;
  const animated = new Set<string>();
  for (const [name, def] of Object.entries(data.objects)) {
    if (!def.visible) {
      leftOut.push(`${name}: hidden`);
      continue;
    }
    const shown = view.objectFor(`objects.${name}`);
    if (!shown || shown.children.length === 0) {
      leftOut.push(`${name}: ${def.source ?? "it"} didn't load`);
      continue;
    }
    let copy: THREE.Object3D;
    try {
      copy = shown.clone(true);
    } catch (e) {
      leftOut.push(`${name}: couldn't be copied (${(e as Error).message})`);
      continue;
    }
    copy.traverse((o) => {
      const clips = o.userData.animations as THREE.AnimationClip[] | undefined;
      const model = def.source ?? name;
      if (Array.isArray(clips) && clips.length && !animated.has(model)) {
        animated.add(model);
        leftOut.push(`${model}: its animation (${clips.map((c) => c.name || "unnamed").join(", ")}), as glTF would bind it to one of its copies`);
      }
    });
    plainUserData(copy);
    copy.name = name;
    const geumul: Record<string, unknown> = { id: name };
    if (def.group) geumul.group = def.group;
    if (def.source) geumul.source = def.source;
    if (def.build) geumul.build = JSON.parse(JSON.stringify(def.build));
    // its meta at the top of extras, as in its USD prim's customData; `geumul` is ours
    copy.userData = { ...copy.userData, ...(def.meta ? JSON.parse(JSON.stringify(def.meta)) : {}), geumul };
    // groups have no transform of their own, so the object's own is its place
    parentFor(def.group).add(copy);
    objects++;
  }

  let lights = 0;
  for (const name of Object.keys(data.lights)) {
    const holder = view.objectFor(`lights.${name}`);
    const light = holder && exportLight(name, holder);
    if (!light) continue;
    light.userData = { geumul: { id: name } };
    out.add(light);
    lights++;
  }

  if (camera) {
    const cam = new THREE.PerspectiveCamera(camera.fov, camera.aspect, 0.01, 1000);
    cam.name = "camera";
    cam.position.set(...camera.position);
    cam.lookAt(new THREE.Vector3(...camera.target));
    out.add(cam);
  }

  if (data.environment.hdri !== "none") leftOut.push(`the environment's image (${data.environment.hdri}): glTF has none`);

  dropUnloaded(out, leftOut);
  shareGeometry(out);
  shareImages(out);
  const glb = (await new GLTFExporter().parseAsync(out, { binary: true, onlyVisible: true })) as ArrayBuffer;
  const bytes = new Uint8Array(glb);
  let text = "";
  for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return { glb: btoa(text), leftOut, objects, groups: groups.size, lights };
}
