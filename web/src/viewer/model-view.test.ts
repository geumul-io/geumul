import { readFileSync } from "node:fs";
import path from "node:path";
import * as THREE from "three";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { defaultLighting } from "@/scene/light-rig";
import { ModelView } from "@/viewer/model-view";

const ARM = readFileSync(path.join(__dirname, "../../public/mock/models/robot-arm.glb"));

/** A ModelView on a stand-in renderer that counts what it draws; its frames are stepped by hand, not by the browser. */
function viewer() {
  const canvas = document.createElement("canvas");
  Object.defineProperty(canvas, "clientWidth", { value: 800 });
  Object.defineProperty(canvas, "clientHeight", { value: 600 });
  document.body.append(canvas);
  const renderer = {
    domElement: canvas,
    shadowMap: { enabled: false, type: 0 },
    info: { render: { calls: 0, triangles: 0 }, memory: { geometries: 0, textures: 0 } },
    setPixelRatio() {},
    setSize() {},
    render: vi.fn(),
    dispose() {},
  } as unknown as THREE.WebGLRenderer;
  const view = new ModelView(canvas, () => renderer);
  /** Draws over `frames` frames of 1/60 s. */
  const drawsOver = (frames = 1) => {
    const before = view.draws;
    for (let i = 0; i < frames; i++) view.step(1 / 60);
    return view.draws - before;
  };
  return { view, canvas, drawsOver };
}

describe("ModelView draws only when something changes", () => {
  beforeEach(() => {
    // the browser's frames and the environment's GPU work: stepped and stood in for here
    // its own frame loop (`loop`) is stepped by hand; a one-off wait for a frame (load's) runs
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => (cb.name === "loop" ? 1 : setTimeout(() => cb(0))));
    vi.stubGlobal("cancelAnimationFrame", () => {});
    vi.spyOn(THREE.PMREMGenerator.prototype, "fromScene").mockReturnValue({ texture: new THREE.Texture() } as never);
    vi.spyOn(THREE.PMREMGenerator.prototype, "fromEquirectangular").mockReturnValue({ texture: new THREE.Texture() } as never);
    vi.stubGlobal("fetch", async () => new Response(ARM));
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    document.body.innerHTML = "";
  });

  it("draws once a model loads, then nothing while it's still", async () => {
    const { view, canvas, drawsOver } = viewer();
    await view.load("/arm.glb");
    expect(drawsOver()).toBe(1);
    expect(drawsOver(120)).toBe(0);
    expect(canvas.dataset.drawn).toBe(String(view.draws));
    view.dispose();
  });

  it("draws again for each setting, once", async () => {
    const { view, drawsOver } = viewer();
    await view.load("/arm.glb");
    drawsOver(10);
    const actions: [string, () => void][] = [
      ["style", () => view.setStyle("wireframe")],
      ["x-ray", () => view.setXray(true)],
      ["grid", () => view.setGrid(false)],
      ["lighting", () => view.setLighting(defaultLighting())],
      ["colors", () => view.refreshColors()],
      ["measure cleared", () => view.clearMeasure()],
      ["frame all", () => view.frameAll()],
      ["a clip's time", () => view.setTime(0.5)],
      ["a drag (the controls' change)", () => view.controls.dispatchEvent({ type: "change" })],
    ];
    for (const [what, act] of actions) {
      act();
      expect([what, drawsOver(30)]).toEqual([what, 1]);
    }
    view.dispose();
  });

  it("keeps drawing while the camera glides and a clip plays, and stops when they do", async () => {
    const { view, drawsOver } = viewer();
    await view.load("/arm.glb");
    drawsOver(10);
    // Home glides there: a draw each frame until it arrives
    view.camera.position.multiplyScalar(3);
    view.frameAll(true);
    expect(drawsOver(5)).toBe(5);
    drawsOver(120);
    expect(drawsOver(30)).toBe(0);
    // a clip playing draws each frame; paused, none
    view.play(true);
    expect(drawsOver(20)).toBe(20);
    view.play(false);
    drawsOver(60); // the controls' easing, if any, settles
    expect(drawsOver(30)).toBe(0);
    view.dispose();
  });

  it("in a compare, the following view draws when its leader does, and not otherwise", async () => {
    const a = viewer(), b = viewer();
    await a.view.load("/arm.glb");
    await b.view.load("/arm.glb");
    b.view.follow(a.view);
    const both = (frames: number) => {
      let n = 0;
      for (let i = 0; i < frames; i++) n += a.drawsOver() + b.drawsOver();
      return n;
    };
    both(60);
    expect(both(30)).toBe(0);
    a.view.controls.dispatchEvent({ type: "change" });
    expect([a.drawsOver(), b.drawsOver()]).toEqual([1, 1]);
    expect(both(30)).toBe(0);
    a.view.dispose();
    b.view.dispose();
  });
});
