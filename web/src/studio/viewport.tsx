// The studio's 3D viewport: a live three.js canvas with orbit controls, the
// floor grid (10 cm minor, 1 m major, fading with distance), an axis triad in
// the bottom-left corner, and the scene, built by SceneView.
//
// It renders on demand (when the camera moves, the scene changes, the panel
// resizes or the theme changes), not every frame, so an idle studio costs
// nothing. The camera is Julia's: the scene's own camera frames the first
// view, and after that a reload never moves it.

import { useEffect, useRef, useState } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import type { Camera, Scene } from "@scene/types.ts";
import { EmptyNote } from "@/components/empty-state";
import { AxisTriad, type AxisTriadHandle } from "@/studio/axis-triad";
import { SceneView, type FileUrls, type SelectKey } from "@/studio/scene-view";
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
/** A press that moves less than this many pixels is a click, not an orbit. */
const CLICK_SLOP = 4;

export interface ViewportProps {
  data?: Scene;
  files?: FileUrls;
  selected?: SelectKey;
  onSelect?: (key: SelectKey | undefined) => void;
  /** Bumped to frame the scene again from its own camera ("look through"). */
  frameRequest?: number;
}

interface Stage {
  view: SceneView;
  camera: THREE.PerspectiveCamera;
  controls: OrbitControls;
  outline: THREE.BoxHelper;
  request: () => void;
  framed: boolean;
}

