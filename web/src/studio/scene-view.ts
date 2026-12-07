// A scene file as three.js objects: the studio's side of the adapter in
// research/hybrid-split-report. It builds what the file says, and on every
// later push it changes only what differs, by name: a light's intensity is
// set on the light that's there, and a GLB is fetched again only when its
// file changed. That keeps an edit to one value well under a frame.

import * as THREE from "three";
import { clone as cloneSkinned } from "three/addons/utils/SkeletonUtils.js";
import { HDRLoader } from "three/addons/loaders/HDRLoader.js";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import type { Light, Material, Primitive, Scene, SceneObject } from "@/scene/types.ts";
import { DEFAULT_MATERIAL } from "@/scene/validate.ts";
import { formatOf, loadModel, type ModelFormat, type ParsedModel } from "@/viewer/load-model.ts";
import type { Pose } from "@/scene/feed.ts";
import { isRobot } from "@/scene/robot.ts";
import type { URDFRobot } from "urdf-loader";
import { jointDefs, loadRobot, poseRobot } from "./robot.ts";
import type { JointDef } from "./joints";

/** The folder of a project file's URL ("/api/projects/p/files/models/"), for what an OBJ names beside it; undefined for another route. */
function folderOf(url: string | undefined): string | undefined {
  const path = url?.split("?")[0];
  return path?.includes("/files/") ? path.slice(0, path.lastIndexOf("/") + 1) : undefined;
}

/** A scene's files by the name it gives them: where the page fetches each, its change time, for an OBJ the folder its MTL files are read from (else the folder of a /files/ URL), and for a robot its meshes' URLs, by the path the .urdf writes. */
export type FileUrls = Record<string, { url: string; mtime: number; beside?: string; meshes?: Record<string, string> }>;

/** What a pick in the viewport or the outliner selects: "objects.net", "lights.key", "camera". */
export type SelectKey = string;

const DEG = Math.PI / 180;

interface Node {
  object: THREE.Object3D;
  /** The file's `visible`, for an object: what it is when the studio hides nothing. */
  saved?: boolean;
  /** What the geometry was made from; rebuilt only when this changes. */
  shape?: string;
  /** An object's own place in the file, for when a feed's pose lets go of it. */
  own?: Pick<SceneObject, "at" | "rotate">;
  /** A robot, once loaded, and the pose the file last gave it. */
  robot?: URDFRobot;
  pose?: { joints?: Record<string, number | string>; units: string };
}

export class SceneView {
  readonly root = new THREE.Group();
  private scene: THREE.Scene;
  private renderer: THREE.WebGLRenderer;
  private onChange: () => void;
  private nodes = new Map<SelectKey, Node>();
  /** Objects hidden from the studio's view by the outliner's eyes; the file doesn't know. */
  private lookHidden: ReadonlySet<string> = new Set();
  private materials = new Map<string, THREE.MeshPhysicalMaterial>();
  private defaultMaterial = makeMaterial("default");
  private glbCache = new Map<string, Promise<ParsedModel>>();
  private textures = new Map<string, THREE.Texture>();
  private pmrem: THREE.PMREMGenerator;
  private envKey = "";
  private envTexture: THREE.Texture | null = null;
  private shadowCatcher: THREE.Mesh;
  /** Something moved, loaded or changed since the shadows were last fitted to the scene. */
  private shadowsStale = true;
  /** Loads in flight; the studio waits on this before it says it's drawn. */
  pending = 0;
  /** Each object's model file, as it loads: for "12 of 54 loaded", and what failed and why. */
  private loads = new Map<SelectKey, { url: string; state: "loading" | "done" | "failed"; reason?: string; retry: () => void }>();
  /** Problems the file is fine with but this renderer can't show; the page lists them. */
  notes: string[] = [];

