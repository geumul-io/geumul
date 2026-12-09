// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Julia Valenti

// `geumul render --annotate dims,names` (#215): explanations drawn onto the picture, and each
// one said in the render's result, where it is in the scene and where it landed in the picture,
// so an agent can point at it ("the tag at 233, 410") or crop to it.
//
// dims: measuring lines along a box's edges, for the things named (dims=table-1), else for the
//       whole scene. names: a tag on each visible thing; past NAMES_BEFORE_GROUPS of them,
//       a tag on each group instead.

import * as THREE from "three";
import type { Scene } from "@/scene/types.ts";
import { LENGTH_UNITS } from "@/scene/units.ts";
import type { SceneView } from "@/studio/scene-view";
import { worldPoints } from "@/studio/framing";

/** What `--annotate` asks for: dims of these things (none named: the whole scene), and names. */
export interface AnnotateJob {
  dims?: string[];
  names?: boolean;
}

type Vec3 = [number, number, number];
type Pixel = [number, number];

/** One measuring line. Points are in metres, world space, as a receipt's camera is. */
export interface DimsAnnotation {
  kind: "dims";
  /** The thing measured, or null for the whole scene. */
  of: string | null;
  axis: "width" | "height" | "depth";
  /** In the scene's units. */
  length: number;
  units: string;
  from: Vec3;
  to: Vec3;
  /** null for an end behind the camera. */
  pixels: [Pixel | null, Pixel | null];
  shown: boolean;
}

export interface NamesAnnotation {
  kind: "names";
  /** An object's id, or a group's name ("Seating / Left") when there were too many things to name each. */
  of: string;
  group?: true;
  /** Where its tag points: a point on its box (its middle when that's in view), metres, world space. */
  at: Vec3;
  /** null when it's behind the camera. */
  pixel: Pixel | null;
  shown: boolean;
  /** Why it isn't drawn: behind something, out of the picture, or no room beside the others' tags. */
  why?: "hidden" | "outside" | "crowded";
}

export type Annotation = DimsAnnotation | NamesAnnotation;

/** Past this many visible things, names go on their groups. */
export const NAMES_BEFORE_GROUPS = 20;

interface Thing {
  of: string;
  group?: true;
  /** The objects it is: one, or a group's members. */
  ids: string[];
  box: THREE.Box3;
}

interface Picture {
  camera: THREE.PerspectiveCamera;
  w: number;
  h: number;
}

/** A world point in the picture's pixels, top left first; null when it's behind the camera. */
function toPixel(p: THREE.Vector3, { camera, w, h }: Picture): { px: Pixel; inside: boolean } | null {
  const v = p.clone().project(camera);
  if (v.z > 1) return null;
  const px: Pixel = [Math.round(((v.x + 1) / 2) * w), Math.round(((1 - v.y) / 2) * h)];
  return { px, inside: Math.abs(v.x) <= 1 && Math.abs(v.y) <= 1 };
}

const round = (v: THREE.Vector3): Vec3 => v.toArray().map((n) => Math.round(n * 10000) / 10000) as Vec3;

/** The objects a name stands for: an object's id, or a group's name and every group under it. */
export function membersOf(data: Scene, name: string): string[] {
  if (Object.hasOwn(data.objects, name)) return [name];
  return Object.entries(data.objects)
    .filter(([, o]) => o.group === name || o.group?.startsWith(`${name} / `))
    .map(([id]) => id);
}

function boxOf(view: SceneView, ids: string[]): THREE.Box3 {
  const box = new THREE.Box3();
  for (const id of ids) {
    const o = view.objectFor(`objects.${id}`);
    if (o?.visible) for (const p of worldPoints(o)) box.expandByPoint(p);
  }
  return box;
}

