// A scene as one GLB, from the studio's own SceneView (issue #179): what the
// studio drew, so placement, shapes and materials can't drift from it.
//
// Each group part is a named node ("Floor 2", then "Kitchen" under it), each
// object a node named by its id, its extras `{ ...meta, geumul: { id, group?,
// source | build } }`: an object's `meta` at the top, as its USD prim's own
// customData has it (@formats, #179), ours under `geumul`. Lights go out as KHR_lights_punctual, aimed down their -Z as glTF
// has it; the camera as a glTF camera where the studio's framing puts it.
// Nothing of the editor goes out: grid, light markers, shadow catcher.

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
      if (k === "select" || k === "ownMaterial" || k === "light" || k === "marker") continue;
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
    plainUserData(copy);
    copy.name = name;
    const geumul: Record<string, unknown> = { id: name };
    if (def.group) geumul.group = def.group;
    if (def.source) geumul.source = def.source;
    if (def.build) geumul.build = JSON.parse(JSON.stringify(def.build));
    // its meta at the top of extras, as in its USD prim's customData; `geumul` is ours
    const meta = (def as { meta?: Record<string, unknown> }).meta;
    copy.userData = { ...copy.userData, ...(meta ? JSON.parse(JSON.stringify(meta)) : {}), geumul };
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

  const glb = (await new GLTFExporter().parseAsync(out, { binary: true, onlyVisible: true })) as ArrayBuffer;
  const bytes = new Uint8Array(glb);
  let text = "";
  for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return { glb: btoa(text), leftOut, objects, groups: groups.size, lights };
}
