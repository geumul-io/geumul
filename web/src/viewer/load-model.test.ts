import { describe, expect, it } from "vitest";
import * as THREE from "three";
import { formatOf, parseModel } from "@/viewer/load-model";
import { shownSrc } from "@/lib/model-formats";

/** A binary STL of one triangle, Z-up: 1 along x, 2 along y, 3 up. */
function stl(): ArrayBuffer {
  const buf = new ArrayBuffer(84 + 50);
  const v = new DataView(buf);
  v.setUint32(80, 1, true);
  [0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 2, 3].forEach((n, i) => v.setFloat32(84 + i * 4, n, true));
  return buf;
}

const size = (o: THREE.Object3D) => new THREE.Box3().setFromObject(o).getSize(new THREE.Vector3()).toArray().map((n) => Math.round(n * 1000) / 1000);

describe("load-model", () => {
  it("reads a file by its name or format, glTF for the rest", () => {
    expect(["chair.STL", "parts.obj?v=3", "stl", "chair.glb", "fbx", "x.usdz"].map(formatOf)).toEqual(["stl", "obj", "stl", "gltf", "gltf", "gltf"]);
  });

  it("asks the server for a GLB of an FBX or USD only", () => {
    expect(shownSrc("/api/projects/p/assets/a_1/v/2", "usdz")).toBe("/api/projects/p/assets/a_1/v/2?as=glb");
    expect(shownSrc("/api/projects/p/files/rig.fbx?v=9", "fbx")).toBe("/api/projects/p/files/rig.fbx?v=9&as=glb");
    expect(shownSrc("/api/projects/p/assets/a_1/v/2", "stl")).toBe("/api/projects/p/assets/a_1/v/2");
  });

  it("stands an STL up: its Z-up becomes Y-up, as inspect reads it", async () => {
    const { scene, animations } = await parseModel(stl(), "stl");
    expect(animations).toEqual([]);
    expect(size(scene)).toEqual([1, 3, 2]);
    const mesh = scene.children[0] as THREE.Mesh;
    expect(mesh.material).toBeInstanceOf(THREE.MeshStandardMaterial);
  });

  it("leaves an STL as written for a robot's link, whose frame is z-up", async () => {
    const { scene } = await parseModel(stl(), "stl", { standUp: false });
    expect(size(scene)).toEqual([1, 2, 3]);
    expect(formatOf("package://arm/meshes/link.DAE")).toBe("dae");
  });

  it("reads an OBJ's objects with standard materials named as the file names them", async () => {
    const text = "v 0 0 0\nv 1 0 0\nv 1 2 0\nv 0 2 3\no panel\nusemtl wood\nf 1 2 3 4\n";
    const { scene } = await parseModel(new TextEncoder().encode(text).buffer, "obj");
    const mesh = scene.children[0] as THREE.Mesh;
    expect(mesh.name).toBe("panel");
    expect((mesh.material as THREE.MeshStandardMaterial).name).toBe("wood");
    expect((mesh.geometry as THREE.BufferGeometry).attributes.position.count).toBe(6);
    expect(size(scene)).toEqual([1, 2, 3]);
  });

  it("refuses an OBJ with no faces", async () => {
    await expect(parseModel(new TextEncoder().encode("v 0 0 0\n").buffer, "obj")).rejects.toThrow("it has no faces");
  });
});
