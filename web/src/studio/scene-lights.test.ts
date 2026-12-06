import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { aimDirectional, fitDirectionalShadow } from "./scene-view";

/** A directional light as the studio builds one: the light and its target in a holder, the holder in the scene. */
function sun(direction: [number, number, number]) {
  const scene = new THREE.Scene();
  const holder = new THREE.Group();
  const light = new THREE.DirectionalLight();
  holder.add(light, light.target);
  scene.add(holder);
  aimDirectional(holder, light, direction);
  scene.updateMatrixWorld(true);
  return { light, holder };
}

describe("aimDirectional", () => {
  it("sends the light along the scene's direction", () => {
    for (const d of [[-0.4, -1, -0.3], [-0.45, -2.2, -0.7], [0, -1, 0.001], [1, -0.2, 0]] as [number, number, number][]) {
      const { light } = sun(d);
      const travel = light.target.getWorldPosition(new THREE.Vector3()).sub(light.getWorldPosition(new THREE.Vector3())).normalize();
      const want = new THREE.Vector3(...d).normalize();
      expect(travel.distanceTo(want)).toBeLessThan(1e-6);
    }
  });
});

describe("fitDirectionalShadow", () => {
  /** Whether a world point lands inside the light's shadow camera, as three positions it to draw the map. */
  function insideShadow(light: THREE.DirectionalLight, p: THREE.Vector3) {
    light.shadow.updateMatrices(light);
    const cam = light.shadow.camera;
    const ndc = p.clone().applyMatrix4(cam.matrixWorldInverse).applyMatrix4(cam.projectionMatrix);
    return Math.abs(ndc.x) <= 1 && Math.abs(ndc.y) <= 1 && Math.abs(ndc.z) <= 1;
  }

  it("takes in a 40 m floor and its shadow on the ground, though the light is 6 m from the origin", () => {
    const { light } = sun([-0.45, -2.2, -0.7]);
    const box = new THREE.Box3(new THREE.Vector3(-20.3, -0.3, -12.3), new THREE.Vector3(20.3, 3, 12.3));
    fitDirectionalShadow(light, box);
    for (const x of [box.min.x, box.max.x]) for (const y of [box.min.y, box.max.y]) for (const z of [box.min.z, box.max.z]) {
      const corner = new THREE.Vector3(x, y, z);
      expect(insideShadow(light, corner), `corner ${corner.toArray()}`).toBe(true);
      // Where the top corner's shadow lands.
      const travel = new THREE.Vector3(-0.45, -2.2, -0.7).normalize();
      if (y > 0) expect(insideShadow(light, corner.clone().addScaledVector(travel, -y / travel.y))).toBe(true);
    }
    expect(light.shadow.mapSize.x).toBe(2048);
  });

  it("keeps a small scene's box tight", () => {
    const { light } = sun([-0.4, -1, -0.3]);
    fitDirectionalShadow(light, new THREE.Box3(new THREE.Vector3(-0.3, 0, -0.3), new THREE.Vector3(0.3, 1, 0.3)));
    const cam = light.shadow.camera;
    expect(cam.right - cam.left).toBeLessThan(3);
    expect(cam.top - cam.bottom).toBeLessThan(3);
    expect(light.shadow.mapSize.x).toBe(1024);
  });
});