/** What --annotate draws, worked out: each annotation, and how to draw the ones shown. */
export function annotate(ask: AnnotateJob, view: SceneView, data: Scene, pic: Picture, units: string, scale: number, measure: (text: string) => number) {
  const out: Annotation[] = [];
  const marks: ((ctx: CanvasRenderingContext2D, colors: { fg: string; bg: string }) => void)[] = [];
  const unit = LENGTH_UNITS[units as keyof typeof LENGTH_UNITS] ?? 1;

  if (ask.dims) {
    const named = ask.dims.length ? ask.dims : [null];
    for (const of of named) {
      const box = of === null ? view.bounds() : boxOf(view, membersOf(data, of));
      if (box.isEmpty()) continue;
      for (const line of dimLines(box, pic)) {
        const a = toPixel(line.from, pic);
        const b = toPixel(line.to, pic);
        const metres = line.from.distanceTo(line.to);
        const shown = !!a && !!b && (a.inside || b.inside);
        out.push({
          kind: "dims",
          of,
          axis: line.axis,
          length: Number((metres / unit).toPrecision(4)),
          units,
          from: round(line.from),
          to: round(line.to),
          pixels: [a?.px ?? null, b?.px ?? null],
          shown,
        });
        if (shown) marks.push((ctx, c) => drawDim(ctx, a!.px, b!.px, `${fmt(metres / unit)} ${units}`, scale, c, toPixel(box.getCenter(new THREE.Vector3()), pic)?.px));
      }
    }
  }

  if (ask.names) {
    const placed: { x: number; y: number; w: number; h: number }[] = [];
    const things = thingsToName(view, data);
    // the biggest in the picture first: they keep their tags when tags would crowd
    const sized = things
      .map((t) => {
        const size = t.box.getSize(new THREE.Vector3()).length();
        const centre = t.box.getCenter(new THREE.Vector3());
        return { t, centre, near: size / Math.max(1e-6, centre.distanceTo(pic.camera.position)) };
      })
      .sort((a, b) => b.near - a.near);
    for (const { t, centre } of sized) {
      // the first of a few points on it that's in the picture and that nothing stands in front of
      const inPicture = samples(t.box, centre)
        .map((at) => ({ at, p: toPixel(at, pic) }))
        .filter((x): x is { at: THREE.Vector3; p: { px: Pixel; inside: boolean } } => !!x.p && x.p.inside);
      const seen = inPicture.find((x) => !hidden(view, pic.camera, x.at, t.ids));
      const shownAt = seen ?? inPicture[0];
      const p = shownAt?.p ?? toPixel(centre, pic);
      const base: NamesAnnotation = { kind: "names", of: t.of, ...(t.group ? { group: true as const } : {}), at: round(shownAt?.at ?? centre), pixel: p?.px ?? null, shown: false };
      if (!inPicture.length) {
        out.push({ ...base, why: "outside" });
        continue;
      }
      if (!seen) {
        out.push({ ...base, why: "hidden" });
        continue;
      }
      const pad = 4 * scale;
      const tw = measure(t.of) + pad * 2;
      const th = 16 * scale;
      const rect = { x: p.px[0] - tw / 2, y: p.px[1] - 22 * scale - th, w: tw, h: th };
      const clash = rect.x < 0 || rect.y < 0 || rect.x + rect.w > pic.w || placed.some((r) => rect.x < r.x + r.w && r.x < rect.x + rect.w && rect.y < r.y + r.h && r.y < rect.y + rect.h);
      if (clash) {
        out.push({ ...base, why: "crowded" });
        continue;
      }
      placed.push(rect);
      out.push({ ...base, shown: true });
      marks.push((ctx, c) => drawTag(ctx, p.px, rect, t.of, scale, c));
    }
  }

  return { annotations: out, draw: (ctx: CanvasRenderingContext2D, colors: { fg: string; bg: string }) => marks.forEach((m) => m(ctx, colors)) };
}

