// Reading a glTF (.glb or .gltf) for `geumul inspect`, without a renderer: the
// JSON part says nearly everything, since every POSITION accessor carries its
// min and max. Sizes come from those boxes, carried through each node's
// transform; triangle counts from the accessors' counts; texture sizes from
// the first bytes of each image.

import { readFileSync, statSync } from "node:fs";
import path from "node:path";

export type Mat4 = number[]; // column-major, as glTF writes it

export interface GltfMesh {
  /** The node's name (or its mesh's). */
  name: string;
  /** Depth in the node tree, for drawing it. */
  depth: number;
  /** Null for a node with no mesh (a group). */
  triangles: number | null;
  vertices: number;
  /** World-space box, metres. */
  min: [number, number, number];
  max: [number, number, number];
  /** World-space position of the node's origin, metres. */
  at: [number, number, number];
  materials: string[];
  /** A mirrored node (negative scale): its faces render inside out in most tools. */
  mirrored: boolean;
  /** Last child at its depth, for the tree's └─. */
  last: boolean;
}

export interface GltfMaterial {
  name: string;
  /** sRGB hex, as a person would write it. */
  baseColor: string;
  alpha: number;
  roughness: number;
  metallic: number;
  texture?: string;
  alphaMode: string;
}

export interface GltfInfo {
  file: string;
  bytes: number;
  version: string;
  nodes: GltfMesh[];
  materials: GltfMaterial[];
  textures: { name: string; width?: number; height?: number }[];
  triangles: number;
  vertices: number;
  min: [number, number, number];
  max: [number, number, number];
  extensionsUsed: string[];
  extensionsRequired: string[];
  /** Animation clips; empty for a static model. */
  clips: GltfClip[];
  warnings: string[];
}

export interface GltfClip {
  name: string;
  /** Seconds: the latest keyframe time of any of its samplers. */
  duration: number;
  /** How many node properties it animates. */
  channels: number;
}

interface Json {
  asset?: { version?: string };
  scene?: number;
  scenes?: { nodes?: number[] }[];
  nodes?: { name?: string; mesh?: number; children?: number[]; matrix?: number[]; translation?: number[]; rotation?: number[]; scale?: number[] }[];
  meshes?: { name?: string; primitives: { attributes: Record<string, number>; indices?: number; mode?: number; material?: number }[] }[];
  accessors?: { count: number; min?: number[]; max?: number[] }[];
  materials?: {
    name?: string;
    alphaMode?: string;
    pbrMetallicRoughness?: { baseColorFactor?: number[]; roughnessFactor?: number; metallicFactor?: number; baseColorTexture?: { index: number } };
  }[];
  textures?: { source?: number }[];
  images?: { name?: string; uri?: string; bufferView?: number; mimeType?: string }[];
  bufferViews?: { buffer: number; byteOffset?: number; byteLength: number }[];
  buffers?: { uri?: string; byteLength: number }[];
  extensionsUsed?: string[];
  extensionsRequired?: string[];
  animations?: { name?: string; channels?: unknown[]; samplers?: { input: number }[] }[];
}

/** Extensions three.js's GLTFLoader reads; a required one outside this list won't load in the studio. */
const SUPPORTED = new Set([
  "KHR_draco_mesh_compression",
  "KHR_materials_clearcoat",
  "KHR_materials_dispersion",
  "KHR_materials_emissive_strength",
  "KHR_materials_ior",
  "KHR_materials_iridescence",
  "KHR_materials_sheen",
  "KHR_materials_specular",
  "KHR_materials_transmission",
  "KHR_materials_unlit",
  "KHR_materials_volume",
  "KHR_materials_anisotropy",
  "KHR_mesh_quantization",
  "KHR_texture_basisu",
  "KHR_texture_transform",
  "KHR_lights_punctual",
  "EXT_meshopt_compression",
  "EXT_mesh_gpu_instancing",
  "EXT_texture_webp",
  "EXT_texture_avif",
]);

export class GltfError extends Error {}

