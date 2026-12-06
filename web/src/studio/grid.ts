// The floor grid: 10 cm minor lines and 1 m major ones, each fading with the
// camera's distance to what it looks at. The studio's viewport and the agent's
// renders draw the same grid.

import * as THREE from "three";
import type { Rgba, ViewportColors } from "@/studio/viewport-colors";

/** Metres. How far the grid reaches from the origin. */
const GRID_EXTENT = 50;
/**
 * Where each grid fades, as multiples of the camera's distance to what it
 * looks at: the grid stays readable around the subject at any zoom, and dense
 * far-off lines fade before they alias into a moiré. The 10 cm lines go first.
 */
const MINOR_FADE = [1, 2] as const;
const MAJOR_FADE = [1.5, 4] as const;
/** Metres. Grid lines are drawn as pieces this long. */
const PIECE = 1;

export class FloorGrid {
  readonly minor = gridLines(0.1, (i) => i % 10 !== 0, 10);
  readonly major = gridLines(1, () => true, GRID_EXTENT);

  addTo(scene: THREE.Scene) {
    scene.add(this.minor, this.major);
  }

  /** Call before each render: `focus` is the camera's distance to its target. */
  fade(focus: number) {
    setFade(this.minor, focus, MINOR_FADE);
    setFade(this.major, focus, MAJOR_FADE);
  }

  setColors(c: ViewportColors) {
    setLineColor(this.minor, c["grid-minor"]);
    setLineColor(this.major, c["grid-major"]);
  }

  set visible(v: boolean) {
    this.minor.visible = this.major.visible = v;
  }

  dispose() {
    for (const lines of [this.minor, this.major]) {
      lines.removeFromParent();
      lines.geometry.dispose();
      lines.material.dispose();
    }
  }
}

export const rgb = (c: Rgba) => new THREE.Color().setRGB(c.r / 255, c.g / 255, c.b / 255, THREE.SRGBColorSpace);

type GridLines = THREE.LineSegments<THREE.BufferGeometry, THREE.ShaderMaterial>;

/** Lines on the floor every `step` metres out to `extent`, both ways, for which `keep(i)` is true. */
function gridLines(step: number, keep: (i: number) => boolean, extent: number): GridLines {
  const points: number[] = [];
  const n = Math.round(extent / step);
  for (let i = -n; i <= n; i++) {
    if (!keep(Math.abs(i))) continue;
    const t = i * step;
    // In 1 m pieces, not one long segment: some software GL drivers drop a
    // whole segment that passes behind the camera instead of clipping it,
    // which left the floor under the camera blank.
    for (let a = -extent; a < extent; a += PIECE) {
      const b = Math.min(a + PIECE, extent);
      points.push(t, 0, a, t, 0, b, a, 0, t, b, 0, t);
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(points, 3));
  // A line's alpha falls off with its distance from the camera, so the grid
  // fades out rather than ending at a hard edge or aliasing far away.
  const material = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    uniforms: {
      color: { value: new THREE.Color() },
      opacity: { value: 1 },
      fadeStart: { value: 1 },
      fadeEnd: { value: 2 },
    },
    vertexShader: /* glsl */ `
      varying vec3 vWorld;
      void main() {
        vec4 world = modelMatrix * vec4(position, 1.0);
        vWorld = world.xyz;
        gl_Position = projectionMatrix * viewMatrix * world;
      }`,
    fragmentShader: /* glsl */ `
      uniform vec3 color;
      uniform float opacity;
      uniform float fadeStart;
      uniform float fadeEnd;
      varying vec3 vWorld;
      void main() {
        float fade = 1.0 - smoothstep(fadeStart, fadeEnd, distance(vWorld, cameraPosition));
        gl_FragColor = vec4(color, opacity * fade);
        #include <colorspace_fragment>
      }`,
  });
  return new THREE.LineSegments(geometry, material);
}

function setFade(lines: GridLines, focus: number, [start, end]: readonly [number, number]) {
  lines.material.uniforms.fadeStart.value = focus * start;
  lines.material.uniforms.fadeEnd.value = focus * end;
}

function setLineColor(lines: GridLines, c: Rgba) {
  (lines.material.uniforms.color.value as THREE.Color).copy(rgb(c));
  lines.material.uniforms.opacity.value = c.a;
}
