import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { describe, expect, it } from "vitest";
import { checkScene } from "@/scene/validate.ts";
import { SceneView } from "@/studio/scene-view";
import { exportScene } from "./export-glb.ts";

/** The studio's scene, as the render page builds it (no WebGL here: the renderer and environment stood in for). */
function studio(raw: unknown) {
  const renderer = { shadowMap: { enabled: false, type: 0 } } as unknown as THREE.WebGLRenderer;
  const v = new SceneView(new THREE.Scene(), renderer, () => {});
  (v as unknown as { pmrem: unknown }).pmrem = { fromScene: () => ({ texture: new THREE.Texture() }), dispose: () => {} };
  const { scene } = checkScene(raw);
  v.apply(scene!, {});
  return { v, scene: scene! };
}

async function read(base64: string) {
  const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
  return new GLTFLoader().parseAsync(bytes.buffer, "");
}

/** The GLB's own JSON chunk: its node names as written, before a loader changes them. */
function json(base64: string): { nodes: { name?: string; children?: number[]; extras?: unknown }[] } {
  const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
  const length = new DataView(bytes.buffer).getUint32(12, true);
  return JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + length)));
}

/** A name as three's GLTFLoader gives it a node: "Floor 2" is Floor_2 there. */
const named = (name: string) => THREE.PropertyBinding.sanitizeNodeName(name);

const RAW = {
  geumul: 1,
  units: "cm",
  materials: { oak: { baseColor: "#b08050", roughness: 0.6 } },
  objects: {
    "Table top": { build: { primitive: "box", size: [100, 4, 60] }, at: [0, 72, 0], rotate: [0, 20, 0], group: "Floor 2 / Kitchen", material: "oak" },
    leg: { build: { primitive: "cylinder", radius: 2, height: 70 }, at: [45, 35, 25], group: "Floor 2 / Kitchen" },
    lamp: { build: { primitive: "sphere", radius: 8 }, at: [0, 150, 0], scale: [1, 2, 1] },
    ghost: { build: { primitive: "box", size: 10 }, visible: false },
  },
  lights: { key: { type: "directional", direction: [-1, -2, -1], intensity: 3 }, bulb: { type: "point", at: [0, 140, 0], intensity: 40 } },
  environment: { hdri: "none" },
};

describe("a scene as one GLB", () => {
  it("names each group part and object by its id, keeps the ids in extras, and places every object where the studio does", async () => {
    const { v, scene } = studio(RAW);
    const done = await exportScene(v, scene, { position: [3, 2, 3], target: [0, 0.7, 0], fov: 35, aspect: 4 / 3 });
    expect(done).toMatchObject({ objects: 3, groups: 2, lights: 2, leftOut: ["ghost: hidden"] });

    // in the file: the group parts, nested, named exactly; the objects by their ids
    const { nodes } = json(done.glb);
    const byName = (n: string) => nodes.findIndex((x) => x.name === n);
    expect(nodes[byName("Floor 2")].children).toEqual([byName("Kitchen")]);
    expect(nodes[byName("Kitchen")].children!.map((i) => nodes[i].name).sort()).toEqual(["Table top", "leg"]);
    expect(byName("ghost")).toBe(-1);

    // as three reads it
    const gltf = await read(done.glb);
    const root = gltf.scene;
    root.updateMatrixWorld(true);
    const floor = root.getObjectByName(named("Floor 2"))!;
    const kitchen = floor.getObjectByName("Kitchen")!;
    expect(kitchen.parent).toBe(floor);
    expect(root.getObjectByName("lamp")!.parent).toBe(root);
    // the ids, exactly, and where they came from, in extras
    // (three's loader keeps the name as written too, in userData.name)
    expect(kitchen.getObjectByName(named("Table top"))!.userData).toEqual({ name: "Table top", geumul: { id: "Table top", group: "Floor 2 / Kitchen", build: { primitive: "box", size: [1, 0.04, 0.6] } } });
    expect(kitchen.userData).toMatchObject({ geumul: { group: "Floor 2 / Kitchen" } });

    // placement: every object's world matrix is the studio's
    v.root.updateMatrixWorld(true);
    for (const name of ["Table top", "leg", "lamp"]) {
      const want = v.objectFor(`objects.${name}`)!.matrixWorld.elements;
      const got = root.getObjectByName(named(name))!.matrixWorld.elements;
      got.forEach((x, i) => expect(x).toBeCloseTo(want[i], 6));
    }
    // a mesh, with the scene's material
    const top = root.getObjectByName(named("Table top"))!;
    const mesh = top.getObjectsByProperty("isMesh", true)[0] as THREE.Mesh;
    expect((mesh.material as THREE.MeshStandardMaterial).color.getHexString()).toBe(new THREE.Color("#b08050").getHexString());
  });

  it("aims lights down their -Z, as glTF has them, and places the camera", async () => {
    const { v, scene } = studio(RAW);
    const done = await exportScene(v, scene, { position: [3, 2, 3], target: [0, 0.7, 0], fov: 35, aspect: 4 / 3 });
    const { scene: root, cameras } = await read(done.glb);
    root.updateMatrixWorld(true);
    const key = root.getObjectByName("key")!;
    const sent = new THREE.Vector3(0, 0, -1).transformDirection(key.matrixWorld);
    expect(sent.distanceTo(new THREE.Vector3(-1, -2, -1).normalize())).toBeLessThan(1e-5);
    expect(root.getObjectByName("bulb")!.getWorldPosition(new THREE.Vector3()).toArray().map((n) => +n.toFixed(6))).toEqual([0, 1.4, 0]);
    const cam = cameras[0] as THREE.PerspectiveCamera;
    expect(cam.fov).toBeCloseTo(35, 4);
    expect(cam.getWorldPosition(new THREE.Vector3()).toArray().map((n) => +n.toFixed(6))).toEqual([3, 2, 3]);
    // nothing of the editor: no light markers
    expect(root.getObjectsByProperty("isMesh", true).length).toBe(3);
  });

  it("puts an object's meta at the top of its extras, ours under geumul", async () => {
    const { v, scene } = studio(RAW);
    // the field @formats adds to scenes; set here as the checked scene will carry it
    (scene.objects["Table top"] as { meta?: unknown }).meta = { sku: "T-100", size: { seats: 4 }, tags: ["oak", "kitchen"] };
    const done = await exportScene(v, scene, null);
    const { nodes } = json(done.glb);
    expect(nodes.find((n) => n.name === "Table top")!.extras).toEqual({
      sku: "T-100",
      size: { seats: 4 },
      tags: ["oak", "kitchen"],
      geumul: { id: "Table top", group: "Floor 2 / Kitchen", build: { primitive: "box", size: [1, 0.04, 0.6] } },
    });
    // an object with no meta: only ours
    expect(Object.keys(nodes.find((n) => n.name === "leg")!.extras as object)).toEqual(["geumul"]);
  });
});