  constructor(scene: THREE.Scene, renderer: THREE.WebGLRenderer, onChange: () => void) {
    this.scene = scene;
    this.renderer = renderer;
    this.onChange = () => {
      this.shadowsStale = true;
      onChange();
    };
    this.pmrem = new THREE.PMREMGenerator(renderer);
    this.root.name = "scene";
    scene.add(this.root);
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFShadowMap;
    // The floor takes shadows and is otherwise invisible: the grid shows through.
    // It writes no depth, so it never hides the grid, and it sits just under the floor (fitShadows), so a scene's own
    // floor hides it rather than fighting it for the same depth: that fight flickers as the camera moves.
    this.shadowCatcher = new THREE.Mesh(new THREE.PlaneGeometry(40, 40).rotateX(-Math.PI / 2), new THREE.ShadowMaterial({ opacity: 0.22, depthWrite: false }));
    this.shadowCatcher.receiveShadow = true;
    this.shadowCatcher.renderOrder = -1;
    scene.add(this.shadowCatcher);
    // Three calls this before it draws the shadow maps, so a frame never shows shadows fitted to the scene before.
    scene.onBeforeRender = () => {
      if (!this.shadowsStale) return;
      this.shadowsStale = false;
      this.fitShadows();
    };
  }

  apply(data: Scene, files: FileUrls) {
    this.notes = [];
    this.applyMaterials(data);
    const seen = new Set<SelectKey>();
    for (const [name, def] of Object.entries(data.objects)) {
      const key = `objects.${name}`;
      seen.add(key);
      this.applyObject(key, name, def, data, files);
    }
    for (const [name, def] of Object.entries(data.lights)) {
      const key = `lights.${name}`;
      seen.add(key);
      this.applyLight(key, name, def, data);
    }
    for (const [key, node] of this.nodes) {
      if (!seen.has(key)) {
        this.root.remove(node.object);
        disposeTree(node.object);
        this.nodes.delete(key);
      }
    }
    this.applyEnvironment(data, files);
    this.renderer.toneMapping = data.look.toneMapping === "pbr-neutral" ? THREE.NeutralToneMapping : THREE.NoToneMapping;
    this.renderer.toneMappingExposure = 2 ** data.look.exposure;
    this.onChange();
  }

  /** Hide these objects from the view, by name, and show every other one the file shows. */
  setLookHidden(names: ReadonlySet<string>) {
    this.lookHidden = names;
    let changed = false;
    for (const [key, node] of this.nodes) {
      if (!key.startsWith("objects.")) continue;
      const visible = (node.saved ?? true) && !names.has(key.slice("objects.".length));
      if (node.object.visible !== visible) {
        node.object.visible = visible;
        changed = true;
      }
    }
    if (changed) this.onChange();
  }

  /** The object a key names, for the selection outline. */
  objectFor(key: SelectKey): THREE.Object3D | undefined {
    return this.nodes.get(key)?.object;
  }

  /** What's under a ray: the key of the nearest scene object or light hit. */
  pick(raycaster: THREE.Raycaster): SelectKey | undefined {
    return this.hit(raycaster)?.key;
  }

  /** Where a ray meets the nearest scene object or light: what a mouse drag turns the view about. */
  pointAt(raycaster: THREE.Raycaster): THREE.Vector3 | undefined {
    return this.hit(raycaster)?.point;
  }

  private hit(raycaster: THREE.Raycaster): { key: SelectKey; point: THREE.Vector3 } | undefined {
    for (const hit of raycaster.intersectObject(this.root, true)) {
      let o: THREE.Object3D | null = hit.object;
      while (o && !o.userData.select) o = o.parent;
      if (o && o.visible) return { key: o.userData.select as SelectKey, point: hit.point };
    }
    return undefined;
  }

  /** The box around everything visible, for framing; empty if there's nothing. */
  bounds(): THREE.Box3 {
    const box = new THREE.Box3();
    for (const [key, node] of this.nodes) if (key.startsWith("objects.") && node.object.visible) box.expandByObject(node.object);
    return box;
  }

