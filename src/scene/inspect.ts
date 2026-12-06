// `geumul inspect`: a model or a scene as text, for an agent that can't look
// at a GLB. Warnings first, then the tree, sizes in real units, triangles,
// materials, lights and camera. Short on purpose: it is read before every
// change.

import path from "node:path";
import { eulerXYZ, compose, emptyBox, expandByBox, expandByCorners, readGltf, type Box, type GltfInfo, type GltfMesh } from "./gltf.ts";
import { loadScene, problemLine, type SceneRef } from "./files.ts";
import { groupPath, type Primitive, type Scene } from "./types.ts";
import { LENGTH_UNITS, isLengthUnit } from "./units.ts";

export interface InspectReport {
  /** The text `inspect` prints. */
  text: string;
  /** The same, as data, for --json. */
  data: Record<string, unknown>;
  /** Whether the scene has errors (then the report says why, and inspect exits 2). */
  errors: string[];
}

const num = (n: number) => n.toLocaleString("en");

/** A length in `unit`, with as many digits as it needs and no more. */
function len(metres: number, unit: string): string {
  const v = metres / (isLengthUnit(unit) ? LENGTH_UNITS[unit] : 1);
  if (Math.abs(v) < 1e-9) return "0";
  return Number(v.toPrecision(Math.abs(v) >= 100 ? 4 : 3)).toString();
}

const sizeOf = (b: Box): [number, number, number] =>
  Number.isFinite(b.min[0]) ? ([0, 1, 2].map((k) => b.max[k] - b.min[k]) as [number, number, number]) : [0, 0, 0];

function dims(b: Box, unit: string): string {
  return `${sizeOf(b).map((m) => len(m, unit)).join(" × ")} ${unit}`;
}

function point(p: number[], unit: string): string {
  return `(${p.map((m) => len(m, unit)).join(", ")})`;
}

/** Where the origin sits: "floor, centred", or what's off about it. */
function origin(b: Box, unit: string): string {
  const size = sizeOf(b);
  const tol = Math.max(...size) * 0.02;
  const y = Math.abs(b.min[1]) <= tol ? "floor" : b.min[1] > 0 ? "below the model" : Math.abs((b.min[1] + b.max[1]) / 2) <= tol ? "middle" : "inside";
  const cx = (b.min[0] + b.max[0]) / 2;
  const cz = (b.min[2] + b.max[2]) / 2;
  const centred = Math.abs(cx) <= tol && Math.abs(cz) <= tol;
  return `${y}, ${centred ? "centred" : `off centre by ${len(cx, unit)}, ${len(cz, unit)} ${unit} (x, z)`}`;
}

interface GroupNode {
  name: string;
  /** In file order: an object's row, or a group under this one. */
  items: ({ row: number } | { group: GroupNode })[];
  groups: Map<string, GroupNode>;
  objects: number;
  tris: number;
}

/**
 * The objects' rows as a tree of their groups ("Floor 2/Kitchen"): a group's row says how many objects it holds
 * and their triangles (the visible ones'), and what's in it is indented under it, in file order.
 */
function groupRows(rows: string[][], counted: { group?: string; tris: number; visible: boolean }[]): string[][] {
  const root: GroupNode = { name: "", items: [], groups: new Map(), objects: 0, tris: 0 };
  counted.forEach((c, row) => {
    let node = root;
    for (const part of groupPath(c.group)) {
      let next = node.groups.get(part);
      if (!next) {
        next = { name: part, items: [], groups: new Map(), objects: 0, tris: 0 };
        node.groups.set(part, next);
        node.items.push({ group: next });
      }
      next.objects++;
      if (c.visible) next.tris += c.tris;
      node = next;
    }
    node.items.push({ row });
  });
  const out: string[][] = [];
  const walk = (node: GroupNode, depth: number) => {
    const pad = "  ".repeat(depth);
    for (const item of node.items) {
      if ("row" in item) {
        const r = rows[item.row];
        out.push([pad + r[0], ...r.slice(1)]);
      } else {
        const g = item.group;
        out.push([`${pad}${g.name}/`, `${num(g.objects)} ${g.objects === 1 ? "object" : "objects"}`, `${num(g.tris)} tris`, "", "", "", ""]);
        walk(g, depth + 1);
      }
    }
  };
  walk(root, 0);
  return out;
}

