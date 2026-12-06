import * as THREE from "three";
import { describe, expect, it, vi } from "vitest";
import { checkScene } from "@/scene/validate.ts";
import { SceneView } from "./scene-view";

/** A SceneView over a 40 m floor slab whose top is a millimetre under y = 0, as 3d-playground's floors are, and a sun. */
function stage() {
  const scene = new THREE.Scene();
  // No WebGL in tests: the view only needs somewhere to switch shadows on until it draws.
  const renderer = { shadowMap: { enabled: false, type: 0 } } as unknown as THREE.WebGLRenderer;
  const view = new SceneView(scene, renderer, () => {});
  // nor any sky to light it from, which takes a renderer to make
  (view as unknown as { pmrem: unknown }).pmrem = { fromScene: () => ({ texture: new THREE.Texture() }), dispose: () => {} };
  const { scene: data } = checkScene({
    geumul: 1,
    objects: { slab: { build: { primitive: "box", size: [40, 0.3, 24] }, at: [0, -0.151, 0] } },
    lights: { sun: { type: "directional", direction: [-0.45, -2.2, -0.7], shadow: true } },
  });
  view.apply(data!, {});
  const camera = new THREE.PerspectiveCamera(40, 1.5, 0.1, 500);
  /** What three does before it draws a frame from `camera`. */
  const draw = () => scene.onBeforeRender(renderer, scene, camera, undefined as never, undefined as never, undefined as never);
  let sun: THREE.DirectionalLight | undefined;
  let catcher: THREE.Mesh | undefined;
  scene.traverse((o) => {
    if (o instanceof THREE.DirectionalLight) sun = o;
    if (o instanceof THREE.Mesh && o.material instanceof THREE.ShadowMaterial) catcher = o;
  });
  return { view, camera, draw, sun: sun!, catcher: catcher! };
}

describe("the shadows, as the camera moves", () => {
  it("orbiting never fits them again, nor moves the shadow camera", () => {
    const { view, camera, draw, sun } = stage();
    camera.position.set(30, 20, 30);
    draw();
    const cam = sun.shadow.camera;
    const before = [cam.left, cam.right, cam.top, cam.bottom, cam.near, cam.far, ...cam.position.toArray(), sun.shadow.mapSize.x];
    const fit = vi.spyOn(view as unknown as { fitShadows: () => void }, "fitShadows");
    for (let a = 0; a < Math.PI * 2; a += 0.05) {
      camera.position.set(40 * Math.sin(a), 10 + 20 * Math.cos(a * 3), 40 * Math.cos(a));
      camera.lookAt(0, 0, 0);
      draw();
    }
    expect(fit).not.toHaveBeenCalled();
    expect([cam.left, cam.right, cam.top, cam.bottom, cam.near, cam.far, ...cam.position.toArray(), sun.shadow.mapSize.x]).toEqual(before);
  });

  it("the shadow catcher lies under a floor drawn at y = 0, far enough to stay hidden, and writes no depth", () => {
    const { draw, catcher } = stage();
    draw();
    // the slab's top is at -1 mm; a 40 m scene puts the catcher 4 cm down, well clear of it
    expect(catcher.position.y).toBeLessThan(-0.001 - 0.02);
    expect(catcher.position.y).toBeGreaterThan(-0.1);
    expect((catcher.material as THREE.Material).depthWrite).toBe(false);
  });
});