  /**
   * Fits the ground that catches shadows, and every directional light's shadow camera, to the scene, so a shadow is
   * neither clipped (a 40 m building under a fixed 8 m shadow box) nor blurred (a chair under a 40 m one). The
   * camera stays on the light's line, so its marker stays put; its box is fitted around the scene and around where
   * the scene's shadow lands on the ground.
   */
  private fitShadows() {
    const box = this.bounds();
    const catcher = this.shadowCatcher;
    if (box.isEmpty()) return;
    const centre = box.getCenter(new THREE.Vector3());
    const reach = boxReach(box);
    // The catcher is the floor, under the scene, at least as big as it was. It sits a thousandth of the scene's
    // size under y = 0 (4 cm under a 40 m building, 2 mm under a chair): far enough below a floor the scene draws
    // at 0 to stay hidden under it at any distance, too little to see where a shadow falls on the bare ground.
    const side = Math.max(40, reach * 4);
    catcher.scale.set(side / 40, 1, side / 40);
    catcher.position.set(centre.x, -Math.max(reach * 1e-3, 0.002), centre.z);

    this.root.updateMatrixWorld(true);
    for (const node of this.nodes.values()) {
      const light = node.object.userData.light as THREE.Light | undefined;
      if (light instanceof THREE.DirectionalLight && light.castShadow) fitDirectionalShadow(light, box);
    }
  }

  dispose() {
    for (const node of this.nodes.values()) disposeTree(node.object);
    for (const m of this.materials.values()) m.dispose();
    for (const t of this.textures.values()) t.dispose();
    this.defaultMaterial.dispose();
    this.envTexture?.dispose();
    this.pmrem.dispose();
    this.shadowCatcher.geometry.dispose();
    (this.shadowCatcher.material as THREE.Material).dispose();
    this.scene.remove(this.root, this.shadowCatcher);
    this.scene.onBeforeRender = () => {};
  }

  // ---- materials ----

  private applyMaterials(data: Scene) {
    for (const [name, def] of Object.entries(data.materials)) {
      let m = this.materials.get(name);
      if (!m) this.materials.set(name, (m = makeMaterial(name)));
      setMaterial(m, def, this.texture(def.baseColorTexture));
    }
    for (const [name, m] of this.materials) {
      if (!data.materials[name]) {
        m.dispose();
        this.materials.delete(name);
      }
    }
  }

  private texture(url: string | undefined): THREE.Texture | null {
    if (!url) return null;
    let t = this.textures.get(url);
    if (!t) {
      this.pending++;
      t = new THREE.TextureLoader().load(
        url,
        () => {
          this.pending--;
          this.onChange();
        },
        undefined,
        () => {
          this.pending--;
          this.notes.push(`couldn't load ${url}`);
        },
      );
      t.colorSpace = THREE.SRGBColorSpace; // glTF: base colour textures are sRGB
      t.flipY = false;
      this.textures.set(url, t);
    }
    return t;
  }

  // ---- a feed's pose (scene/feed.ts) ----

  private pose: Pose | null = null;

  /** Lays a feed's pose over the objects it names, without changing the scene; null gives each its own place back. */
  setPose(pose: Pose | null) {
    this.pose = pose;
    for (const [key, node] of this.nodes) if (key.startsWith("objects.")) this.place(node, key.slice("objects.".length));
    this.shadowsStale = true;
    this.onChange();
  }

  /** An object where the pose puts it, else where its file does. */
  private place(node: Node, name: string) {
    const own = node.own;
    if (!own) return;
    const p = this.pose?.[name];
    const o = node.object;
    if (p?.at) o.position.copy(p.at);
    else o.position.set(...own.at);
    if (p?.rot) o.quaternion.copy(p.rot);
    else o.rotation.set(own.rotate[0] * DEG, own.rotate[1] * DEG, own.rotate[2] * DEG, "XYZ");
    this.poseJoints(node, name);
  }

  /** A robot's joints: the file's, with a feed's over them. */
  private poseJoints(node: Node, name: string) {
    if (!node.robot || !node.pose) return;
    const fed = this.pose?.[name]?.joints;
    poseRobot(node.robot, fed ? { ...node.pose.joints, ...fed } : node.pose.joints, node.pose.units);
  }

  // ---- objects ----

