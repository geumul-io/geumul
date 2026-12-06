// X-ray (the keymap's X): every surface of a model or a scene drawn
// see-through, so what's inside or behind shows. Shared by the viewer and the
// studio.
//
// It swaps each mesh's material for a see-through copy, and back. The studio
// reassigns materials whenever the scene changes, so this keeps no memory per
// mesh: it reads what each mesh wears now, and is run again after a change.
// One copy per source material, refreshed from it each time, so an edit to the
// material shows through the x-ray too.
//
// Without stripes (Julia, 8d4c2c21: "insane visual tearing … like stripes"):
// a see-through surface writes no depth, draws its front faces only (two-sided,
// a surface's back and front blend in whatever order its triangles come, which
// changes as the camera moves), and the mesh neither casts nor takes shadows
// (the speckle a shadow map leaves on faces it can't resolve, hidden behind
// opaque surfaces, shows through every see-through layer and crawls as the
// camera moves). Each mesh's shadow flags come back when x-ray goes off.

import * as THREE from "three";

/** How much of a surface still shows. */
export const XRAY_OPACITY = 0.28;

const copies = new WeakMap<THREE.Material, THREE.Material>();

function seeThrough(source: THREE.Material): THREE.Material {
  let copy = copies.get(source);
  if (!copy) {
    copy = source.clone();
    copies.set(source, copy);
  }
  copy.copy(source);
  copy.transparent = true;
  copy.opacity = XRAY_OPACITY * source.opacity;
  copy.depthWrite = false;
  copy.side = THREE.FrontSide;
  copy.userData = { ...copy.userData, xraySource: source };
  copy.needsUpdate = true;
  return copy;
}

function sourceOf(m: THREE.Material): THREE.Material {
  return (m.userData.xraySource as THREE.Material | undefined) ?? m;
}

/** Whether a material is one of x-ray's see-through copies. */
export function isXray(m: THREE.Material): boolean {
  return m.userData.xraySource !== undefined;
}

/** Put every mesh under `root` into x-ray, or take it out. Markers (a light's, a camera's) are left as they are. */
export function setXray(root: THREE.Object3D, on: boolean): void {
  root.traverse((o) => {
    if (!(o instanceof THREE.Mesh) || o.userData.marker) return;
    const swap = (m: THREE.Material) => (on ? seeThrough(sourceOf(m)) : sourceOf(m));
    o.material = Array.isArray(o.material) ? o.material.map(swap) : swap(o.material);
    const kept = o.userData.xrayShadows as [boolean, boolean] | undefined;
    if (on && !kept) {
      o.userData.xrayShadows = [o.castShadow, o.receiveShadow];
      o.castShadow = o.receiveShadow = false;
    } else if (!on && kept) {
      [o.castShadow, o.receiveShadow] = kept;
      delete o.userData.xrayShadows;
    }
  });
}