/** Each visible thing, or past NAMES_BEFORE_GROUPS of them, each group (and what's in none). */
function thingsToName(view: SceneView, data: Scene): Thing[] {
  const ids = Object.keys(data.objects).filter((id) => view.objectFor(`objects.${id}`)?.visible);
  const one = (id: string): Thing => ({ of: id, ids: [id], box: boxOf(view, [id]) });
  if (ids.length <= NAMES_BEFORE_GROUPS) return ids.map(one).filter((t) => !t.box.isEmpty());
  const groups = new Map<string, string[]>();
  const loose: string[] = [];
  for (const id of ids) {
    const g = data.objects[id].group;
    if (g) groups.set(g, [...(groups.get(g) ?? []), id]);
    else loose.push(id);
  }
  return [...[...groups].map(([g, members]): Thing => ({ of: g, group: true, ids: members, box: boxOf(view, members) })), ...loose.map(one)].filter((t) => !t.box.isEmpty());
}

/** Where a name may point on a thing: its middle, the middle of its top, and its top edges' middles. */
function samples(box: THREE.Box3, centre: THREE.Vector3): THREE.Vector3[] {
  const { min, max } = box;
  const top = max.y;
  return [
    centre,
    new THREE.Vector3(centre.x, top, centre.z),
    new THREE.Vector3(min.x, top, centre.z),
    new THREE.Vector3(max.x, top, centre.z),
    new THREE.Vector3(centre.x, top, min.z),
    new THREE.Vector3(centre.x, top, max.z),
  ];
}

/** Whether something else stands between the camera and this point. */
function hidden(view: SceneView, camera: THREE.Camera, point: THREE.Vector3, ids: string[]): boolean {
  const dir = point.clone().sub(camera.position);
  const far = dir.length();
  const ray = new THREE.Raycaster(camera.position.clone(), dir.normalize(), 0, far);
  const key = view.pick(ray);
  return !!key && key.startsWith("objects.") && !ids.includes(key.slice("objects.".length));
}

/** A box's three measuring lines: for each axis, of its four edges that way, the one whose ends
 *  most in the picture, then the furthest out on the box's outline, then the nearest the camera. */
export function dimLines(box: THREE.Box3, pic: Picture): { axis: DimsAnnotation["axis"]; from: THREE.Vector3; to: THREE.Vector3 }[] {
  const { min, max } = box;
  const P = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
  type Edge = [THREE.Vector3, THREE.Vector3];
  const edges: Record<DimsAnnotation["axis"], Edge[]> = {
    width: [min.y, max.y].flatMap((y) => [min.z, max.z].map((z): Edge => [P(min.x, y, z), P(max.x, y, z)])),
    depth: [min.y, max.y].flatMap((y) => [min.x, max.x].map((x): Edge => [P(x, y, min.z), P(x, y, max.z)])),
    height: [min.x, max.x].flatMap((x) => [min.z, max.z].map((z): Edge => [P(x, min.y, z), P(x, max.y, z)])),
  };
  // how much of it is in the picture, in tenths: an edge half out of frame loses to one in it
  const inFrame = ([a, b]: Edge) => {
    let n = 0;
    for (let i = 0; i <= 10; i++) if (toPixel(a.clone().lerp(b, i / 10), pic)?.inside) n++;
    return n;
  };
  // how far out it is from the box's middle in the picture: the edges on the box's outline, not across it
  const middle = toPixel(box.getCenter(new THREE.Vector3()), pic)?.px;
  const outward = ([a, b]: Edge) => {
    const m = toPixel(a.clone().lerp(b, 0.5), pic)?.px;
    return m && middle ? Math.round(Math.hypot(m[0] - middle[0], m[1] - middle[1]) / 8) : 0;
  };
  const score = ([a, b]: Edge): number[] => [
    inFrame([a, b]),
    outward([a, b]),
    -a.clone().add(b).multiplyScalar(0.5).distanceTo(pic.camera.position),
  ];
  // the first place the scores differ decides
  const better = (x: number[], y: number[]) => {
    const i = x.findIndex((v, k) => v !== y[k]);
    return i >= 0 && x[i] > y[i];
  };
  return (Object.keys(edges) as DimsAnnotation["axis"][]).map((axis) => {
    let best = edges[axis][0];
    for (const e of edges[axis].slice(1)) if (better(score(e), score(best))) best = e;
    return { axis, from: best[0], to: best[1] };
  });
}