  private applyObject(key: SelectKey, name: string, def: SceneObject, data: Scene, files: FileUrls) {
    let node = this.nodes.get(key);
    if (!node) {
      const group = new THREE.Group();
      group.name = name;
      group.userData.select = key;
      this.root.add(group);
      node = { object: group };
      this.nodes.set(key, node);
    }
    const group = node.object as THREE.Group;
    node.own = { at: def.at, rotate: def.rotate };
    this.place(node, name);
    group.scale.set(...def.scale);
    node.saved = def.visible;
    group.visible = def.visible && !this.lookHidden.has(name);

    const override = def.material ? this.materials.get(def.material) : undefined;
    if (def.build) {
      const shape = JSON.stringify(def.build);
      if (node.shape !== shape) {
        clearChildren(group);
        const mesh = new THREE.Mesh(primitiveGeometry(def.build), this.defaultMaterial);
        mesh.castShadow = mesh.receiveShadow = true;
        group.add(mesh);
        node.shape = shape;
      }
    } else if (def.source) {
      const file = files[def.source];
      const shape = file ? `${file.url}?v=${file.mtime}` : "";
      node.pose = { joints: def.joints, units: data.units };
      if (node.shape !== shape) {
        node.shape = shape;
        node.robot = undefined;
        clearChildren(group);
        if (shape && isRobot(def.source)) this.loadRobot(shape, file.meshes ?? {}, group, node, key, data);
        else if (shape) this.loadGlb(shape, formatOf(def.source), group, node, key, data, file?.beside ?? folderOf(file?.url));
      }
      this.poseJoints(node, name);
    }
    // Materials: the object's own, else a scene material named as the GLB's is, else the GLB's.
    group.traverse((o) => {
      if (!(o instanceof THREE.Mesh)) return;
      if (o.userData.ownMaterial === undefined) o.userData.ownMaterial = o.material;
      const own = o.userData.ownMaterial as THREE.Material;
      o.material = override ?? (own === this.defaultMaterial ? this.defaultMaterial : (this.materials.get(own.name) ?? own));
    });
  }

  /** Each robot's joints, by object name, once it has loaded: the properties panel's Joints. */
  robots(): Record<string, JointDef[]> {
    const out: Record<string, JointDef[]> = {};
    for (const [key, node] of this.nodes) if (node.robot && key.startsWith("objects.")) out[key.slice("objects.".length)] = jointDefs(node.robot);
    return out;
  }

  /** How the scene's model files are loading: objects done of those with one, and the ones that failed, with why. */
  progress(): { done: number; total: number; failed: { name: string; file: string; reason: string }[] } {
    let done = 0;
    let total = 0;
    const failed: { name: string; file: string; reason: string }[] = [];
    for (const [key, load] of this.loads) {
      const node = this.nodes.get(key);
      if (!node || node.shape !== load.url) continue; // removed or replaced since
      total++;
      if (load.state === "done") done++;
      if (load.state === "failed") failed.push({ name: key.slice("objects.".length), file: decodeURIComponent(load.url.split("?")[0].split("/").pop() ?? load.url), reason: load.reason ?? "" });
    }
    return { done, total, failed };
  }

  /** Loads again every model file that failed. */
  retry() {
    for (const load of [...this.loads.values()]) if (load.state === "failed") load.retry();
  }