/** Lines in aligned columns. */
function table(rows: string[][], indent = "  "): string[] {
  const widths: number[] = [];
  for (const r of rows) r.forEach((c, i) => (widths[i] = Math.max(widths[i] ?? 0, [...c].length)));
  return rows.map((r) => (indent + r.map((c, i) => (i === r.length - 1 ? c : c.padEnd(widths[i]))).join("   ")).trimEnd());
}

export function inspectModel(file: string, cwd: string): InspectReport {
  const g = readGltf(file);
  const box = { min: g.min, max: g.max };
  // glTF is in metres; sizes read best in the unit that fits the model.
  const biggest = Math.max(...sizeOf(box));
  const unit = biggest >= 1 ? "m" : biggest >= 0.01 ? "cm" : "mm";
  const lines = [
    `${path.relative(cwd, file) || path.basename(file)}  · glTF ${g.version} · ${bytes(g.bytes)} · y-up · metres`,
    `size       ${dims(box, unit)}  (w × h × d)   origin: ${origin(box, unit)}`,
    `triangles  ${num(g.triangles)}   vertices ${num(g.vertices)}   objects ${g.nodes.filter((n) => n.triangles !== null).length}   materials ${g.materials.length}   textures ${g.textures.length}${texSizes(g)}`,
  ];
  if (g.clips.length) lines.push(`animation  ${g.clips.map((c) => `${c.name} ${c.duration.toFixed(2)} s (${c.channels} channel${c.channels === 1 ? "" : "s"})`).join(" · ")}`);
  if (g.warnings.length) lines.push("", ...g.warnings.map((w) => `warn  ${w}`));
  lines.push("", "objects", ...modelTree(g, unit));
  if (g.materials.length) lines.push("materials", ...materialRows(g));
  if (g.extensionsUsed.length) lines.push(`extensions  ${g.extensionsUsed.join(", ")}`);
  return { text: lines.join("\n"), data: { kind: "model", ...g, size: sizeOf(box) }, errors: [] };
}

function texSizes(g: GltfInfo): string {
  const sized = g.textures.filter((t) => t.width);
  if (!sized.length) return "";
  const sizes = [...new Set(sized.map((t) => (t.width === t.height ? `${t.width}²` : `${t.width}×${t.height}`)))];
  return ` (${sizes.join(", ")})`;
}

function bytes(n: number): string {
  return n >= 1e6 ? `${(n / 1e6).toFixed(1)} MB` : n >= 1e3 ? `${Math.round(n / 1e3)} KB` : `${n} B`;
}

/**
 * The node tree, one row per node, except that a run of siblings named alike
 * but for a number (knot00 … knot15) is one row: the tree stays short enough
 * to read.
 */
function modelTree(g: GltfInfo, unit: string, indent = "  "): string[] {
  const stem = (name: string) => name.replace(/\d+$/, "#");
  const groups: GltfMesh[][] = [];
  for (const n of g.nodes) {
    const prev = groups[groups.length - 1];
    const head = prev?.[0];
    if (head && head.depth === n.depth && /\d$/.test(n.name) && stem(head.name) === stem(n.name) && (head.triangles === null) === (n.triangles === null)) prev.push(n);
    else groups.push([n]);
  }
  const rows = groups.map((group) => {
    const n = group[0];
    const last = group[group.length - 1];
    const prefix = n.depth === 0 ? "" : "│  ".repeat(n.depth - 1) + (last.last ? "└─ " : "├─ ");
    if (group.length === 1) {
      return [
        prefix + n.name,
        n.triangles === null ? "group" : `mesh  ${num(n.triangles)} tris`,
        Number.isFinite(n.min[0]) ? dims(n, unit) : "",
        `at ${point(n.at, unit)}`,
        n.materials.length ? `mat: ${n.materials.join(", ")}` : "",
      ];
    }
    const box = emptyBox();
    for (const m of group) expandByBox(box, m);
    const tris = group.reduce((t, m) => t + (m.triangles ?? 0), 0);
    const each = new Set(group.map((m) => m.triangles)).size === 1 ? `, ${num(n.triangles ?? 0)} each` : "";
    const mats = [...new Set(group.flatMap((m) => m.materials))];
    return [
      `${prefix}${n.name} … ${last.name.slice(stem(n.name).length - 1)}`,
      `${group.length} ${n.triangles === null ? "groups" : `meshes  ${num(tris)} tris${each}`}`,
      Number.isFinite(box.min[0]) ? `${dims(box, unit)} together` : "",
      "",
      mats.length ? `mat: ${mats.join(", ")}` : "",
    ];
  });
  return table(rows, indent);
}