export function readGltf(file: string): GltfInfo {
  const data = readFileSync(file);
  let json: Json;
  let bin: Buffer | undefined;
  if (data.subarray(0, 4).toString("latin1") === "glTF") {
    const length = data.readUInt32LE(8);
    if (length > data.length) throw new GltfError(`${path.basename(file)} is cut short (${data.length} of ${length} bytes)`);
    let offset = 12;
    let text = "";
    while (offset + 8 <= length) {
      const chunkLength = data.readUInt32LE(offset);
      const type = data.readUInt32LE(offset + 4);
      const chunk = data.subarray(offset + 8, offset + 8 + chunkLength);
      if (type === 0x4e4f534a) text = chunk.toString("utf8");
      else if (type === 0x004e4942) bin = chunk;
      offset += 8 + chunkLength;
    }
    if (!text) throw new GltfError(`${path.basename(file)} has no JSON chunk`);
    json = JSON.parse(text) as Json;
  } else {
    try {
      json = JSON.parse(data.toString("utf8")) as Json;
    } catch {
      throw new GltfError(`${path.basename(file)} is neither a GLB nor glTF JSON`);
    }
  }
  return describe(file, statSync(file).size, json, bin);
}

function describe(file: string, bytes: number, json: Json, bin: Buffer | undefined): GltfInfo {
  const warnings: string[] = [];
  const accessors = json.accessors ?? [];
  const materials = (json.materials ?? []).map((m, i): GltfMaterial => {
    const pbr = m.pbrMetallicRoughness ?? {};
    const f = pbr.baseColorFactor ?? [1, 1, 1, 1];
    const texIndex = pbr.baseColorTexture?.index;
    const image = texIndex !== undefined ? json.images?.[json.textures?.[texIndex]?.source ?? -1] : undefined;
    return {
      name: m.name || `material ${i}`,
      baseColor: hex(f),
      alpha: f[3] ?? 1,
      roughness: pbr.roughnessFactor ?? 1,
      metallic: pbr.metallicFactor ?? 1,
      texture: image ? image.name || image.uri || `image ${json.textures![texIndex!].source}` : undefined,
      alphaMode: m.alphaMode ?? "OPAQUE",
    };
  });
  for (const [i, m] of (json.materials ?? []).entries()) {
    if (!m.name || /^Material(\.\d+)?$/.test(m.name)) warnings.push(`material ${m.name ? `"${m.name}"` : i} is an unnamed default; name it, so a scene can refer to it`);
  }

  const textures = (json.images ?? []).map((img, i) => ({ name: img.name || img.uri || `image ${i}`, ...imageSize(img, json, bin) }));

  // Walk the node tree from the scene's roots, carrying each transform down.
  const out: GltfMesh[] = [];
  const all = json.nodes ?? [];
  const roots = json.scenes?.[json.scene ?? 0]?.nodes ?? all.map((_, i) => i).filter((i) => !all.some((n) => n.children?.includes(i)));
  const walk = (index: number, parent: Mat4, depth: number, last: boolean) => {
    const node = all[index];
    if (!node) return;
    const world = multiply(parent, local(node));
    const mesh = node.mesh !== undefined ? json.meshes?.[node.mesh] : undefined;
    let triangles: number | null = null;
    let vertices = 0;
    const box = emptyBox();
    const mats = new Set<string>();
    if (mesh) {
      triangles = 0;
      for (const p of mesh.primitives) {
        const pos = accessors[p.attributes.POSITION];
        if (!pos) continue;
        vertices += pos.count;
        const n = p.indices !== undefined ? (accessors[p.indices]?.count ?? 0) : pos.count;
        const mode = p.mode ?? 4;
        triangles += mode === 4 ? n / 3 : mode === 5 || mode === 6 ? Math.max(0, n - 2) : 0;
        if (p.material !== undefined) mats.add(materials[p.material]?.name ?? `material ${p.material}`);
        if (pos.min && pos.max) expandByCorners(box, pos.min, pos.max, world);
        else warnings.push(`mesh "${mesh.name ?? index}" has a POSITION accessor without min and max`);
      }
      triangles = Math.round(triangles);
    }
    const at = transformPoint(world, [0, 0, 0]);
    const entry: GltfMesh = {
      name: node.name || mesh?.name || `node ${index}`,
      depth,
      triangles,
      vertices,
      min: box.min,
      max: box.max,
      at,
      materials: [...mats],
      mirrored: determinant3(world) < 0,
      last,
    };
    out.push(entry);
    const kids = node.children ?? [];
    kids.forEach((c, i) => walk(c, world, depth + 1, i === kids.length - 1));
    // A group's box is its children's.
    if (!mesh) {
      const sub = out.slice(out.indexOf(entry) + 1).filter((m) => m.depth > depth && m.triangles !== null);
      for (const m of sub) expandByBox(entry, m);
    }
  };
  roots.forEach((r, i) => walk(r, IDENTITY, 0, i === roots.length - 1));

  for (const m of out) if (m.mirrored && m.triangles) warnings.push(`object "${m.name}" is mirrored (negative scale), so its faces point inward in many tools`);
  const total = emptyBox();
  for (const m of out) if (m.triangles !== null) expandByBox(total, m);
  const size = total.max.map((v, i) => v - total.min[i]);
  const biggest = Math.max(...size);
  if (biggest > 100) warnings.push(`it is ${fmt(biggest)} m across: was it saved in millimetres as metres?`);
  else if (biggest > 0 && biggest < 0.005) warnings.push(`it is ${fmt(biggest * 1000)} mm across: was it saved in metres as millimetres?`);
  const required = json.extensionsRequired ?? [];
  for (const e of required) if (!SUPPORTED.has(e)) warnings.push(`it requires ${e}, which the studio can't read`);
  if (!out.some((m) => m.triangles)) warnings.push("it has no meshes");

  // glTF requires min and max on a sampler's input (its keyframe times), so the length is there to read.
  const clips = (json.animations ?? []).map((a, i): GltfClip => {
    let duration = 0;
    for (const s of a.samplers ?? []) {
      const end = accessors[s.input]?.max?.[0];
      if (typeof end === "number") duration = Math.max(duration, end);
      else warnings.push(`animation "${a.name ?? i}" has keyframe times without a max, so its length isn't known`);
    }
    return { name: a.name || `animation ${i}`, duration: +duration.toFixed(3), channels: a.channels?.length ?? 0 };
  });

  return {
    file,
    bytes,
    version: json.asset?.version ?? "?",
    nodes: out,
    materials,
    textures,
    triangles: out.reduce((n, m) => n + (m.triangles ?? 0), 0),
    vertices: out.reduce((n, m) => n + m.vertices, 0),
    min: total.min,
    max: total.max,
    extensionsUsed: json.extensionsUsed ?? [],
    extensionsRequired: required,
    clips,
    warnings,
  };
}