  /** Loads a model file (glTF, STL or OBJ, by the scene's name for it) into the object's group. */
  private loadGlb(url: string, format: ModelFormat, group: THREE.Group, node: Node, key: SelectKey, data: Scene, beside?: string) {
    this.loads.set(key, { url, state: "loading", retry: () => this.loadGlb(url, format, group, node, key, data, beside) });
    let promise = this.glbCache.get(url);
    if (!promise) {
      promise = loadModel(url, format, { beside });
      this.glbCache.set(url, promise);
    }
    this.pending++;
    promise.then(
      (gltf) => {
        this.pending--;
        if (node.shape !== url || this.nodes.get(key) !== node) return; // replaced meanwhile
        const load = this.loads.get(key);
        if (load?.url === url) load.state = "done";
        // SkeletonUtils' clone rebinds skinned meshes to the copy's own bones; a plain clone would share the cached ones.
        const copy = cloneSkinned(gltf.scene);
        // Its clips, for whoever poses it (the render page's strips); the track names resolve inside the copy.
        copy.userData.animations = gltf.animations;
        copy.traverse((o) => {
          if (!(o instanceof THREE.Mesh)) return;
          o.castShadow = o.receiveShadow = true;
          // A clone shares its geometry with the cached GLB: never dispose it.
          o.geometry.userData.shared = true;
        });
        group.add(copy);
        // Re-run material assignment now the meshes exist.
        const name = key.slice("objects.".length);
        const def = data.objects[name];
        if (def) {
          const override = def.material ? this.materials.get(def.material) : undefined;
          copy.traverse((o) => {
            if (!(o instanceof THREE.Mesh)) return;
            o.userData.ownMaterial = o.material;
            o.material = override ?? this.materials.get((o.material as THREE.Material).name) ?? o.material;
          });
        }
        this.onChange();
      },
      (e: Error) => {
        this.pending--;
        this.glbCache.delete(url);
        this.notes.push(`couldn't load ${url.split("?")[0]}`);
        const load = this.loads.get(key);
        if (load?.url === url) Object.assign(load, { state: "failed", reason: loadReason(e) });
        this.onChange();
      },
    );
  }

  private loadRobot(url: string, meshes: Record<string, string>, group: THREE.Group, node: Node, key: SelectKey, data: Scene) {
    this.loads.set(key, { url, state: "loading", retry: () => this.loadRobot(url, meshes, group, node, key, data) });
    this.pending++;
    loadRobot(url, meshes).then(
      ({ object, robot, problems }) => {
        this.pending--;
        if (node.shape !== url || this.nodes.get(key) !== node) return; // replaced meanwhile
        const load = this.loads.get(key);
        if (load?.url === url) load.state = "done";
        for (const p of problems) this.notes.push(`${key.slice("objects.".length)}: couldn't load mesh ${p}`);
        node.robot = robot;
        this.poseJoints(node, key.slice("objects.".length));
        group.add(object);
        const def = data.objects[key.slice("objects.".length)];
        const override = def?.material ? this.materials.get(def.material) : undefined;
        object.traverse((o) => {
          if (!(o instanceof THREE.Mesh)) return;
          o.userData.ownMaterial = o.material;
          o.material = override ?? this.materials.get((o.material as THREE.Material).name) ?? o.material;
        });
        this.onChange();
      },
      (e: Error) => {
        this.pending--;
        this.notes.push(`couldn't load ${url.split("?")[0]}`);
        const load = this.loads.get(key);
        if (load?.url === url) Object.assign(load, { state: "failed", reason: loadReason(e) });
        this.onChange();
      },
    );
  }

  // ---- lights ----

  private applyLight(key: SelectKey, name: string, def: Light, data: Scene) {
    let node = this.nodes.get(key);
    if (!node || node.shape !== def.type) {
      if (node) {
        this.root.remove(node.object);
        disposeTree(node.object);
      }
      node = { object: makeLight(def.type), shape: def.type };
      node.object.name = name;
      node.object.userData.select = key;
      this.root.add(node.object);
      this.nodes.set(key, node);
    }
    const holder = node.object;
    const light = holder.userData.light as THREE.PointLight | THREE.SpotLight | THREE.DirectionalLight;
    light.color.set(def.color);
    // glTF's units are three's physical units: candela for point and spot, lux for directional.
    light.intensity = def.intensity;
    light.castShadow = def.shadow;
    holder.visible = true;
    if (light instanceof THREE.DirectionalLight) {
      aimDirectional(holder, light, def.direction);
    } else {
      holder.position.set(...def.at);
      if (light instanceof THREE.SpotLight) {
        light.angle = def.angle * DEG;
        light.penumbra = 0.25;
        const target =
          typeof def.target === "string" ? new THREE.Vector3(...data.objects[def.target].at) : def.target ? new THREE.Vector3(...def.target) : new THREE.Vector3();
        light.target.position.copy(target);
        light.target.updateMatrixWorld();
      }
    }
    if (light.shadow) {
      // A directional light's map size and shadow box are fitted to the scene before it draws (fitShadows).
      if (!(light instanceof THREE.DirectionalLight)) light.shadow.mapSize.set(1024, 1024);
      light.shadow.bias = -0.0005;
    }
  }

