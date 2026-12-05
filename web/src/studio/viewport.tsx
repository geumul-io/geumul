// The studio's 3D viewport: a live three.js canvas with orbit controls, the
// floor grid (10 cm minor, 1 m major, fading with distance) and an axis triad
// in the bottom-left corner. No scene is loaded yet.
//
// It renders on demand (when the camera moves, the panel resizes or the theme
// changes), not every frame, so an idle studio costs nothing.

import { useEffect, useRef, useState } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { EmptyNote } from "@/components/empty-state";
import { AxisTriad, type AxisTriadHandle } from "@/studio/axis-triad";
import { readViewportColors, watchTheme, type Rgba, type ViewportColors } from "@/studio/viewport-colors";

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

export function Viewport() {
  const host = useRef<HTMLDivElement>(null);
  const triad = useRef<AxisTriadHandle>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const el = host.current;
    if (!el) return;
    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true });
    } catch {
      // The answer comes from the browser's GL, an outside system, and only
      // here: there is no way to know it before trying.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setFailed(true);
      return;
    }
    renderer.setPixelRatio(window.devicePixelRatio);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.domElement.className = "block size-full outline-none";
    renderer.domElement.dataset.viewport = "canvas";
    el.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(40, 1, 0.01, 1000);
    camera.position.set(3.2, 2.2, 3.8);

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.target.set(0, 0.3, 0);
    controls.maxPolarAngle = Math.PI * 0.495; // stay above the floor
    controls.update();

    const minor = gridLines(0.1, (i) => i % 10 !== 0, 10);
    const major = gridLines(1, () => true, GRID_EXTENT);
    scene.add(minor, major);

    let frame = 0;
    const render = () => {
      frame = 0;
      const focus = camera.position.distanceTo(controls.target);
      setFade(minor, focus, MINOR_FADE);
      setFade(major, focus, MAJOR_FADE);
      renderer.render(scene, camera);
      triad.current?.update(camera);
    };
    const request = () => {
      if (!frame) frame = requestAnimationFrame(render);
    };
    controls.addEventListener("change", request);

    const applyColors = () => {
      const c: ViewportColors = readViewportColors(el);
      renderer.setClearColor(rgb(c["viewport-bg"]), 1);
      setLineColor(minor, c["grid-minor"]);
      setLineColor(major, c["grid-major"]);
      request();
    };
    applyColors();
    const unwatch = watchTheme(applyColors);

    const resize = new ResizeObserver(() => {
      const { width, height } = el.getBoundingClientRect();
      if (!width || !height) return;
      renderer.setSize(width, height, false);
      camera.aspect = width / height;
      camera.updateProjectionMatrix();
      request();
    });
    resize.observe(el);

    return () => {
      cancelAnimationFrame(frame);
      unwatch();
      resize.disconnect();
      controls.dispose();
      for (const lines of [minor, major]) {
        lines.geometry.dispose();
        lines.material.dispose();
      }
      renderer.dispose();
      renderer.domElement.remove();
    };
  }, []);

  if (failed) {
    return (
      <div className="flex size-full items-center justify-center bg-viewport-bg p-6">
        <EmptyNote>This browser can't show 3D here: WebGL is turned off or unavailable.</EmptyNote>
      </div>
    );
  }
  return (
    <div className="relative size-full overflow-hidden bg-viewport-bg">
      <div ref={host} className="absolute inset-0" />
      <AxisTriad ref={triad} className="pointer-events-none absolute bottom-2 left-2" />
    </div>
  );
}

const rgb = (c: Rgba) => new THREE.Color().setRGB(c.r / 255, c.g / 255, c.b / 255, THREE.SRGBColorSpace);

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