function imageSize(img: { uri?: string; bufferView?: number }, json: Json, bin: Buffer | undefined): { width?: number; height?: number } {
  let bytes: Buffer | undefined;
  if (img.bufferView !== undefined && bin) {
    const view = json.bufferViews?.[img.bufferView];
    if (view) bytes = bin.subarray(view.byteOffset ?? 0, (view.byteOffset ?? 0) + view.byteLength);
  } else if (img.uri?.startsWith("data:")) {
    bytes = Buffer.from(img.uri.slice(img.uri.indexOf(",") + 1), "base64");
  }
  if (!bytes) return {};
  // PNG: the IHDR chunk follows the 8-byte signature.
  if (bytes.length > 24 && bytes.readUInt32BE(0) === 0x89504e47) return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
  // JPEG: the first start-of-frame marker.
  if (bytes.length > 4 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    let i = 2;
    while (i + 9 < bytes.length) {
      if (bytes[i] !== 0xff) return {};
      const marker = bytes[i + 1];
      const len = bytes.readUInt16BE(i + 2);
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        return { height: bytes.readUInt16BE(i + 5), width: bytes.readUInt16BE(i + 7) };
      }
      i += 2 + len;
    }
  }
  return {};
}

/** Linear colour factors to an sRGB hex. */
function hex(f: number[]): string {
  const c = (v: number) => {
    const s = v <= 0.0031308 ? 12.92 * v : 1.055 * Math.pow(v, 1 / 2.4) - 0.055;
    return Math.round(Math.min(1, Math.max(0, s)) * 255)
      .toString(16)
      .padStart(2, "0");
  };
  return `#${c(f[0] ?? 1)}${c(f[1] ?? 1)}${c(f[2] ?? 1)}`;
}

