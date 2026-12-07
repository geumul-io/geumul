// A model's bytes as three.js objects, by its format: glTF, STL, OBJ, or
// Collada (only as a robot's link meshes, web/src/studio/robot.ts). The
// viewer and the studio's scene (which draws thumbnails and `geumul render`)
// both read models through here, so a model looks the same in each. FBX and
// USD never get here: the server sends a GLB made of them in Blender
// (`…/v/:v?as=glb`).
//
// STL is taken as Z-up, as 3D printing and CAD write it, and stood Y-up; OBJ
// is Y-up as written. Neither says what its surfaces are made of, so they get
// the scene's default material (an OBJ's `usemtl` names stay on it).
// geumul-cli/src/geumul/scene/meshes.py reads them the same way for `inspect`.

import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { OBJLoader } from "three/addons/loaders/OBJLoader.js";
import { STLLoader } from "three/addons/loaders/STLLoader.js";
import { ColladaLoader } from "three/addons/loaders/ColladaLoader.js";
import { DEFAULT_MATERIAL } from "@/scene/validate.ts";

/** How a model's bytes are read. */
export type ModelFormat = "gltf" | "stl" | "obj" | "dae";

/** How to read a file, by its name or its format ("chair.stl", "stl"); glTF for everything else, including a converted model's GLB. */
export function formatOf(name: string): ModelFormat {
  const ext = name.split("?")[0].split(".").pop()?.toLowerCase();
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
  /** Stand a Z-up STL or Collada file up Y (the default, for a model on its own); false leaves it as written, as a robot's link draws it. */
  standUp?: boolean;
}

/** Reads a model's bytes. Throws as the loaders do when they can't. */
export async function parseModel(buf: ArrayBuffer, format: ModelFormat, { standUp = true }: ParseOptions = {}): Promise<ParsedModel> {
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
    const scene = new OBJLoader().parse(new TextDecoder().decode(buf));
    if (!scene.children.some((o) => o instanceof THREE.Mesh)) throw new Error("it has no faces");
    scene.traverse((o) => {
      // OBJLoader's materials are Phong, which the room's light doesn't reach: standard ones, named as the file names them
      if (o instanceof THREE.Mesh) o.material = Array.isArray(o.material) ? o.material.map((m) => plain(m.name)) : plain(o.material.name);
    });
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
export async function loadModel(url: string, format: ModelFormat, opts: ParseOptions = {}): Promise<ParsedModel> {
  if (format === "gltf") {
    // by URL, so a .gltf's buffers and textures beside it are found
    const gltf = await new GLTFLoader().loadAsync(url);
    return { scene: gltf.scene, animations: gltf.animations };
  }
  const res = await fetch(url);
  if (!res.ok) throw new Error(`the server said ${res.status}`);
  return parseModel(await res.arrayBuffer(), format, opts);
}
