import * as THREE from "three";
import { afterEach, describe, expect, it, vi } from "vitest";
import { checkScene } from "@/scene/validate.ts";
import { SceneView } from "./scene-view";

afterEach(() => vi.unstubAllGlobals());

function view() {
  const renderer = { shadowMap: { enabled: false, type: 0 } } as unknown as THREE.WebGLRenderer;
  const v = new SceneView(new THREE.Scene(), renderer, () => {});
  (v as unknown as { pmrem: unknown }).pmrem = { fromScene: () => ({ texture: new THREE.Texture() }), dispose: () => {} };
  const { scene } = checkScene({ geumul: 1, objects: { desk: { source: "props/desk.glb" }, chair: { source: "props/chair.glb" }, box: { build: { primitive: "box" } } } });
  v.apply(scene!, {
    "props/desk.glb": { url: "http://geumul.test/files/props/desk.glb", mtime: 1 },
    "props/chair.glb": { url: "http://geumul.test/files/props/chair.glb", mtime: 1 },
  });
  return v;
}
const settle = () => new Promise((r) => setTimeout(r, 20));

describe("a scene's models, loading", () => {
  it("counts the objects with a model file, says which failed and why, and tries them again", async () => {
    const fetch = vi.fn(async () => new Response(null, { status: 404, statusText: "Not Found" }));
    vi.stubGlobal("fetch", fetch);
    const v = view();
    expect(v.progress()).toEqual({ done: 0, total: 2, failed: [] });
    await settle();
    const p = v.progress();
    expect(p.done).toBe(0);
    expect(p.failed.map((f) => [f.name, f.file, f.reason])).toEqual([
      ["desk", "desk.glb", "the file isn't there"],
      ["chair", "chair.glb", "the file isn't there"],
    ]);
    const asked = fetch.mock.calls.length;
    v.retry();
    expect(v.progress().failed).toEqual([]);
    expect(fetch.mock.calls.length).toBe(asked + 2);
  });
});
