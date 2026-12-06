import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { checkScene } from "@/scene/validate.ts";
import { SceneView } from "./scene-view";

function view() {
  const renderer = { shadowMap: { enabled: false, type: 0 } } as unknown as THREE.WebGLRenderer;
  const v = new SceneView(new THREE.Scene(), renderer, () => {});
  (v as unknown as { pmrem: unknown }).pmrem = { fromScene: () => ({ texture: new THREE.Texture() }), dispose: () => {} };
  return v;
}
const box = { build: { primitive: "box" } };
const scene = (ghostVisible: boolean) =>
  checkScene({ geumul: 1, objects: { floor: box, desk: box, ghost: { ...box, visible: ghostVisible } } }).scene!;

describe("hiding objects from the studio's view", () => {
  it("hides them from the view, picking and framing, and keeps the file's own visible", () => {
    const v = view();
    v.apply(scene(false), {});
    const all = v.bounds();
    v.setLookHidden(new Set(["desk", "ghost"]));
    expect(v.objectFor("objects.desk")!.visible).toBe(false);
    expect(v.objectFor("objects.floor")!.visible).toBe(true);
    expect(v.bounds().equals(all)).toBe(true); // the desk sits on the floor: framing goes by what's left
    // showing everything again leaves the file's hidden object hidden
    v.setLookHidden(new Set());
    expect(v.objectFor("objects.desk")!.visible).toBe(true);
    expect(v.objectFor("objects.ghost")!.visible).toBe(false);
  });

  it("stays hidden through a change to the file, and follows the file's visible otherwise", () => {
    const v = view();
    v.setLookHidden(new Set(["desk"]));
    v.apply(scene(false), {});
    expect(v.objectFor("objects.desk")!.visible).toBe(false);
    v.apply(scene(true), {});
    expect(v.objectFor("objects.desk")!.visible).toBe(false);
    expect(v.objectFor("objects.ghost")!.visible).toBe(true);
  });
});