export function Viewport({ data, files = {}, selected, onSelect, frameRequest = 0 }: ViewportProps) {
  const host = useRef<HTMLDivElement>(null);
  const triad = useRef<AxisTriadHandle>(null);
  const stage = useRef<Stage | null>(null);
  const onSelectRef = useRef(onSelect);
  const [failed, setFailed] = useState(false);
  const [drawn, setDrawn] = useState(0);

  useEffect(() => {
    onSelectRef.current = onSelect;
  }, [onSelect]);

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

    const outline = new THREE.BoxHelper(new THREE.Object3D());
    outline.visible = false;
    (outline.material as THREE.LineBasicMaterial).depthTest = false;
    outline.renderOrder = 10;
    scene.add(outline);

    let frame = 0;
    let drawnCount = 0;
    const render = () => {
      frame = 0;
      const focus = camera.position.distanceTo(controls.target);
      setFade(minor, focus, MINOR_FADE);
      setFade(major, focus, MAJOR_FADE);
      if (outline.visible) outline.update();
      renderer.render(scene, camera);
      triad.current?.update(camera);
      // Say what's on screen, for tests and timing: the draw count, once nothing is loading.
      if (!view.pending) el.dataset.drawn = String(++drawnCount);
    };
    const request = () => {
      if (!frame) frame = requestAnimationFrame(render);
    };
    controls.addEventListener("change", request);

    const view = new SceneView(scene, renderer, () => {
      request();
      setDrawn((n) => n + 1);
    });
    stage.current = { view, camera, controls, outline, request, framed: false };

    const applyColors = () => {
      const c: ViewportColors = readViewportColors(el);
      renderer.setClearColor(rgb(c["viewport-bg"]), 1);
      setLineColor(minor, c["grid-minor"]);
      setLineColor(major, c["grid-major"]);
      (outline.material as THREE.LineBasicMaterial).color.copy(rgb(c.selection));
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

    // A click (not a drag) picks what's under it; a click on nothing clears.
    let down: { x: number; y: number } | null = null;
    const onDown = (e: PointerEvent) => {
      down = { x: e.clientX, y: e.clientY };
    };
    const onUp = (e: PointerEvent) => {
      if (!down || Math.hypot(e.clientX - down.x, e.clientY - down.y) > CLICK_SLOP) return;
      down = null;
      const rect = renderer.domElement.getBoundingClientRect();
      const ndc = new THREE.Vector2(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
      const ray = new THREE.Raycaster();
      ray.setFromCamera(ndc, camera);
      onSelectRef.current?.(view.pick(ray));
    };
    renderer.domElement.addEventListener("pointerdown", onDown);
    renderer.domElement.addEventListener("pointerup", onUp);

    return () => {
      cancelAnimationFrame(frame);
      unwatch();
      resize.disconnect();
      renderer.domElement.removeEventListener("pointerdown", onDown);
      renderer.domElement.removeEventListener("pointerup", onUp);
      controls.dispose();
      view.dispose();
      outline.geometry.dispose();
      (outline.material as THREE.Material).dispose();
      for (const lines of [minor, major]) {
        lines.geometry.dispose();
        lines.material.dispose();
      }
      renderer.dispose();
      renderer.domElement.remove();
      stage.current = null;
    };
  }, []);

  // The scene: applied on every push; framed from its camera the first time.
  useEffect(() => {
    const s = stage.current;
    if (!s || !data) return;
    s.view.apply(data, files);
    if (!s.framed) {
      s.framed = frameCamera(s, data.camera);
    }
  }, [data, files]);

  // A scene of GLBs has nothing to frame until they load: try again as they do.
  useEffect(() => {
    const s = stage.current;
    if (s && data && !s.framed) s.framed = frameCamera(s, data.camera);
    // `data` is read, not watched: this runs when something new is drawn.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [drawn]);

  useEffect(() => {
    const s = stage.current;
    if (!s || !data || !frameRequest) return;
    frameCamera(s, data.camera);
    // Only on request: data changing must not move Julia's camera.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [frameRequest]);

  // The selection's outline follows the object, including once a GLB arrives.
  useEffect(() => {
    const s = stage.current;
    if (!s) return;
    const target = selected ? s.view.objectFor(selected) : undefined;
    if (target) s.outline.setFromObject(target);
    s.outline.visible = !!target;
    s.request();
  }, [selected, data, drawn]);

  if (failed) {
    return (
      <div className="flex size-full items-center justify-center bg-viewport-bg p-6">
        <EmptyNote>This browser can't show 3D here: WebGL is turned off or unavailable.</EmptyNote>
      </div>
    );
  }
  return (
    <div className="relative size-full overflow-hidden bg-viewport-bg">
      <div ref={host} className="absolute inset-0" data-viewport="host" />
      <AxisTriad ref={triad} className="pointer-events-none absolute bottom-2 left-2" />
    </div>
  );
}

const VIEWS: Record<Exclude<Camera["view"], [number, number]>, [number, number]> = {
  front: [0, 0],
  back: [180, 0],
  left: [-90, 0],
  right: [90, 0],
  top: [0, 89],
  iso: [45, 30],
};

/** Puts the camera where the scene's own camera says, fitted to what's there. False if there's nothing to frame yet. */
function frameCamera(s: Stage, cam: Camera): boolean {
  const box = s.view.bounds();
  if (box.isEmpty()) return false;
  const sphere = box.getBoundingSphere(new THREE.Sphere());
  const [az, el] = typeof cam.view === "string" ? VIEWS[cam.view] : cam.view;
  const dir = new THREE.Vector3(
    Math.sin(az * (Math.PI / 180)) * Math.cos(el * (Math.PI / 180)),
    Math.sin(el * (Math.PI / 180)),
    Math.cos(az * (Math.PI / 180)) * Math.cos(el * (Math.PI / 180)),
  );
  s.camera.fov = cam.fov;
  const halfFov = (Math.min(cam.fov, cam.fov * s.camera.aspect) / 2) * (Math.PI / 180);
  const distance = Math.max(sphere.radius, 0.01) / Math.sin(halfFov) / cam.fit;
  s.camera.position.copy(sphere.center).addScaledVector(dir, distance);
  s.camera.near = distance / 100;
  s.camera.far = distance * 100;
  s.camera.updateProjectionMatrix();
  s.controls.target.copy(sphere.center);
  s.controls.update();
  s.request();
  return true;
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
