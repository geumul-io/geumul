import * as THREE from "three";
import { describe, expect, it, vi } from "vitest";
import { FrameStats, gpuBytes } from "@/viewer/frame-stats";

/** A renderer as far as the stats see one: it draws, and says what the last frame took. */
function renderer() {
  const info = { render: { calls: 0, triangles: 0 }, memory: { geometries: 3, textures: 2 } };
  const render = vi.fn(() => {
    info.render = { calls: 12, triangles: 4800 };
  });
  return { r: { render, info } as unknown as THREE.WebGLRenderer, render };
}

describe("FrameStats", () => {
  it("off, it only draws: no clock read, nothing counted", () => {
    const { r, render } = renderer();
    const now = vi.fn(() => 0);
    const s = new FrameStats(r, now);
    s.draw(new THREE.Scene(), new THREE.Camera());
    expect(render).toHaveBeenCalledTimes(1);
    expect(now).not.toHaveBeenCalled();
  });

  it("on, it counts the frames of the last second, and what the last one drew", () => {
    const { r } = renderer();
    let t = 0;
    const s = new FrameStats(r, () => t);
    s.on = true;
    for (let i = 0; i < 30; i++) {
      t += 33;
      s.draw(new THREE.Scene(), new THREE.Camera());
    }
    const now = s.snapshot(new THREE.Scene());
    expect(now.fps).toBe(30);
    expect(now).toMatchObject({ calls: 12, triangles: 4800, geometries: 3, textures: 2 });
  });

  it("says idle, not 0 fps, once the view stops drawing, keeping the last frame's numbers", () => {
    const { r } = renderer();
    let t = 0;
    const s = new FrameStats(r, () => t);
    s.on = true;
    s.draw(new THREE.Scene(), new THREE.Camera());
    t += 2000;
    const now = s.snapshot(new THREE.Scene());
    expect(now.fps).toBeNull();
    expect(now.calls).toBe(12);
  });
});

describe("gpuBytes", () => {
  it("counts each buffer once, and a texture with its mipmaps", () => {
    const geometry = new THREE.BoxGeometry(); // 24 vertices: position, normal, uv; 36 indices
    const map = new THREE.Texture({ width: 256, height: 256 });
    const material = new THREE.MeshStandardMaterial({ map });
    const root = new THREE.Group().add(new THREE.Mesh(geometry, material), new THREE.Mesh(geometry, material));
    const buffers = 24 * (3 + 3 + 2) * 4 + 36 * 2;
    expect(gpuBytes(root)).toBe(Math.round(buffers + 256 * 256 * 4 * (4 / 3)));
  });
});
