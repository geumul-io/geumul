// Scene thumbnails, drawn in the page with the studio's own SceneView and
// framing: one hidden renderer, one scene at a time, at the scene's own camera
// view and fit. The same drawing measures the scene, so a card can say how big
// it is. Until a server makes scene thumbnails, this is where they come from.

import * as THREE from "three";
import type { ScenePush } from "@/scene/live.ts";
import { fitPoints, placeCamera, viewAngles, viewDirection, worldPoints } from "@/studio/framing";
import { SceneView } from "@/studio/scene-view";

export interface SceneThumb {
  /** A PNG data URL; null where the browser can't draw 3D. */
  url: string | null;
  /** Width, height and depth, in metres; null with nothing to measure. */
  size: [number, number, number] | null;
}

const W = 480;
const H = 360;
/** How long a scene's files may take to arrive. */
const LOAD_TIMEOUT_MS = 30_000;

interface Stage {
  renderer: THREE.WebGLRenderer;
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  /** One per project, so the GLBs its scenes share load once. */
  view: SceneView | null;
  project: string;
}

let stage: Stage | null | undefined;
const cache = new Map<string, Promise<SceneThumb>>();
let queue: Promise<unknown> = Promise.resolve();

function getStage(): Stage | null {
  if (stage !== undefined) return stage;
  try {
    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
    renderer.setPixelRatio(1);
    renderer.setSize(W, H, false);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.setClearColor(0x000000, 0);
    stage = { renderer, scene: new THREE.Scene(), camera: new THREE.PerspectiveCamera(30, W / H, 0.01, 1000), view: null, project: "" };
  } catch {
    // No WebGL here (or in jsdom): cards go without pictures.
    stage = null;
  }
  return stage;
}

async function draw(push: ScenePush): Promise<SceneThumb> {
  const s = getStage();
  const data = push.data;
  if (!s || !data) return { url: null, size: null };
  if (!s.view || s.project !== push.project) {
    s.view?.dispose();
    s.view = new SceneView(s.scene, s.renderer, () => {});
    s.project = push.project;
  }
  const view = s.view;
  view.apply(data, push.files);
  const until = performance.now() + LOAD_TIMEOUT_MS;
  while (view.pending > 0 && performance.now() < until) await new Promise((r) => setTimeout(r, 20));
  view.root.traverse((o) => {
    if (o.userData.marker) o.visible = false;
  });
  const box = view.bounds();
  const size = box.isEmpty() ? null : (box.getSize(new THREE.Vector3()).toArray() as [number, number, number]);
  const dir = viewDirection(viewAngles(data.camera.view));
  const framed = fitPoints(worldPoints(view.root), dir, data.camera.fov, W / H, data.camera.fit);
  if (!framed) return { url: null, size };
  s.camera.fov = data.camera.fov;
  s.camera.aspect = W / H;
  placeCamera(s.camera, framed, dir);
  s.renderer.render(s.scene, s.camera);
  return { url: s.renderer.domElement.toDataURL("image/png"), size };
}

/**
 * The thumbnail of a scene as pushed, drawn once per state of its file: scenes
 * are drawn one after another, never at once.
 */
export function sceneThumb(push: ScenePush): Promise<SceneThumb> {
  const key = `${push.project}/${push.scene}\n${JSON.stringify(push.raw ?? null)}`;
  let got = cache.get(key);
  if (!got) {
    got = queue.then(() => draw(push)).catch((): SceneThumb => ({ url: null, size: null }));
    queue = got;
    cache.set(key, got);
  }
  return got;
}