  // ---- environment ----

  private applyEnvironment(data: Scene, files: FileUrls) {
    const { hdri, intensity, rotate } = data.environment;
    const file = hdri !== "studio" && hdri !== "none" ? files[hdri] : undefined;
    const key = file ? `${file.url}?v=${file.mtime}` : hdri;
    this.scene.environmentIntensity = intensity;
    this.scene.environmentRotation.set(0, rotate * DEG, 0);
    if (key === this.envKey) return;
    this.envKey = key;
    this.envTexture?.dispose();
    this.envTexture = null;
    this.scene.environment = null;
    if (hdri === "none") return;
    if (hdri === "studio") {
      const room = new RoomEnvironment();
      this.envTexture = this.pmrem.fromScene(room, 0.04).texture;
      room.dispose();
      this.scene.environment = this.envTexture;
      return;
    }
    if (!file) return;
    this.pending++;
    new HDRLoader().load(
      key,
      (hdr) => {
        this.pending--;
        if (this.envKey !== key) return hdr.dispose();
        this.envTexture = this.pmrem.fromEquirectangular(hdr).texture;
        hdr.dispose();
        this.scene.environment = this.envTexture;
        this.onChange();
      },
      undefined,
      () => {
        this.pending--;
        this.notes.push(`couldn't load ${hdri}`);
      },
    );
  }
}

function makeMaterial(name: string): THREE.MeshPhysicalMaterial {
  const m = new THREE.MeshPhysicalMaterial();
  m.name = name;
  setMaterial(m, DEFAULT_MATERIAL, null);
  return m;
}

function setMaterial(m: THREE.MeshPhysicalMaterial, def: Material, map: THREE.Texture | null) {
  m.color.set(def.baseColor);
  m.roughness = def.roughness;
  m.metalness = def.metallic;
  m.emissive.set(def.emissive);
  m.emissiveIntensity = def.emissiveStrength;
  m.opacity = def.opacity;
  const transparent = def.opacity < 1;
  if (m.transparent !== transparent || m.map !== map) m.needsUpdate = true;
  m.transparent = transparent;
  m.map = map;
}

function primitiveGeometry(p: Primitive): THREE.BufferGeometry {
  switch (p.primitive) {
    case "box":
      return new THREE.BoxGeometry(...p.size);
    case "sphere":
      return new THREE.SphereGeometry(p.radius, 48, 24);
    case "cylinder":
      return new THREE.CylinderGeometry(p.radius, p.radius, p.height, 48);
    case "cone":
      return new THREE.ConeGeometry(p.radius, p.height, 48);
    case "torus":
      return new THREE.TorusGeometry(p.radius, p.tube, 24, 64);
    case "plane":
      return new THREE.PlaneGeometry(p.size[0], p.size[1]).rotateX(-Math.PI / 2);
  }
}

/** A light, inside a group that also holds a small marker the viewport can pick. */
/**
 * Points a directional light's holder along `direction`, 6 m from the origin, its +z (and its marker) facing the
 * origin. The light sits on the holder and its target at the origin, so it travels along `direction`. (A
 * DirectionalLight starts at (0, 1, 0): left there, it travelled along the holder's -y, at right angles to it.)
 */
export function aimDirectional(holder: THREE.Object3D, light: THREE.DirectionalLight, direction: readonly [number, number, number]) {
  holder.position.copy(new THREE.Vector3(...direction).normalize().multiplyScalar(-6));
  holder.lookAt(0, 0, 0);
  light.position.set(0, 0, 0);
  light.target.position.set(0, 0, holder.position.length());
}

/** The longest side of a box, at least a metre. */
function boxReach(box: THREE.Box3): number {
  const size = box.getSize(new THREE.Vector3());
  return Math.max(size.x, size.y, size.z, 1);
}

