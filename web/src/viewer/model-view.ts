// A model on its own, without a scene: what the Viewer shows. It loads one
// model (glTF, STL or OBJ; an FBX or USD as the GLB the server makes), frames it, and can draw it four ways (shaded, wireframe, normals,
// UVs). It also measures between two clicked points, and reports what the
// inspect panel shows: size, triangles, materials and a few checks.
//
// It draws only when something changes: the camera moves (a drag, the wheel,
// the keys, a glide, the controls' easing), a clip plays, a setting changes, the
// model or a light's environment loads, or the canvas is resized. A still model
// costs nothing to show. Each frame it only asks the camera whether it moved.

import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { fetchWithProgress, LoadError, type Progress } from "@/lib/fetch-progress";
import { defaultLighting, LightRig, type Lighting } from "@/scene/light-rig";
import { rgb } from "@/studio/grid";
import { readViewportColors, watchTheme } from "@/studio/viewport-colors";
import { CameraRig } from "@/viewer/camera-rig";
import { FrameStats } from "@/viewer/frame-stats";
import { setXray } from "@/viewer/xray";
import { glbOf, parseModel, type ModelFormat, type ParsedModel } from "@/viewer/load-model";

/** Where Home (and a first load) looks from: three-quarters above, as the turntables do. */
const HOME_DIRECTION = new THREE.Vector3(0.9, 0.55, 1.2).normalize();

export type ViewStyle = "shaded" | "wireframe" | "normals" | "uv";

export interface ModelStats {
  bytes: number;
  size: [number, number, number];
  triangles: number;
  vertices: number;
  meshes: number;
  materials: { name: string; color: string; metal: number; rough: number }[];
  textures: number;
  hasUVs: boolean;
  hasNormals: boolean;
  /** Its glTF animations, if it has any. */
  animation?: { clips: { name: string; duration: number; channels: number }[]; nodes: number };
}

export interface Measure {
  /** Screen position of the label, in CSS pixels, and the distance in metres. */
  label?: { x: number; y: number; metres: number };
  points: number;
}

export class ModelView {
  private renderer: THREE.WebGLRenderer;
  /** What's drawn: the model, the grid and the lights. */
  readonly scene = new THREE.Scene();
  readonly camera = new THREE.PerspectiveCamera(35, 1, 0.01, 1000);
  readonly controls: OrbitControls;
  /** The keyboard's camera: WASD, the views, the glides. */
  readonly rig: CameraRig;
  /** The rail's Stats: what drawing the model costs. */
  readonly frameStats: FrameStats;
  /** In a compare, the other view: this one's camera moves with it. */
  private leader?: ModelView;

  follow(leader: ModelView | null) {
    this.leader = leader ?? undefined;
    this.controls.enabled = !this.leader;
    this.invalidate();
  }

  /** How many frames it has drawn: for tests and timing (also on the canvas, as `data-drawn`). */
  draws = 0;
  /** Something changed: draw on the next frame. */
  private dirty = true;
  /** The view needs drawing again: call after changing what it shows. */
  invalidate() {
    this.dirty = true;
  }
  private model?: THREE.Object3D;
  private reach?: THREE.Box3;
  private originals = new Map<THREE.Mesh, THREE.Material | THREE.Material[]>();
  private grid: THREE.GridHelper;
  private lights: LightRig;
  private catcher: THREE.Mesh;
  private measureGroup = new THREE.Group();
  private measurePts: THREE.Vector3[] = [];
  private raf = 0;
  private ro: ResizeObserver;
  private style: ViewStyle = "shaded";
  /** The UVs style's checker texture: made the first time that style is picked. */
  private checker?: THREE.Texture;
  measuring = false;
  onMeasure?: (m: Measure) => void;

  // ---- animation: one clip at a time, on a mixer
  private mixer?: THREE.AnimationMixer;
  private clipList: THREE.AnimationClip[] = [];
  private action?: THREE.AnimationAction;
  private clock = new THREE.Clock();
  playing = false;
  speed = 1;
  loop = true;
  /** Called when a clip that doesn't loop reaches its end. */
  onEnded?: () => void;

