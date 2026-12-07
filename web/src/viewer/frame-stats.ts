// What a 3D view costs to draw, for the rail's Stats (Julia, 69de8150): frames
// a second and the time each takes, draw calls, triangles, and the textures
// and geometry held on the GPU. It costs nothing while it's off: `draw` is
// then the renderer's own render and no more.
//
// The studio draws on demand, so a still scene draws nothing: the readout
// says it's idle, with the last frame's numbers, rather than 0 fps.

import * as THREE from "three";

/** A frame not drawn for this long means the view is idle. */
export const IDLE_AFTER = 0.5;

export interface StatsSnapshot {
  /** Frames drawn in the last second; null while idle. */
  fps: number | null;
  /** Milliseconds the last frame took to submit (on the CPU; the GPU's share isn't measured). */
  ms: number;
  calls: number;
  triangles: number;
  geometries: number;
  textures: number;
  /** About how many bytes the scene's geometry and textures take on the GPU. */
  bytes: number;
}

export class FrameStats {
  /** Measure while true: the rail's Stats turns it on and off. */
  on = false;
  private times: number[] = [];
  private last = { ms: 0, calls: 0, triangles: 0 };

  constructor(
    private renderer: THREE.WebGLRenderer,
    private now: () => number = () => performance.now(),
  ) {}

  /** Draw `scene` through `camera`, counting the frame while Stats is on. */
  draw(scene: THREE.Scene, camera: THREE.Camera): void {
    if (!this.on) {
      this.renderer.render(scene, camera);
      return;
    }
    const t = this.now();
    this.renderer.render(scene, camera);
    const end = this.now();
    const info = this.renderer.info.render;
    this.last = { ms: end - t, calls: info.calls, triangles: info.triangles };
    this.times.push(end);
    while (this.times.length && this.times[0] < end - 1000) this.times.shift();
  }

  /** The numbers now, with the GPU's share estimated from `scene`. */
  snapshot(scene: THREE.Object3D): StatsSnapshot {
    const t = this.now();
    while (this.times.length && this.times[0] < t - 1000) this.times.shift();
    const idle = !this.times.length || t - this.times[this.times.length - 1] > IDLE_AFTER * 1000;
    const memory = this.renderer.info.memory;
    return { fps: idle ? null : this.times.length, ...this.last, geometries: memory.geometries, textures: memory.textures, bytes: gpuBytes(scene) };
  }

  /** Forget the frames counted, as Stats turns off. */
  reset(): void {
    this.times = [];
  }
}

/** About how many bytes `root`'s geometry and textures take on the GPU: each buffer once, a texture with its mipmaps. */
export function gpuBytes(root: THREE.Object3D): number {
  const geometries = new Set<THREE.BufferGeometry>();
  const textures = new Set<THREE.Texture>();
  root.traverse((o) => {
    const m = o as THREE.Mesh;
    if (m.geometry) geometries.add(m.geometry);
    if (!m.material) return;
    for (const mat of Array.isArray(m.material) ? m.material : [m.material]) {
      for (const v of Object.values(mat)) if (v instanceof THREE.Texture) textures.add(v);
    }
  });
  let bytes = 0;
  for (const g of geometries) {
    for (const a of Object.values(g.attributes)) bytes += (a as THREE.BufferAttribute).array?.byteLength ?? 0;
    bytes += g.index?.array.byteLength ?? 0;
  }
  for (const t of textures) {
    const img = t.image as { width?: number; height?: number } | undefined;
    if (img?.width && img.height) bytes += img.width * img.height * 4 * (t.generateMipmaps ? 4 / 3 : 1);
  }
  return Math.round(bytes);
}
