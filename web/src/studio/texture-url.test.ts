import * as THREE from "three";
import { afterEach, describe, expect, it, vi } from "vitest";
import { checkScene } from "@/scene/validate.ts";
import { fileUrl, SceneView } from "./scene-view";

/** The studio's scene with no WebGL: the renderer and environment stood in for. */
function studio() {
  const renderer = { shadowMap: { enabled: false, type: 0 } } as unknown as THREE.WebGLRenderer;
  const v = new SceneView(new THREE.Scene(), renderer, () => {});
  (v as unknown as { pmrem: unknown }).pmrem = { fromScene: () => ({ texture: new THREE.Texture() }), dispose: () => {} };
  return v;
}

afterEach(() => vi.restoreAllMocks());

describe("a material's texture", () => {
  it("loads from the URL the server gives for its file, not the path as written", () => {
    const urls: string[] = [];
    vi.spyOn(THREE.TextureLoader.prototype, "load").mockImplementation((url: string) => {
      urls.push(url);
      return new THREE.Texture();
    });
    const { scene } = checkScene({
      geumul: 1,
      materials: { poster: { baseColorTexture: "textures/a b.png" } },
      objects: { board: { build: { primitive: "plane" }, material: "poster" } },
      environment: { hdri: "none" },
    });
    studio().apply(scene!, { "textures/a b.png": { url: "http://geumul.test/api/projects/p/files/textures/a%20b.png", mtime: 7 } });
    expect(urls).toEqual(["http://geumul.test/api/projects/p/files/textures/a%20b.png?v=7"]);
  });

  it("keeps a path the server didn't give as written", () => {
    expect(fileUrl({}, "textures/a.png")).toBe("textures/a.png");
    expect(fileUrl({ "t.png": { url: "/f/t.png?as=x", mtime: 2 } }, "t.png")).toBe("/f/t.png?as=x&v=2");
    expect(fileUrl({}, undefined)).toBeUndefined();
  });
});
