import { afterEach, describe, expect, it, vi } from "vitest";
import * as THREE from "three";
import { besideUrl, formatOf, glbOf, parseModel } from "@/viewer/load-model";
import { folderUrl, shownSrc } from "@/lib/model-formats";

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
    expect(["chair.STL", "parts.obj?v=3", "stl", "chair.glb", "fbx", "x.usdz", "usda", "x.usd?as=glb"].map(formatOf)).toEqual(["stl", "obj", "stl", "gltf", "gltf", "usd", "usd", "gltf"]);
  });

  it("asks the server for a USD flattened into a USDZ, and a GLB of an FBX", () => {
    expect(shownSrc("/api/projects/p/assets/a_1/v/2", "usdz")).toBe("/api/projects/p/assets/a_1/v/2?as=usdz");
    expect(glbOf("/api/projects/p/files/k.usda?as=usdz&v=3")).toBe("/api/projects/p/files/k.usda?as=glb&v=3");
    expect(glbOf("/api/projects/p/files/.geumul/display/ab.usdz")).toBe("/api/projects/p/files/.geumul/display/ab.usdz?as=glb");
    expect(shownSrc("/api/projects/p/files/rig.fbx?v=9", "fbx")).toBe("/api/projects/p/files/rig.fbx?v=9&as=glb");
    expect(shownSrc("/api/projects/p/assets/a_1/v/2", "stl")).toBe("/api/projects/p/assets/a_1/v/2");
  });

  it("reads a USD with three's USDLoader, stood Y-up, and says when it has no meshes", async () => {
    const usda = `#usda 1.0
(
    upAxis = "Z"
    metersPerUnit = 1
)
def Mesh "quad"
{
    int[] faceVertexCounts = [4]
    int[] faceVertexIndices = [0, 1, 2, 3]
    point3f[] points = [(0, 0, 0), (2, 0, 0), (2, 0, 1), (0, 0, 1)]
}
`;
    const { scene } = await parseModel(new TextEncoder().encode(usda).buffer as ArrayBuffer, "usd");
    scene.updateMatrixWorld(true);
    expect(size(scene)).toEqual([2, 1, 0]);
    const empty = new TextEncoder().encode('#usda 1.0\ndef Xform "root"\n{\n}\n').buffer as ArrayBuffer;
    await expect(parseModel(empty, "usd")).rejects.toThrow("no meshes");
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

  describe("an OBJ's MTL files", () => {
    afterEach(() => vi.unstubAllGlobals());
    const folder = "/api/projects/shop/files/models/";

    it("finds the OBJ's folder in the files route", () => {
      expect(folderUrl("my shop", "models/sign board/a.obj")).toBe("/api/projects/my%20shop/files/models/sign%20board/");
      expect(folderUrl("shop", "a.obj")).toBe("/api/projects/shop/files/");
    });

    it("reads only files inside the project", () => {
      expect(besideUrl("sign.mtl", folder)).toBe("/api/projects/shop/files/models/sign.mtl");
      expect(besideUrl("mats\\wood grain.png", folder)).toBe("/api/projects/shop/files/models/mats/wood%20grain.png");
      expect(besideUrl("../top.mtl", folder)).toBe("/api/projects/shop/files/top.mtl");
      // a thumbnail's folder is a whole URL on the server; a file named in it stays on that server
      expect(besideUrl("y.png", "http://127.0.0.1:5292/api/projects/shop/files/x/")).toBe("http://127.0.0.1:5292/api/projects/shop/files/x/y.png");
      // a URL is never read, even one on the same server
      expect(besideUrl("http://127.0.0.1:5292/api/projects/shop/files/y.png", "http://127.0.0.1:5292/api/projects/shop/files/x/")).toBeNull();
      for (const outside of ["../../x.mtl", "../../../etc/passwd", "/etc/x.mtl", "C:\\x.mtl", "http://example.com/x.png", "data:,", "//example.com/x.png", "", "%2e%2e/%2e%2e/x"]) {
        const got = besideUrl(outside, folder);
        expect(got === null || got.startsWith("/api/projects/shop/files/"), outside).toBe(true);
      }
      expect(besideUrl("x.mtl", "/api/projects/shop/assets/a_1/v/1")).toBeNull();
    });

    it("gives the OBJ's materials the MTL's color, shine and see-through, and the default to the rest", async () => {
      const fetched: string[] = [];
      vi.stubGlobal("fetch", async (url: string) => {
        fetched.push(url);
        if (url.endsWith("/sign.mtl")) return new Response("newmtl glass\nKd 0.9 0.1 0.1\nNs 900\nd 0.5\n");
        return new Response("", { status: 403 });
      });
      const text = "mtllib ../../../secret.mtl\nmtllib sign.mtl\nv 0 0 0\nv 1 0 0\nv 1 1 0\nusemtl glass\nf 1 2 3\nusemtl wood\nf 1 2 3\n";
      const { scene } = await parseModel(new TextEncoder().encode(text).buffer, "obj", { beside: folder });
      expect(fetched).toEqual(["/api/projects/shop/files/models/sign.mtl"]);
      const [glass, wood] = (scene.children[0] as THREE.Mesh).material as THREE.MeshStandardMaterial[];
      expect(glass).toBeInstanceOf(THREE.MeshStandardMaterial);
      expect(glass.name).toBe("glass");
      expect(glass.color.getHexString(THREE.SRGBColorSpace)).toBe("e61a1a");
      expect([glass.opacity, glass.transparent]).toEqual([0.5, true]);
      expect(glass.roughness).toBe(0.05); // Ns 900 is very shiny, held at the least roughness
      expect([wood.name, wood.color.getHexString(THREE.SRGBColorSpace)]).toEqual(["wood", "cccccc"]);
    });

    it("leaves the materials plain without a folder (a version's bytes)", async () => {
      const fetch = vi.fn();
      vi.stubGlobal("fetch", fetch);
      const { scene } = await parseModel(new TextEncoder().encode("mtllib sign.mtl\nv 0 0 0\nv 1 0 0\nv 1 1 0\nusemtl glass\nf 1 2 3\n").buffer, "obj");
      expect(fetch).not.toHaveBeenCalled();
      expect(((scene.children[0] as THREE.Mesh).material as THREE.Material).name).toBe("glass");
    });
  });
});
