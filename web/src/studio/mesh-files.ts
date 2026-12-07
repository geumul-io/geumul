// Model files three.js reads, picked by extension: glTF, STL, OBJ and Collada.
// One loader for each, and each file fetched once however many objects draw it;
// every caller gets its own copy, sharing the geometry. Units and up axis are
// as the file writes them: a caller turns them (a URDF's links are z-up).

import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { STLLoader } from "three/addons/loaders/STLLoader.js";
import { OBJLoader } from "three/addons/loaders/OBJLoader.js";
import { ColladaLoader } from "three/addons/loaders/ColladaLoader.js";
import { clone as cloneSkinned } from "three/addons/utils/SkeletonUtils.js";

/** The kinds loadMesh reads (geumul-cli's MESH_KINDS says the same). */
export const MESH_EXTS = [".glb", ".gltf", ".stl", ".obj", ".dae"] as const;

/** A file's extension, lowercased, from a URL that may carry ?v=…: "models/a.STL?v=3" → ".stl". */
export function extOf(url: string): string {
  const path = url.split(/[?#]/)[0];
  const dot = path.lastIndexOf(".");
  return dot < 0 ? "" : path.slice(dot).toLowerCase();
}

const cache = new Map<string, Promise<THREE.Object3D>>();

/** Every mesh it holds is shared with the cache: a copy must never dispose them. */
function markShared(o: THREE.Object3D) {
  o.traverse((x) => {
    if (x instanceof THREE.Mesh) x.geometry.userData.shared = true;
  });
}

function load(url: string, ext: string): Promise<THREE.Object3D> {
  switch (ext) {
    case ".glb":
    case ".gltf":
      return new GLTFLoader().loadAsync(url).then((g) => {
        g.scene.userData.animations = g.animations;
        return g.scene;
      });
    case ".stl":
      return new STLLoader().loadAsync(url).then((geometry) => {
        // STL has no materials; the caller's stands in (urdf-loader passes the link's <material>)
        const mesh = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial());
        mesh.userData.noMaterial = true;
        return mesh;
      });
    case ".obj":
      return new OBJLoader().loadAsync(url);
    case ".dae":
      return new ColladaLoader().loadAsync(url).then((c) => {
        if (!c) throw new Error("it isn't a Collada file three.js can read");
        return c.scene;
      });
    default:
      return Promise.reject(new Error(`${ext || "a file with no extension"} isn't a model kind the studio reads`));
  }
}

/** The file at `url` as its own copy; `ext` names the kind when the URL doesn't end in one. */
export async function loadMesh(url: string, ext = extOf(url)): Promise<THREE.Object3D> {
  let promise = cache.get(url);
  if (!promise) {
    promise = load(url, ext).then((o) => {
      markShared(o);
      return o;
    });
    cache.set(url, promise);
    promise.catch(() => cache.delete(url));
  }
  const original = await promise;
  const copy = cloneSkinned(original);
  copy.userData = { ...original.userData };
  copy.traverse((x) => {
    if (x instanceof THREE.Mesh) x.castShadow = x.receiveShadow = true;
  });
  return copy;
}
