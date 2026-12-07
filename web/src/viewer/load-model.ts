// A model's bytes as three.js objects, by its format: glTF, STL, OBJ, or
// Collada (only as a robot's link meshes, web/src/studio/robot.ts). The
// viewer and the studio's scene (which draws thumbnails and `geumul render`)
// both read models through here, so a model looks the same in each. FBX never
// gets here: the server sends a GLB made of it in Blender (`…/v/:v?as=glb`).
// USD comes flattened by the server into one USDZ (`?as=usdz`), which
// three.js's USDLoader reads; when it can't, or finds no meshes, the model is
// read from the GLB Blender makes of it instead (`fallback`).
//
// STL is taken as Z-up, as 3D printing and CAD write it, and stood Y-up; OBJ
// is Y-up as written. An STL says nothing of its surfaces, so it gets the
// scene's default material. An OBJ's `mtllib` files give its materials their
// color, shine, see-through and textures, read from the project's files only
// (`beside`, the OBJ's folder in the files route); a material they don't name
// is the default, under its `usemtl` name.
// geumul-cli/src/geumul/scene/meshes.py reads them the same way for `inspect`.

import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { MTLLoader } from "three/addons/loaders/MTLLoader.js";
import { OBJLoader } from "three/addons/loaders/OBJLoader.js";
import { STLLoader } from "three/addons/loaders/STLLoader.js";
import { ColladaLoader } from "three/addons/loaders/ColladaLoader.js";
import { USDLoader } from "three/addons/loaders/USDLoader.js";
import { DEFAULT_MATERIAL } from "@/scene/validate.ts";

/** How a model's bytes are read. */
export type ModelFormat = "gltf" | "stl" | "obj" | "dae" | "usd";

const USD = new Set(["usd", "usda", "usdc", "usdz"]);

/** How to read a file, by its name or its format ("chair.stl", "stl"); glTF for everything else, including a converted model's GLB. */
export function formatOf(name: string): ModelFormat {
  const ext = name.split("?")[0].split(".").pop()?.toLowerCase();
  if (ext && USD.has(ext) && !/[?&]as=glb\b/.test(name)) return "usd";
  return ext === "stl" || ext === "obj" || ext === "dae" ? ext : "gltf";
}

export interface ParsedModel {
  scene: THREE.Group;
  animations: THREE.AnimationClip[];
}

function plain(name = ""): THREE.MeshStandardMaterial {
  return new THREE.MeshStandardMaterial({ name, color: DEFAULT_MATERIAL.baseColor, roughness: DEFAULT_MATERIAL.roughness, metalness: DEFAULT_MATERIAL.metallic });
}

export interface ParseOptions {
  /** For an OBJ: its folder in the project's files route ("/api/projects/p/files/models/"), where its MTL files and their textures are read from. Without it, its materials are the default. */
  beside?: string;
  /** Stand a Z-up STL or Collada file up Y (the default, for a model on its own); false leaves it as written, as a robot's link draws it. */
  standUp?: boolean;
  /** For a USD: where to read it from instead (the GLB Blender makes, `?as=glb`) when USDLoader can't, or finds no meshes. */
  fallback?: string;
}

/** A USD's GLB, for the URL its flattened USDZ came from: `…?as=usdz` → `…?as=glb`. */
export function glbOf(url: string): string {
  return /[?&]as=usdz\b/.test(url) ? url.replace(/([?&]as=)usdz\b/, "$1glb") : `${url}${url.includes("?") ? "&" : "?"}as=glb`;
}

function readUsd(buf: ArrayBuffer): Promise<THREE.Group> {
  return new Promise((resolve, reject) => {
    try {
      // onLoad waits for its textures, so a picture taken once it's ready has them
      new USDLoader().parse(buf, "", resolve, (e: unknown) => reject(e instanceof Error ? e : new Error(String(e))));
    } catch (e) {
      reject(e instanceof Error ? e : new Error(String(e)));
    }
  });
}

function hasMesh(scene: THREE.Object3D): boolean {
  let found = false;
  scene.traverse((o) => { if ((o as THREE.Mesh).isMesh) found = true; });
  return found;
}

/** A file named in an OBJ or MTL, as a URL inside the project's files route; null for one outside it (an absolute path, a URL, or `..` past the top). */
export function besideUrl(name: string, folder: string): string | null {
  const here = new URL(folder, "http://geumul.invalid/");
  const top = here.pathname.indexOf("/files/");
  const n = name.trim().replace(/\\/g, "/");
  if (top < 0 || !n || n.startsWith("/") || /^[a-z][a-z0-9+.-]*:/i.test(n)) return null;
  const encoded = n.split("/").map((p) => (p === "." || p === ".." ? p : encodeURIComponent(p))).join("/");
  const url = new URL(encoded, here);
  if (url.origin !== here.origin || !url.pathname.startsWith(here.pathname.slice(0, top + "/files/".length))) return null;
  return here.origin === "http://geumul.invalid" ? url.pathname : url.href;
}

/** Blinn-Phong's shine (an MTL's Ns) as a roughness, the usual way round. */
const roughnessOf = (ns: number) => Math.min(1, Math.max(0.05, Math.sqrt(2 / (ns + 2))));

type MaterialInfo = Record<string, unknown>;
type Library = { creator: MTLLoader.MaterialCreator; info: Record<string, MaterialInfo> };

/** Textures an OBJ's materials load, so a picture waits for them: `done` settles once every one started has loaded or failed. */
class Textures {
  started = 0;
  readonly manager = new THREE.LoadingManager();
  readonly done = new Promise<void>((resolve) => (this.manager.onLoad = resolve));
}

