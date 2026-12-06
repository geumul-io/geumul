// A scene file as three.js objects: the studio's side of the adapter in
// research/hybrid-split-report. It builds what the file says, and on every
// later push it changes only what differs, by name: a light's intensity is
// set on the light that's there, and a GLB is fetched again only when its
// file changed. That keeps an edit to one value well under a frame.

import * as THREE from "three";
import { GLTFLoader, type GLTF } from "three/addons/loaders/GLTFLoader.js";
import { clone as cloneSkinned } from "three/addons/utils/SkeletonUtils.js";
import { HDRLoader } from "three/addons/loaders/HDRLoader.js";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import type { Light, Material, Primitive, Scene, SceneObject } from "@/scene/types.ts";
import { DEFAULT_MATERIAL } from "@/scene/validate.ts";

export type FileUrls = Record<string, { url: string; mtime: number }>;

/** What a pick in the viewport or the outliner selects: "objects.net", "lights.key", "camera". */
export type SelectKey = string;

const DEG = Math.PI / 180;

interface Node {
  object: THREE.Object3D;
  /** What the geometry was made from; rebuilt only when this changes. */
  shape?: string;
}

export class SceneView {
  readonly root = new THREE.Group();
  private scene: THREE.Scene;
  private renderer: THREE.WebGLRenderer;
  private onChange: () => void;
  private nodes = new Map<SelectKey, Node>();
  private materials = new Map<string, THREE.MeshPhysicalMaterial>();
  private defaultMaterial = makeMaterial("default");
  private gltf = new GLTFLoader();
  private glbCache = new Map<string, Promise<GLTF>>();
  private textures = new Map<string, THREE.Texture>();
  private pmrem: THREE.PMREMGenerator;
  private envKey = "";
  private envTexture: THREE.Texture | null = null;
  private shadowCatcher: THREE.Mesh;
  /** Loads in flight; the studio waits on this before it says it's drawn. */
  pending = 0;
  /** Problems the file is fine with but this renderer can't show; the page lists them. */
  notes: string[] = [];

  constructor(scene: THREE.Scene, renderer: THREE.WebGLRenderer, onChange: () => void) {
    this.scene = scene;
    this.renderer = renderer;
    this.onChange = onChange;
    this.pmrem = new THREE.PMREMGenerator(renderer);
    this.root.name = "scene";
    scene.add(this.root);
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFShadowMap;
    // The floor takes shadows and is otherwise invisible: the grid shows through.
    this.shadowCatcher = new THREE.Mesh(new THREE.PlaneGeometry(40, 40).rotateX(-Math.PI / 2), new THREE.ShadowMaterial({ opacity: 0.22 }));
    this.shadowCatcher.receiveShadow = true;
    this.shadowCatcher.renderOrder = -1;
    scene.add(this.shadowCatcher);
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

  /** The object a key names, for the selection outline. */
  objectFor(key: SelectKey): THREE.Object3D | undefined {
    return this.nodes.get(key)?.object;
  }

  /** What's under a ray: the key of the nearest scene object or light hit. */
  pick(raycaster: THREE.Raycaster): SelectKey | undefined {
    for (const hit of raycaster.intersectObject(this.root, true)) {
      let o: THREE.Object3D | null = hit.object;
      while (o && !o.userData.select) o = o.parent;
      if (o && o.visible) return o.userData.select as SelectKey;
    }
    return undefined;
  }

  /** The box around everything visible, for framing; empty if there's nothing. */
  bounds(): THREE.Box3 {
    const box = new THREE.Box3();
    for (const [key, node] of this.nodes) if (key.startsWith("objects.") && node.object.visible) box.expandByObject(node.object);
    return box;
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
    group.position.set(...def.at);
    group.rotation.set(def.rotate[0] * DEG, def.rotate[1] * DEG, def.rotate[2] * DEG, "XYZ");
    group.scale.set(...def.scale);
    group.visible = def.visible;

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
      if (node.shape !== shape) {
        node.shape = shape;
        clearChildren(group);
        if (shape) this.loadGlb(shape, group, node, key, data);
      }
    }
    // Materials: the object's own, else a scene material named as the GLB's is, else the GLB's.
    group.traverse((o) => {
      if (!(o instanceof THREE.Mesh)) return;
      if (o.userData.ownMaterial === undefined) o.userData.ownMaterial = o.material;
      const own = o.userData.ownMaterial as THREE.Material;
      o.material = override ?? (own === this.defaultMaterial ? this.defaultMaterial : (this.materials.get(own.name) ?? own));
    });
  }

  private loadGlb(url: string, group: THREE.Group, node: Node, key: SelectKey, data: Scene) {
    let promise = this.glbCache.get(url);
    if (!promise) {
      promise = this.gltf.loadAsync(url);
      this.glbCache.set(url, promise);
    }
    this.pending++;
    promise.then(
      (gltf) => {
        this.pending--;
        if (node.shape !== url || this.nodes.get(key) !== node) return; // replaced meanwhile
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
      () => {
        this.pending--;
        this.glbCache.delete(url);
        this.notes.push(`couldn't load ${url.split("?")[0]}`);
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
      const d = new THREE.Vector3(...def.direction).normalize();
      holder.position.copy(d.multiplyScalar(-6));
      light.target.position.set(0, 0, 0);
      light.target.updateMatrixWorld();
      // Point the marker along the light, and follow it with the target.
      holder.lookAt(0, 0, 0);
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
      light.shadow.mapSize.set(1024, 1024);
      light.shadow.bias = -0.0005;
      if (light instanceof THREE.DirectionalLight) {
        const cam = light.shadow.camera;
        cam.left = cam.bottom = -4;
        cam.right = cam.top = 4;
        cam.near = 0.1;
        cam.far = 20;
        cam.updateProjectionMatrix();
      }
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