/**
 * Fits a directional light's shadow camera to `box` (in world space, the light's matrices current): what casts, and
 * where its shadow lands on the floor (y = 0). The camera stays on the light's line, so its marker stays put: an
 * orthographic box can sit off its axis, and its near plane behind it. A fixed box clips a big scene's shadow to a
 * wedge, and blurs a small one's.
 */
export function fitDirectionalShadow(light: THREE.DirectionalLight, box: THREE.Box3) {
  const reach = boxReach(box);
  const corners: THREE.Vector3[] = [];
  for (const x of [box.min.x, box.max.x]) for (const y of [box.min.y, box.max.y]) for (const z of [box.min.z, box.max.z]) corners.push(new THREE.Vector3(x, y, z));
  const from = light.getWorldPosition(new THREE.Vector3());
  const to = light.target.getWorldPosition(new THREE.Vector3());
  const travel = to.clone().sub(from).normalize();
  const points = [...corners];
  if (travel.y < -1e-3) for (const c of corners) if (c.y > 0) points.push(c.clone().addScaledVector(travel, -c.y / travel.y));
  // The shadow camera's view, as three sets it: at the light, looking at the target, y up.
  const cam = light.shadow.camera;
  cam.position.copy(from);
  cam.lookAt(to);
  cam.updateMatrixWorld();
  const view = cam.matrixWorldInverse;
  const inView = new THREE.Box3().setFromPoints(points.map((p) => p.clone().applyMatrix4(view)));
  const margin = reach * 0.02;
  cam.left = inView.min.x - margin;
  cam.right = inView.max.x + margin;
  cam.bottom = inView.min.y - margin;
  cam.top = inView.max.y + margin;
  // The camera looks down -z.
  cam.near = -inView.max.z - margin;
  cam.far = -inView.min.z + margin;
  cam.updateProjectionMatrix();
  // Past a room's size, a bigger map keeps the texels from growing past a few centimetres.
  const map = reach > 12 ? 2048 : 1024;
  if (light.shadow.mapSize.x !== map) {
    light.shadow.mapSize.set(map, map);
    light.shadow.map?.dispose();
    light.shadow.map = null;
  }
  // A texel spans more of a big scene: push the lookup out along the normal by about one, or a flat floor shadows itself.
  light.shadow.normalBias = (Math.max(cam.right - cam.left, cam.top - cam.bottom) / map) * 1.5;
}

/** Why a model file didn't load, in words: three's loader says "fetch for … responded with 404: Not Found". */
function loadReason(e: Error): string {
  const status = /responded with (\d+)/.exec(e.message)?.[1];
  if (status === "404") return "the file isn't there";
  if (status) return `the server said ${status}`;
  if (e instanceof TypeError) return "the server didn't answer";
  return `it isn't a model three.js can read (${e.message})`;
}

function makeLight(type: Light["type"]): THREE.Object3D {
  const holder = new THREE.Group();
  const light = type === "point" ? new THREE.PointLight() : type === "spot" ? new THREE.SpotLight() : new THREE.DirectionalLight();
  if (light instanceof THREE.PointLight || light instanceof THREE.SpotLight) light.decay = 2;
  holder.add(light);
  if (light instanceof THREE.SpotLight || light instanceof THREE.DirectionalLight) holder.add(light.target);
  const marker = new THREE.Mesh(new THREE.OctahedronGeometry(0.05), new THREE.MeshBasicMaterial({ color: 0xffd27a, wireframe: true }));
  marker.userData.marker = true;
  holder.add(marker);
  holder.userData.light = light;
  return holder;
}

function clearChildren(group: THREE.Object3D) {
  for (const child of [...group.children]) {
    group.remove(child);
    disposeTree(child);
  }
}

/** Frees geometry the studio made, and the light markers' materials. Scene materials and cached GLBs are shared, so they stay. */
function disposeTree(o: THREE.Object3D) {
  o.traverse((x) => {
    if (!(x instanceof THREE.Mesh)) return;
    if (!x.geometry.userData.shared) x.geometry.dispose();
    if (x.userData.marker) (x.material as THREE.Material).dispose();
  });
}