function materialRows(g: GltfInfo, indent = "  "): string[] {
  return table(
    g.materials.map((m) => [
      m.name,
      `baseColor ${m.baseColor}${m.alpha < 1 ? ` alpha ${round(m.alpha)}` : ""}`,
      `roughness ${round(m.roughness)}`,
      `metallic ${round(m.metallic)}`,
      m.texture ? `texture ${m.texture}` : "",
    ]),
    indent,
  );
}

const round = (n: number) => Number(n.toFixed(3)).toString();

/** The box of a primitive, centred on its origin, metres. */
function primitiveBox(p: Primitive): Box {
  const half: [number, number, number] =
    p.primitive === "box"
      ? [p.size[0] / 2, p.size[1] / 2, p.size[2] / 2]
      : p.primitive === "sphere"
        ? [p.radius, p.radius, p.radius]
        : p.primitive === "cylinder" || p.primitive === "cone"
          ? [p.radius, p.height / 2, p.radius]
          : p.primitive === "torus"
            ? [p.radius + p.tube, p.radius + p.tube, p.tube]
            : [p.size[0] / 2, 0, p.size[1] / 2];
  return { min: [-half[0], -half[1], -half[2]], max: half };
}

/** Triangles in the studio's mesh for a primitive (the segment counts in scene-view.ts). */
export function primitiveTriangles(p: Primitive): number {
  switch (p.primitive) {
    case "box":
      return 12;
    case "sphere":
      return 2 * 48 * 24 - 2 * 48;
    case "cylinder":
      return 2 * 48 + 2 * 48;
    case "cone":
      return 2 * 48 + 48;
    case "torus":
      return 2 * 24 * 64;
    case "plane":
      return 2;
  }
}