/** The MTL files an OBJ names, read from inside the project. Their textures load through `textures` as their materials are made. */
async function libraries(text: string, beside: string, textures: Textures): Promise<Library[]> {
  const names = [...text.matchAll(/^[ \t]*mtllib[ \t]+(.+?)[ \t]*$/gm)].map((m) => m[1]);
  const libs: Library[] = [];
  for (const name of names) {
    const url = besideUrl(name, beside);
    if (!url) continue;
    const res = await fetch(url).catch(() => null);
    if (!res?.ok) continue;
    const folder = url.slice(0, url.lastIndexOf("/") + 1);
    // each texture is a file beside its MTL, in the project; anything else isn't fetched
    const own = new THREE.LoadingManager();
    own.setURLModifier((u) => besideUrl(u, folder) ?? "data:,");
    own.itemStart = (u) => { textures.started++; textures.manager.itemStart(u); };
    own.itemEnd = (u) => textures.manager.itemEnd(u);
    own.itemError = (u) => textures.manager.itemError(u);
    const creator = new MTLLoader(own).parse(await res.text(), "");
    libs.push({ creator, info: creator.materialsInfo as Record<string, MaterialInfo> });
  }
  return libs;
}

/** An MTL material as a standard one, which the room's light reaches (MTLLoader's are Phong). */
function fromMtl(name: string, libs: Library[]): THREE.MeshStandardMaterial | null {
  const lib = libs.find((l) => name in l.info);
  if (!lib) return null;
  const phong = lib.creator.create(name) as THREE.MeshPhongMaterial;
  const ns = Number(lib.info[name].ns);
  const m = new THREE.MeshStandardMaterial({
    name,
    color: phong.color,
    map: phong.map,
    normalMap: phong.normalMap,
    emissive: phong.emissive,
    emissiveMap: phong.emissiveMap,
    alphaMap: phong.alphaMap,
    opacity: phong.opacity,
    transparent: phong.transparent,
    roughness: Number.isFinite(ns) ? roughnessOf(ns) : DEFAULT_MATERIAL.roughness,
    metalness: 0,
  });
  phong.dispose();
  return m;
}

/** Reads a model's bytes. Throws as the loaders do when they can't. */
export async function parseModel(buf: ArrayBuffer, format: ModelFormat, { beside, standUp = true, fallback }: ParseOptions = {}): Promise<ParsedModel> {
  if (format === "usd") {
    let why = "it has no meshes three.js can read";
    try {
      const scene = await readUsd(buf);
      if (hasMesh(scene)) return { scene, animations: [] };
    } catch (e) {
      why = (e as Error).message;
    }
    if (!fallback) throw new Error(why);
    const gltf = await new GLTFLoader().loadAsync(fallback);
    return { scene: gltf.scene, animations: gltf.animations };
  }
  if (format === "stl") {
    const geometry = new STLLoader().parse(buf);
    if (standUp) geometry.rotateX(-Math.PI / 2);
    if (!geometry.attributes.normal) geometry.computeVertexNormals();
    const material = plain();
    // a binary STL may color its faces (geometry.hasColors)
    if ((geometry as THREE.BufferGeometry & { hasColors?: boolean }).hasColors) material.vertexColors = true;
    const scene = new THREE.Group();
    scene.add(new THREE.Mesh(geometry, material));
    return { scene, animations: [] };
  }
  if (format === "obj") {
    const text = new TextDecoder().decode(buf);
    const scene = new OBJLoader().parse(text);
    if (!scene.children.some((o) => o instanceof THREE.Mesh)) throw new Error("it has no faces");
    const textures = new Textures();
    const libs = beside ? await libraries(text, beside, textures) : [];
    const made = new Map<string, THREE.Material>();
    const look = (old: THREE.Material) => {
      if (!made.has(old.name)) made.set(old.name, fromMtl(old.name, libs) ?? plain(old.name));
      old.dispose();
      return made.get(old.name)!;
    };
    scene.traverse((o) => {
      // OBJLoader's own materials are Phong, which the room's light doesn't reach: standard ones, from the MTL or the default
      if (o instanceof THREE.Mesh) o.material = Array.isArray(o.material) ? o.material.map(look) : look(o.material);
    });
    // a picture (thumbnail, render) is taken once the model is ready, so its textures are in it
    if (textures.started) await textures.done;
    return { scene, animations: [] };
  }
  if (format === "dae") {
    const dae = new ColladaLoader().parse(new TextDecoder().decode(buf), "");
    if (!dae) throw new Error("it isn't a Collada file three.js can read");
    // ColladaLoader turns a Z-up file Y-up; a robot's link takes it as written
    if (!standUp) dae.scene.rotation.set(0, 0, 0);
    const scene = new THREE.Group();
    scene.add(dae.scene);
    return { scene, animations: dae.scene.animations };
  }
  const gltf = await new GLTFLoader().parseAsync(buf, "");
  return { scene: gltf.scene, animations: gltf.animations };
}

/** Fetches and reads a model, for the studio's scene, which loads by URL. */
export async function loadModel(url: string, format: ModelFormat, options: ParseOptions = {}): Promise<ParsedModel> {
  if (format === "gltf") {
    // by URL, so a .gltf's buffers and textures beside it are found
    const gltf = await new GLTFLoader().loadAsync(url);
    return { scene: gltf.scene, animations: gltf.animations };
  }
  const res = await fetch(url);
  if (!res.ok) throw new Error(`the server said ${res.status}`);
  return parseModel(await res.arrayBuffer(), format, options);
}