  private unwatch: () => void;

  constructor(
    private canvas: HTMLCanvasElement,
    /** Its renderer: WebGL's, or a stand-in in a test. */
    makeRenderer: (canvas: HTMLCanvasElement) => THREE.WebGLRenderer = (canvas) => new THREE.WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: true, alpha: true }),
  ) {
    this.renderer = makeRenderer(canvas);
    this.renderer.setPixelRatio(Math.min(2, window.devicePixelRatio));
    // lit as its pictures are: the model's own lighting, or the default (setLighting)
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    // an environment's picture arrives later than the lighting asking for it
    this.lights = new LightRig(this.scene, this.renderer, () => this.invalidate());
    this.lights.apply(defaultLighting());
    // the floor takes the model's shadow and is otherwise invisible, as in the studio
    this.catcher = new THREE.Mesh(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2), new THREE.ShadowMaterial({ opacity: 0.22, depthWrite: false }));
    this.catcher.receiveShadow = true;
    this.catcher.renderOrder = -1;
    this.scene.add(this.measureGroup, this.catcher);
    // the background is the canvas's CSS (bg-viewport-bg, transparent here);
    // the grid takes the theme's grid tokens, and follows a theme switch live
    this.grid = new THREE.GridHelper(4, 40);
    this.scene.add(this.grid);
    this.applyTheme();
    this.unwatch = watchTheme(() => this.applyTheme());
    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.enableDamping = true;
    // a drag, the wheel, or the rig's own orbit about a part
    this.controls.addEventListener("change", () => this.invalidate());
    this.rig = new CameraRig(this.camera, this.controls, { bounds: () => this.bounds() });
    this.frameStats = new FrameStats(this.renderer);
    // a drag turns about the part under the pointer; over empty space, about the target as ever
    this.rig.orbitAbout(canvas, (e) => (this.leader ? null : this.hitAt(e.clientX, e.clientY)?.point));
    this.ro = new ResizeObserver(() => this.resize());
    this.ro.observe(canvas);
    canvas.addEventListener("pointerdown", this.onDown);
    canvas.addEventListener("pointerup", this.onUp);
    canvas.addEventListener("dblclick", this.onDoubleClick);
    this.resize();
    const loop = () => {
      this.raf = requestAnimationFrame(loop);
      this.step(this.clock.getDelta());
    };
    loop();
  }

  /** The leader's draws this view last drew at, in a compare. */
  private leaderDraws = -1;

  /** One frame: advance what moves, and draw if anything changed. */
  step(dt: number) {
    let changed = this.dirty;
    if (this.leader) {
      // in a compare, draw when the leader does: its camera, its clip
      if (this.leader.draws !== this.leaderDraws) {
        this.leaderDraws = this.leader.draws;
        this.mirrorClip(this.leader);
        const l = this.leader.camera;
        this.camera.position.copy(l.position);
        this.camera.quaternion.copy(l.quaternion);
        this.controls.target.copy(this.leader.controls.target);
        if (this.camera.fov !== l.fov || this.camera.near !== l.near || this.camera.far !== l.far) {
          this.camera.fov = l.fov;
          this.camera.near = l.near;
          this.camera.far = l.far;
          this.camera.updateProjectionMatrix();
        }
        changed = true;
      }
    } else {
      if (this.mixer && this.action && this.playing) {
        this.mixer.update(dt * this.speed);
        changed = true;
        if (!this.loop && this.action.time >= this.action.getClip().duration - 1e-3) {
          this.playing = false;
          this.onEnded?.();
        }
      }
      if (this.rig.tick(dt)) changed = true;
      // true while it eases after a drag; a change also comes as its "change" event
      if (this.controls.update()) changed = true;
      changed ||= this.dirty;
    }
    if (!changed) return;
    this.dirty = false;
    this.frameStats.draw(this.scene, this.camera);
    this.canvas.dataset.drawn = String(++this.draws);
    this.reportMeasure();
  }

  /**
   * Loads a model, saying how far along it is: `onProgress` as its bytes arrive, then `onPreparing` while three.js
   * reads them. `format` says how to read them (glTF when not given). Throws a LoadError whose message says why, in words.
   */
  async load(url: string, { onProgress, onPreparing, signal, bytes, format = "gltf", beside, robot = false }: { onProgress?: (p: Progress) => void; onPreparing?: () => void; signal?: AbortSignal; bytes?: number; format?: ModelFormat; /** An OBJ's folder in the files route, for its MTL files. */ beside?: string; /** A robot (.urdf, or a MuJoCo .xml): `url` is its file in the project's files route, and its meshes are the files beside it. */ robot?: boolean } = {}): Promise<ModelStats> {
    let gltf: ParsedModel;
    let fileBytes: number;
    if (robot) {
      onPreparing?.();
      // urdf-loader only for a robot: the studio's loader, so it draws as a scene does
      const { loadRobotFile } = await import("@/studio/robot");
      let loaded: Awaited<ReturnType<typeof loadRobotFile>>;
      try {
        loaded = await loadRobotFile(url, signal);
      } catch (e) {
        throw new LoadError(`it couldn't be read as a robot (${(e as Error).message})`);
      }
      for (const p of loaded.problems) console.warn(`robot mesh: ${p}`);
      gltf = { scene: loaded.object, animations: [] };
      fileBytes = bytes ?? 0;
    } else {
      const buf = await fetchWithProgress(url, (p) => onProgress?.(p), { signal, size: bytes });
      onPreparing?.();
      // a frame for "Preparing" to show before the parse holds the thread
      await new Promise((r) => requestAnimationFrame(() => r(undefined)));
      try {
        gltf = await parseModel(buf, format, { beside, fallback: format === "usd" ? glbOf(url) : undefined });
      } catch (e) {
        throw new LoadError(`it isn't a model three.js can read (${(e as Error).message})`);
      }
      fileBytes = buf.byteLength;
    }
    const model = gltf.scene;
    // stand it on the grid, centred
    const box = new THREE.Box3().setFromObject(model);
    this.clipList = gltf.animations;
    // and frame everywhere its clips take it, not only the rest pose
    this.reach = box.clone();
    if (this.clipList.length) {
      const mixer = new THREE.AnimationMixer(model);
      for (const clip of this.clipList) {
        const a = mixer.clipAction(clip).play();
        for (let i = 0; i <= 8; i++) {
          a.time = (clip.duration * i) / 8;
          mixer.update(0);
          model.updateMatrixWorld(true);
          this.reach.union(new THREE.Box3().setFromObject(model));
        }
        a.stop();
      }
      mixer.stopAllAction();
      mixer.uncacheRoot(model);
      model.updateMatrixWorld(true);
    }
    const c = box.getCenter(new THREE.Vector3());
    const shift = new THREE.Vector3(c.x, box.min.y, c.z);
    model.position.sub(shift);
    this.reach.translate(shift.negate());
    model.traverse((o) => {
      if ((o as THREE.Mesh).isMesh) o.castShadow = o.receiveShadow = true;
    });
    this.model = model;
    this.scene.add(model);
    const size = box.getSize(new THREE.Vector3());
    const span = Math.max(size.x, size.y, size.z) || 1;
    this.grid.scale.setScalar(Math.max(0.25, span));
    this.fitShadows();
    this.frameAll();
    if (this.clipList.length) {
      this.mixer = new THREE.AnimationMixer(model);
      this.setClip(this.clipList[0].name);
    }
    this.invalidate();
    return this.stats(fileBytes, size);
  }

  /** Light the model by a lighting setup (its own, or the default), live. */
  setLighting(lighting: Lighting, files: Record<string, { url: string; mtime: number }> = {}) {
    this.lights.apply(lighting, files);
    this.fitShadows();
    this.invalidate();
  }

  /** Each directional light's shadow, and the floor that takes it, fitted to what the model reaches. */
  private fitShadows() {
    if (!this.reach) return;
    this.lights.fitShadows(this.reach);
    const size = this.reach.getSize(new THREE.Vector3());
    const reach = Math.max(size.x, size.y, size.z, 0.01);
    const centre = this.reach.getCenter(new THREE.Vector3());
    this.catcher.scale.setScalar(reach * 6);
    // just under the floor, so a model's own base hides it rather than fighting it for the same depth
    this.catcher.position.set(centre.x, -reach * 1e-3, centre.z);
  }

  /** The model's extent (what it reaches, clips included), or null before it's loaded. */
  bounds(): THREE.Sphere | null {
    if (!this.model) return null;
    const box = this.reach ?? new THREE.Box3().setFromObject(this.model);
    const size = box.getSize(new THREE.Vector3());
    return new THREE.Sphere(box.getCenter(new THREE.Vector3()), size.length() / 2 || 1);
  }

  /** Frame the model from three-quarters above, as the turntables do: at once, or (Home) gliding there. */
  frameAll(glide = false) {
    const b = this.bounds();
    if (!b) return;
    if (glide) {
      this.rig.frameSphere(b, HOME_DIRECTION);
      return;
    }
    const d = b.radius / Math.sin(THREE.MathUtils.degToRad(this.camera.fov / 2)) * 1.05;
    this.camera.position.copy(b.center).addScaledVector(HOME_DIRECTION, d);
    this.camera.near = d / 100;
    this.camera.far = d * 100;
    this.camera.updateProjectionMatrix();
    this.controls.target.copy(b.center);
    this.invalidate();
  }

  /** F: glide to frame the model from the side you're looking at it from. */
  frame() {
    const b = this.bounds();
    if (b) this.rig.frameSphere(b);
  }

  /** O: look with the mouse while WASD moves you; Esc stops. */
  walk() {
    this.rig.toggleWalk(this.canvas);
  }

  get gridShown() {
    return this.grid.visible;
  }

  setGrid(on: boolean) {
    this.grid.visible = on;
    this.invalidate();
  }

  /** Where the camera is and looks, in metres, and its vertical field of view. */
  cameraState(): { position: number[]; target: number[]; fov: number } {
    const r = (n: number) => Math.round(n * 1000) / 1000;
    return { position: this.camera.position.toArray().map(r), target: this.controls.target.toArray().map(r), fov: r(this.camera.fov) };
  }

  /** What the canvas shows now, as a PNG data URL (the buffer is kept, so it's the last frame drawn). */
  snapshot(): string {
    return this.renderer.domElement.toDataURL("image/png");
  }

  get clipName() {
    return this.action?.getClip().name;
  }
  get clipTime() {
    return this.action?.time ?? 0;
  }

  setClip(name: string) {
    const clip = this.clipList.find((c) => c.name === name);
    if (!clip || !this.mixer) return;
    this.action?.stop();
    this.action = this.mixer.clipAction(clip);
    this.action.setLoop(this.loop ? THREE.LoopRepeat : THREE.LoopOnce, Infinity);
    this.action.clampWhenFinished = true;
    this.action.reset().play();
    this.mixer.update(0);
    this.invalidate();
  }

  setLoop(on: boolean) {
    this.loop = on;
    this.action?.setLoop(on ? THREE.LoopRepeat : THREE.LoopOnce, Infinity);
  }

  /** Jump to a time in the current clip, in seconds. */
  setTime(t: number) {
    if (!this.action || !this.mixer) return;
    this.action.enabled = true;
    this.action.paused = false;
    this.action.time = Math.max(0, Math.min(t, this.action.getClip().duration));
    this.mixer.update(0);
    this.invalidate();
  }

  play(on: boolean) {
    if (on && this.action && !this.loop && this.action.time >= this.action.getClip().duration - 1e-3) this.setTime(0);
    this.playing = on;
    this.clock.getDelta();
  }

  // in a compare, the follower shows the leader's clip at the leader's time
  private mirrorClip(l: ModelView) {
    const name = l.clipName;
    if (!name || !this.mixer) return;
    if (this.clipName !== name) this.setClip(name);
    this.setTime(l.clipTime);
  }

  setStyle(style: ViewStyle) {
    this.style = style;
    // x-ray goes on top of whichever style: off while the style changes, back on after
    if (this.model) setXray(this.model, false);
    this.model?.traverse((o) => {
      if (!(o instanceof THREE.Mesh)) return;
      if (!this.originals.has(o)) this.originals.set(o, o.material);
      const orig = this.originals.get(o)!;
      const first = (Array.isArray(orig) ? orig[0] : orig) as THREE.MeshStandardMaterial;
      o.material =
        style === "shaded" ? orig
        : style === "wireframe" ? new THREE.MeshBasicMaterial({ color: first.color ?? 0x888888, wireframe: true })
        : style === "normals" ? new THREE.MeshNormalMaterial()
        : o.geometry.attributes.uv ? new THREE.MeshBasicMaterial({ map: (this.checker ??= makeChecker()) }) : new THREE.MeshBasicMaterial({ color: 0xff3df0 });
    });
    if (this.model && this.xray) setXray(this.model, true);
    this.invalidate();
  }

  /** X: see through the model's surfaces. */
  xray = false;
  setXray(on: boolean) {
    this.xray = on;
    if (this.model) setXray(this.model, on);
    this.invalidate();
  }

  /** The 3D colours again, after the viewport's background changes (B). */
  refreshColors() {
    this.applyTheme();
  }

  setMeasuring(on: boolean) {
    this.measuring = on;
    this.canvas.style.cursor = on ? "crosshair" : "";
    if (!on) this.clearMeasure();
  }

  clearMeasure() {
    this.measurePts = [];
    this.measureGroup.clear();
    this.onMeasure?.({ points: 0 });
    this.invalidate();
  }

  private applyTheme() {
    const c = readViewportColors(this.canvas.parentElement ?? this.canvas);
    // the tokens carry alpha, which vertex colours ignore: blend them into the background
    const bg = rgb(c["viewport-bg"]);
    const blend = (k: "grid-major" | "grid-minor") => bg.clone().lerp(rgb(c[k]), c[k].a);
    const major = blend("grid-major"), minor = blend("grid-minor");
    const colors = this.grid.geometry.getAttribute("color");
    // GridHelper colours its centre lines with the first colour, the rest with the second
    for (let i = 0; i < colors.count; i++) {
      const line = Math.floor(i / 4), centre = line === 20;
      const col = centre ? major : line % 5 === 0 ? major : minor;
      colors.setXYZ(i, col.r, col.g, col.b);
    }
    colors.needsUpdate = true;
    this.invalidate();
  }

  dispose() {
    this.rig.dispose();
    this.unwatch();
    this.mixer?.stopAllAction();
    cancelAnimationFrame(this.raf);
    this.ro.disconnect();
    this.canvas.removeEventListener("pointerdown", this.onDown);
    this.canvas.removeEventListener("pointerup", this.onUp);
    this.canvas.removeEventListener("dblclick", this.onDoubleClick);
    this.controls.dispose();
    this.lights.dispose();
    this.renderer.dispose();
  }

  get currentStyle() {
    return this.style;
  }

  /** The part of the model under a point on the canvas, if any. */
  private hitAt(clientX: number, clientY: number): THREE.Intersection | undefined {
    if (!this.model) return undefined;
    const r = this.canvas.getBoundingClientRect();
    const ndc = new THREE.Vector2(((clientX - r.left) / r.width) * 2 - 1, -((clientY - r.top) / r.height) * 2 + 1);
    const ray = new THREE.Raycaster();
    ray.setFromCamera(ndc, this.camera);
    return ray.intersectObject(this.model, true)[0];
  }

  /** Double-click a part (keymap `camera.focus`): glide to frame it, and orbit about it. Empty space does nothing. */
  focusAt(clientX: number, clientY: number): boolean {
    const hit = this.leader || this.measuring ? undefined : this.hitAt(clientX, clientY);
    if (!hit) return false;
    const box = new THREE.Box3().setFromObject(hit.object);
    if (box.isEmpty()) return false;
    this.rig.frameSphere(box.getBoundingSphere(new THREE.Sphere()));
    return true;
  }

  private onDoubleClick = (e: MouseEvent) => {
    this.focusAt(e.clientX, e.clientY);
  };

  private downAt = { x: 0, y: 0 };
  private onDown = (e: PointerEvent) => {
    this.downAt = { x: e.clientX, y: e.clientY };
  };
  // a click, not a drag, places a point
  private onUp = (e: PointerEvent) => {
    if (!this.measuring || !this.model || Math.hypot(e.clientX - this.downAt.x, e.clientY - this.downAt.y) > 4) return;
    const hit = this.hitAt(e.clientX, e.clientY);
    if (!hit) return;
    if (this.measurePts.length === 2) this.clearMeasure();
    this.measurePts.push(hit.point.clone());
    const s = new THREE.Mesh(new THREE.SphereGeometry(1, 16, 12), new THREE.MeshBasicMaterial({ color: 0xe6746f, depthTest: false }));
    s.renderOrder = 10;
    s.position.copy(hit.point);
    s.scale.setScalar(this.camera.position.distanceTo(hit.point) * 0.006);
    this.measureGroup.add(s);
    if (this.measurePts.length === 2) {
      const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints(this.measurePts), new THREE.LineBasicMaterial({ color: 0xe6746f, depthTest: false }));
      line.renderOrder = 10;
      this.measureGroup.add(line);
    }
    this.invalidate();
    this.reportMeasure(true);
  };

  private lastLabel = "";
  private reportMeasure(force = false) {
    if (!this.onMeasure) return;
    if (this.measurePts.length < 2) {
      if (force) this.onMeasure({ points: this.measurePts.length });
      return;
    }
    const [a, b] = this.measurePts;
    const mid = a.clone().add(b).multiplyScalar(0.5).project(this.camera);
    const r = this.canvas.getBoundingClientRect();
    const label = { x: ((mid.x + 1) / 2) * r.width, y: ((1 - mid.y) / 2) * r.height, metres: a.distanceTo(b) };
    const key = `${Math.round(label.x)},${Math.round(label.y)}`;
    if (!force && key === this.lastLabel) return;
    this.lastLabel = key;
    this.onMeasure({ points: 2, label });
  }

  private resize() {
    const { clientWidth: w, clientHeight: h } = this.canvas;
    if (!w || !h) return;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.invalidate();
  }

  private stats(bytes: number, size: THREE.Vector3): ModelStats {
    let triangles = 0, vertices = 0, meshes = 0, hasUVs = true, hasNormals = true;
    const mats = new Map<string, THREE.MeshStandardMaterial>();
    const textures = new Set<THREE.Texture>();
    this.model!.traverse((o) => {
      if (!(o instanceof THREE.Mesh)) return;
      meshes++;
      const g = o.geometry as THREE.BufferGeometry;
      vertices += g.attributes.position.count;
      triangles += (g.index ? g.index.count : g.attributes.position.count) / 3;
      if (!g.attributes.uv) hasUVs = false;
      if (!g.attributes.normal) hasNormals = false;
      for (const m of [o.material].flat() as THREE.MeshStandardMaterial[]) {
        mats.set(m.name || "unnamed", m);
        for (const t of [m.map, m.normalMap, m.roughnessMap, m.metalnessMap, m.emissiveMap]) if (t) textures.add(t);
      }
    });
    const animated = new Set(this.clipList.flatMap((c) => c.tracks.map((tr) => tr.name.split(".")[0])));
    return {
      animation: this.clipList.length ? { clips: this.clipList.map((c) => ({ name: c.name, duration: c.duration, channels: c.tracks.length })), nodes: animated.size } : undefined,
      bytes, triangles, vertices, meshes, hasUVs, hasNormals, textures: textures.size,
      size: [size.x, size.y, size.z],
      materials: [...mats].map(([name, m]) => ({ name, color: `#${m.color?.getHexString() ?? "888888"}`, metal: m.metalness ?? 0, rough: m.roughness ?? 1 })),
    };
  }
}

function makeChecker(): THREE.Texture {
  const c = document.createElement("canvas");
  c.width = c.height = 256;
  const g = c.getContext("2d")!;
  for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) {
    g.fillStyle = (x + y) % 2 ? "#2b3138" : `hsl(${(x * 8 + y) * 5.6}, 55%, 62%)`;
    g.fillRect(x * 32, y * 32, 32, 32);
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  return t;
}
