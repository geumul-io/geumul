// The net scene from spikes/blender/scenes.py, rebuilt in three.js. Runs in
// the page. Spike code.
//
// Kept as close to the Blender scene as two engines allow: the same
// icosphere (42 knots, 120 struts), strut and knot sizes, colors (Blender's
// linear values), a 50mm lens on a 36mm sensor, 20 degrees up and -35 around,
// and the subject framed by its farthest point with 15% padding.

import * as THREE from "three";
import { mergeVertices } from "three/addons/utils/BufferGeometryUtils.js";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";

const linear = (r, g, b) => new THREE.Color().setRGB(r, g, b, THREE.LinearSRGBColorSpace);

let renderer = null;

function getRenderer(size, transparent) {
  if (!renderer) {
    renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.NoToneMapping; // Blender scenes use "Standard"
    document.body.appendChild(renderer.domElement);
  }
  renderer.setPixelRatio(1);
  renderer.setSize(size, size, false);
  renderer.setClearColor(linear(0.6, 0.6, 0.6).multiplyScalar(0.8), transparent ? 0 : 1);
  return renderer;
}

// Blender's icosphere (subdivisions=2) has a vertex at each pole; three's
// IcosahedronGeometry does not. Turn one vertex to point straight up.
function icosphere() {
  let geo = new THREE.IcosahedronGeometry(1, 1);
  geo.deleteAttribute("normal");
  geo.deleteAttribute("uv");
  geo = mergeVertices(geo);
  const p = geo.attributes.position;
  const first = new THREE.Vector3().fromBufferAttribute(p, 0).normalize();
  geo.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(first, new THREE.Vector3(0, 1, 0)));
  const verts = [];
  for (let i = 0; i < p.count; i++) verts.push(new THREE.Vector3().fromBufferAttribute(p, i));
  const edges = new Map();
  const idx = geo.index.array;
  for (let t = 0; t < idx.length; t += 3) {
    for (const [a, b] of [[idx[t], idx[t + 1]], [idx[t + 1], idx[t + 2]], [idx[t + 2], idx[t]]]) {
      const key = a < b ? `${a},${b}` : `${b},${a}`;
      edges.set(key, [Math.min(a, b), Math.max(a, b)]);
    }
  }
  return { verts, edges: [...edges.values()] };
}

export function buildNet() {
  const scene = new THREE.Scene();
  const { verts, edges } = icosphere();

  const strutMat = new THREE.MeshStandardMaterial({ color: linear(0.05, 0.45, 0.55), metalness: 0.6, roughness: 0.3 });
  const knotMat = new THREE.MeshStandardMaterial({ color: linear(0.95, 0.62, 0.15), metalness: 0, roughness: 0.35 });

  // Blender's Wireframe modifier at thickness 0.03 makes square struts 0.03
  // across; a round strut of radius 0.015 is the nearest match.
  const strutGeo = new THREE.CylinderGeometry(0.015, 0.015, 1, 8, 1, true);
  const struts = new THREE.InstancedMesh(strutGeo, strutMat, edges.length);
  const up = new THREE.Vector3(0, 1, 0);
  const m = new THREE.Matrix4();
  edges.forEach(([a, b], i) => {
    const va = verts[a], vb = verts[b];
    const dir = new THREE.Vector3().subVectors(vb, va);
    const q = new THREE.Quaternion().setFromUnitVectors(up, dir.clone().normalize());
    m.compose(va.clone().add(vb).multiplyScalar(0.5), q, new THREE.Vector3(1, dir.length(), 1));
    struts.setMatrixAt(i, m);
  });
  scene.add(struts);

  const knots = new THREE.InstancedMesh(new THREE.SphereGeometry(0.055, 16, 8), knotMat, verts.length);
  verts.forEach((v, i) => knots.setMatrixAt(i, m.makeTranslation(v.x, v.y, v.z)));
  scene.add(knots);

  return { scene, radius: 1 + 0.055 };
}

function light(scene, renderer) {
  // Blender has a grey world (0.6 at 0.8 strength) lighting from every side,
  // a sun, and two area lights. Stand-ins: a soft room environment, a sun,
  // and two directional lights from the same spots.
  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  scene.environmentIntensity = 0.6;
  pmrem.dispose();
  const sun = new THREE.DirectionalLight(0xffffff, 2.0);
  sun.position.set(0.6, 1, 0.4);
  scene.add(sun);
  // Blender (x, y, z) is three (x, z, -y).
  for (const [i, pos] of [[2.5, [3, 4, 3]], [1.6, [-3, 2, -3]]]) {
    const d = new THREE.DirectionalLight(0xffffff, i);
    d.position.set(...pos);
    scene.add(d);
  }
}

function camera(radius) {
  const lens = 50, sensor = 36;
  const fov = 2 * Math.atan(sensor / (2 * lens));
  const dist = (radius / Math.sin(fov / 2)) * 1.15;
  const elev = THREE.MathUtils.degToRad(20), az = THREE.MathUtils.degToRad(-35);
  const cam = new THREE.PerspectiveCamera(THREE.MathUtils.radToDeg(fov), 1, dist / 100, dist * 10);
  const flat = dist * Math.cos(elev);
  // Blender puts the camera at -Y, turned by the azimuth about Z.
  cam.position.set(flat * Math.sin(-az) * -1, dist * Math.sin(elev), flat * Math.cos(az));
  cam.lookAt(0, 0, 0);
  return cam;
}

// One job, the same shape as render.py's render_job: build, light, frame,
// render, and hand back a PNG data URL with per-phase timings.
export async function renderJob({ size = 1024, transparent = true } = {}) {
  const t0 = performance.now();
  const r = getRenderer(size, transparent);
  const { scene, radius } = buildNet();
  light(scene, r);
  const cam = camera(radius);
  const t1 = performance.now();
  r.render(scene, cam);
  r.getContext().finish();
  const t2 = performance.now();
  const png = r.domElement.toDataURL("image/png");
  const t3 = performance.now();
  scene.traverse((o) => { o.geometry?.dispose(); o.material?.dispose?.(); });
  scene.environment?.dispose();
  return { png, ms: { setup: +(t1 - t0).toFixed(1), render: +(t2 - t1).toFixed(1), encode: +(t3 - t2).toFixed(1), total: +(t3 - t0).toFixed(1) } };
}