function fmt(v: number): string {
  return String(Number(v >= 100 ? v.toFixed(0) : v >= 10 ? v.toFixed(1) : v.toFixed(2)));
}

/** The strip's font (render/main.ts). */
const MONO = '"Geist Mono", monospace';

function pill(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, text: string, scale: number, c: { fg: string; bg: string }) {
  ctx.globalAlpha = 0.92;
  ctx.fillStyle = c.bg;
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, 3 * scale);
  ctx.fill();
  ctx.globalAlpha = 1;
  ctx.fillStyle = c.fg;
  ctx.font = `400 ${11 * scale}px ${MONO}`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(text, x + w / 2, y + h / 2);
}

/** Lines drawn over a dark edge, so they read on a light floor as on the dark background. */
function haloed(ctx: CanvasRenderingContext2D, scale: number, c: { fg: string; bg: string }, path: () => void) {
  ctx.globalAlpha = 0.7;
  ctx.strokeStyle = c.bg;
  ctx.lineWidth = 3 * Math.max(1, scale);
  ctx.beginPath();
  path();
  ctx.stroke();
  ctx.globalAlpha = 1;
  ctx.strokeStyle = c.fg;
  ctx.lineWidth = Math.max(1, scale);
  ctx.beginPath();
  path();
  ctx.stroke();
}

/** A measuring line set out from the box, away from its middle, with end ticks and its length. */
function drawDim(ctx: CanvasRenderingContext2D, a: Pixel, b: Pixel, text: string, scale: number, c: { fg: string; bg: string }, middle?: Pixel) {
  const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
  const len = Math.hypot(dx, dy) || 1;
  let [nx, ny] = [-dy / len, dx / len];
  const mid: Pixel = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  if (middle && (mid[0] - middle[0]) * nx + (mid[1] - middle[1]) * ny < 0) [nx, ny] = [-nx, -ny];
  const off = 14 * scale;
  const A: Pixel = [a[0] + nx * off, a[1] + ny * off];
  const B: Pixel = [b[0] + nx * off, b[1] + ny * off];
  haloed(ctx, scale, c, () => {
    ctx.moveTo(...A);
    ctx.lineTo(...B);
    for (const [p, q] of [
      [a, A],
      [b, B],
    ] as const) {
      ctx.moveTo(p[0] + nx * 4 * scale, p[1] + ny * 4 * scale);
      ctx.lineTo(q[0] + nx * 4 * scale, q[1] + ny * 4 * scale);
    }
  });
  ctx.font = `400 ${11 * scale}px ${MONO}`;
  const tw = ctx.measureText(text).width + 8 * scale;
  const th = 16 * scale;
  pill(ctx, (A[0] + B[0]) / 2 - tw / 2, (A[1] + B[1]) / 2 - th / 2, tw, th, text, scale, c);
}

/** A name's tag above its thing, with a line down to a dot at its middle. */
function drawTag(ctx: CanvasRenderingContext2D, at: Pixel, rect: { x: number; y: number; w: number; h: number }, text: string, scale: number, c: { fg: string; bg: string }) {
  haloed(ctx, scale, c, () => {
    ctx.moveTo(at[0], at[1]);
    ctx.lineTo(at[0], rect.y + rect.h);
  });
  ctx.fillStyle = c.fg;
  ctx.beginPath();
  ctx.arc(at[0], at[1], 2.5 * scale, 0, Math.PI * 2);
  ctx.fill();
  pill(ctx, rect.x, rect.y, rect.w, rect.h, text, scale, c);
}