export const IDENTITY: Mat4 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

function local(n: { matrix?: number[]; translation?: number[]; rotation?: number[]; scale?: number[] }): Mat4 {
  if (n.matrix?.length === 16) return n.matrix;
  return compose(n.translation ?? [0, 0, 0], n.rotation ?? [0, 0, 0, 1], n.scale ?? [1, 1, 1]);
}

/** T · R · S from a translation, a quaternion (x, y, z, w) and a scale. */
export function compose(t: number[], q: number[], s: number[]): Mat4 {
  const [x, y, z, w] = q;
  const [sx, sy, sz] = s;
  const xx = x * x, yy = y * y, zz = z * z, xy = x * y, xz = x * z, yz = y * z, wx = w * x, wy = w * y, wz = w * z;
  return [
    (1 - 2 * (yy + zz)) * sx, 2 * (xy + wz) * sx, 2 * (xz - wy) * sx, 0,
    2 * (xy - wz) * sy, (1 - 2 * (xx + zz)) * sy, 2 * (yz + wx) * sy, 0,
    2 * (xz + wy) * sz, 2 * (yz - wx) * sz, (1 - 2 * (xx + yy)) * sz, 0,
    t[0], t[1], t[2], 1,
  ];
}

/** A quaternion from Euler angles in degrees, applied X then Y then Z as three.js does ("XYZ"). */
export function eulerXYZ([ax, ay, az]: number[]): number[] {
  const [x, y, z] = [ax, ay, az].map((d) => (d * Math.PI) / 360);
  const [c1, c2, c3] = [Math.cos(x), Math.cos(y), Math.cos(z)];
  const [s1, s2, s3] = [Math.sin(x), Math.sin(y), Math.sin(z)];
  return [s1 * c2 * c3 + c1 * s2 * s3, c1 * s2 * c3 - s1 * c2 * s3, c1 * c2 * s3 + s1 * s2 * c3, c1 * c2 * c3 - s1 * s2 * s3];
}

export function multiply(a: Mat4, b: Mat4): Mat4 {
  const out = new Array(16).fill(0);
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) for (let k = 0; k < 4; k++) out[c * 4 + r] += a[k * 4 + r] * b[c * 4 + k];
  return out;
}

export function transformPoint(m: Mat4, p: number[]): [number, number, number] {
  return [0, 1, 2].map((r) => m[r] * p[0] + m[4 + r] * p[1] + m[8 + r] * p[2] + m[12 + r]) as [number, number, number];
}

function determinant3(m: Mat4): number {
  return m[0] * (m[5] * m[10] - m[9] * m[6]) - m[4] * (m[1] * m[10] - m[9] * m[2]) + m[8] * (m[1] * m[6] - m[5] * m[2]);
}

export interface Box {
  min: [number, number, number];
  max: [number, number, number];
}

export const emptyBox = (): Box => ({ min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] });

/** Grows `box` by the eight corners of [min, max] carried through `m`. */
export function expandByCorners(box: Box, min: number[], max: number[], m: Mat4) {
  for (let i = 0; i < 8; i++) {
    const p = transformPoint(m, [i & 1 ? max[0] : min[0], i & 2 ? max[1] : min[1], i & 4 ? max[2] : min[2]]);
    for (let k = 0; k < 3; k++) {
      box.min[k] = Math.min(box.min[k], p[k]);
      box.max[k] = Math.max(box.max[k], p[k]);
    }
  }
}

export function expandByBox(box: Box, other: Box) {
  if (!Number.isFinite(other.min[0])) return;
  for (let k = 0; k < 3; k++) {
    box.min[k] = Math.min(box.min[k], other.min[k]);
    box.max[k] = Math.max(box.max[k], other.max[k]);
  }
}

const fmt = (n: number) => Number(n.toPrecision(3)).toString();
