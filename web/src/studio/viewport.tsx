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
import { fitPoints, placeCamera, viewAngles, viewDirection, worldPoints } from "@/studio/framing";
import { FloorGrid, rgb } from "@/studio/grid";
import { EmptyNote } from "@/components/empty-state";
import { AxisTriad, type AxisTriadHandle } from "@/studio/axis-triad";
import { isGroupKey, membersOf } from "@/studio/groups";
import { SceneView, type FileUrls, type SelectKey } from "@/studio/scene-view";
import { readViewportColors, watchTheme, type ViewportColors } from "@/studio/viewport-colors";

/** A press that moves less than this many pixels is a click, not an orbit. */
const CLICK_SLOP = 4;

export interface ViewportProps {
  data?: Scene;
  files?: FileUrls;
  selected?: SelectKey;
  onSelect?: (key: SelectKey | undefined) => void;
  /** Bumped to frame the scene again from its own camera ("look through"). */
  frameRequest?: number;
  /** Julia's camera, each time she stops moving it (and once it's first framed): `geumul render --camera studio` uses it. */
  onCamera?: (camera: { position: [number, number, number]; target: [number, number, number]; fov: number }) => void;
}

interface Stage {
  view: SceneView;
  camera: THREE.PerspectiveCamera;
  controls: OrbitControls;
  /** The selection's box, round every object selected (a group selects many). */
  outline: THREE.Box3Helper;
  outlined: THREE.Object3D[];
  request: () => void;
  framed: boolean;
  reportCamera: () => void;
}

export function Viewport({ data, files = {}, selected, onSelect, frameRequest = 0, onCamera }: ViewportProps) {
  const host = useRef<HTMLDivElement>(null);
  const triad = useRef<AxisTriadHandle>(null);
  const stage = useRef<Stage | null>(null);
  const onSelectRef = useRef(onSelect);
  const onCameraRef = useRef(onCamera);
  const [failed, setFailed] = useState(false);
  const [drawn, setDrawn] = useState(0);

  useEffect(() => {
    onSelectRef.current = onSelect;
    onCameraRef.current = onCamera;
  }, [onSelect, onCamera]);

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

    const grid = new FloorGrid();
    grid.addTo(scene);

    const outline = new THREE.Box3Helper(new THREE.Box3());
    outline.visible = false;
    (outline.material as THREE.LineBasicMaterial).depthTest = false;
    outline.renderOrder = 10;
    scene.add(outline);

    let frame = 0;
    let drawnCount = 0;
    const render = () => {
      frame = 0;
      const focus = camera.position.distanceTo(controls.target);
      grid.fade(focus);
      if (outline.visible) {
        outline.box.makeEmpty();
        for (const o of stage.current?.outlined ?? []) outline.box.expandByObject(o);
      }
      renderer.render(scene, camera);
      triad.current?.update(camera);
      // Say what's on screen, for tests and timing: the draw count, once nothing is loading.
      if (!view.pending) el.dataset.drawn = String(++drawnCount);
    };
    const request = () => {
      if (!frame) frame = requestAnimationFrame(render);
    };
    controls.addEventListener("change", request);
    const reportCamera = () =>
      onCameraRef.current?.({
        position: camera.position.toArray() as [number, number, number],
        target: controls.target.toArray() as [number, number, number],
        fov: camera.fov,
      });
    controls.addEventListener("end", reportCamera);

    const view = new SceneView(scene, renderer, () => {
      request();
      setDrawn((n) => n + 1);
    });
    stage.current = { view, camera, controls, outline, outlined: [], request, framed: false, reportCamera };

    const applyColors = () => {
      const c: ViewportColors = readViewportColors(el);
      renderer.setClearColor(rgb(c["viewport-bg"]), 1);
      grid.setColors(c);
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
      grid.dispose();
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
      if (s.framed) s.reportCamera();
    }
  }, [data, files]);

  // A scene of GLBs has nothing to frame until they load: try again as they do.
  useEffect(() => {
    const s = stage.current;
    if (s && data && !s.framed) {
      s.framed = frameCamera(s, data.camera);
      if (s.framed) s.reportCamera();
    }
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
    const keys = !selected ? [] : isGroupKey(selected) && data ? membersOf(data, selected).map((n) => `objects.${n}`) : [selected];
    s.outlined = keys.map((k) => s.view.objectFor(k)).filter((o): o is THREE.Object3D => !!o && o.visible);
    s.outline.visible = s.outlined.length > 0;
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

/** Puts the camera where the scene's own camera says, fitted to what's there. False if there's nothing to frame yet. */
function frameCamera(s: Stage, cam: Camera): boolean {
  const dir = viewDirection(viewAngles(cam.view));
  s.camera.fov = cam.fov;
  const f = fitPoints(worldPoints(s.view.root), dir, cam.fov, s.camera.aspect, cam.fit);
  if (!f) return false;
  placeCamera(s.camera, f, dir);
  s.controls.target.copy(f.target);
  s.controls.update();
  s.request();
  return true;
}