export function inspectScene(root: string, ref: SceneRef): InspectReport {
  const loaded = loadScene(root, ref);
  const errors = loaded.problems.filter((p) => p.level === "error").map((p) => problemLine(ref, p));
  const warns = loaded.problems.filter((p) => p.level === "warn").map((p) => `${p.path ? `${p.path}: ` : ""}${p.message}`);
  if (!loaded.scene) {
    return { text: [`${ref.rel}  · geumul scene · doesn't read`, "", ...errors.map((e) => `error ${e}`)].join("\n"), data: { kind: "scene", file: ref.rel, errors }, errors };
  }
  const s: Scene = loaded.scene;
  const unit = s.units;
  const total = emptyBox();
  let triangles = 0;
  const rows: string[][] = [];
  const counted: { group?: string; tris: number; visible: boolean }[] = [];
  const models: { name: string; info: GltfInfo }[] = [];
  const objectData: Record<string, unknown>[] = [];

  for (const [name, o] of Object.entries(s.objects)) {
    const m = compose(o.at, eulerXYZ(o.rotate), o.scale);
    const box = emptyBox();
    let tris = 0;
    let what: string;
    let mat = o.material ?? "";
    if (o.build) {
      const b = primitiveBox(o.build);
      expandByCorners(box, b.min, b.max, m);
      tris = primitiveTriangles(o.build);
      what = o.build.primitive;
      mat ||= "default clay";
    } else if (!o.source) {
      // A build made by a script, which v0 leaves out (the check warned).
      what = "script, left out";
    } else {
      what = o.source!;
      const file = loaded.files.find((f) => f.ref === o.source)?.file;
      try {
        const info = readGltf(file!);
        models.push({ name, info });
        expandByCorners(box, info.min, info.max, m);
        tris = info.triangles;
        mat ||= info.materials.length ? `${info.materials.length} in the GLB` : "";
        for (const w of info.warnings) warns.push(`objects.${name} (${o.source}): ${w}`);
      } catch (e) {
        warns.push(`objects.${name}: couldn't read ${o.source}: ${(e as Error).message}`);
      }
    }
    if (o.visible) {
      expandByBox(total, box);
      triangles += tris;
    }
    rows.push([name, what, `${num(tris)} tris`, Number.isFinite(box.min[0]) ? dims(box, unit) : "", `at ${point(o.at, unit)}`, mat ? `mat: ${mat}` : "", o.visible ? "" : "hidden"]);
    counted.push({ group: o.group, tris, visible: o.visible });
    objectData.push({ name, source: o.source, build: o.build, triangles: tris, size: sizeOf(box), at: o.at, rotate: o.rotate, scale: o.scale, material: o.material, visible: o.visible, group: o.group });
  }

  // Scene materials that replace a GLB's by name.
  const glbNames = new Set(models.flatMap((m) => m.info.materials.map((x) => x.name)));
  const materials = Object.entries(s.materials).map(([name, m]) => [
    name,
    `baseColor ${m.baseColor}${m.opacity < 1 ? ` opacity ${m.opacity}` : ""}`,
    `roughness ${m.roughness}`,
    `metallic ${m.metallic}`,
    m.emissiveStrength && m.emissive !== "#000000" ? `emissive ${m.emissive} × ${m.emissiveStrength}` : "",
    m.baseColorTexture ? `texture ${m.baseColorTexture}` : "",
    glbNames.has(name) ? "replaces the GLB's" : "",
  ]);
  const lights = Object.entries(s.lights).map(([name, l]) => [
    name,
    l.type,
    `${l.intensity} ${l.type === "directional" ? "lx" : "cd"}`,
    l.type === "directional" ? `direction (${l.direction.map(round).join(", ")})` : `at ${point(l.at, unit)}`,
    l.color.toLowerCase() === "#ffffff" ? "" : l.color,
    l.type === "spot" ? `cone ${l.angle}°` : "",
    l.shadow ? "shadow" : "",
  ]);
  const view = typeof s.camera.view === "string" ? s.camera.view : `${s.camera.view[0]},${s.camera.view[1]}`;
  const env = s.environment.hdri === "none" ? "none" : `${s.environment.hdri} × ${s.environment.intensity}${s.environment.rotate ? `, turned ${s.environment.rotate}°` : ""}`;
  const lines = [
    `${ref.rel}  · geumul scene · ${unit} · ${Object.keys(s.objects).length} objects · ${Object.keys(s.lights).length} lights${Object.keys(s.variants).length ? ` · variants ${Object.keys(s.variants).join(", ")}` : ""}`,
    `size       ${dims(total, unit)}  (w × h × d)`,
    `triangles  ${num(triangles)}`,
  ];
  if (warns.length) lines.push("", ...warns.map((w) => `warn  ${w}`));
  lines.push("", "objects", ...table(counted.some((c) => c.group) ? groupRows(rows, counted) : rows));
  for (const m of models) {
    if (m.info.nodes.length > 1) lines.push(`  ${m.name} holds`, ...modelTree(m.info, unit, "    "));
  }
  if (materials.length) lines.push("materials", ...table(materials));
  for (const m of models) if (m.info.materials.length) lines.push(`materials in ${path.basename(m.info.file)}`, ...materialRows(m.info));
  lines.push("lights", ...(lights.length ? table(lights) : ["  none"]));
  lines.push(`camera     ${view} · fov ${s.camera.fov}° · fit ${s.camera.fit} · ${s.camera.size[0]}×${s.camera.size[1]} · background ${s.camera.background}`);
  lines.push(`look       ${s.look.toneMapping === "pbr-neutral" ? "PBR Neutral" : "no tone mapping"} · exposure ${s.look.exposure} EV · environment ${env}`);
  return {
    text: lines.join("\n"),
    data: {
      kind: "scene",
      file: ref.rel,
      units: unit,
      size: sizeOf(total),
      triangles,
      warnings: warns,
      objects: objectData,
      materials: s.materials,
      lights: s.lights,
      camera: s.camera,
      look: s.look,
      environment: s.environment,
      variants: Object.keys(s.variants),
    },
    errors: [],
  };
}
