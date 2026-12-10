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
  /** `geumul test`'s failures, one per thing found (render/jobs.py's checks_found); `at` in the scene's units. */
  checks?: CheckFound[];
  /** A message's pins, in order (① first): `point` in metres, world space, as the line's view; null where it didn't say. */
  pins?: { label: string; point: Vec3 | null }[];
}

export interface CheckFound {
  check: string;
  says: string;
  of: string[];
  at: Vec3 | null;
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

/** A failing check, drawn where it happens: an outline around the things it's about, a ring at its spot, its sentence. */
export interface ChecksAnnotation {
  kind: "checks";
  check: string;
  says: string;
  of: string[];
  /** Its spot, metres, world space; null for a check with none (it's listed in the top corner). */
  at: Vec3 | null;
  /** Where its sentence points: its spot, else the middle of its outline, else its place in the list. */
  pixel: Pixel | null;
  /** Each of its things' outline in the picture, [left, top, right, bottom], for those in it. */
  boxes: Record<string, [number, number, number, number]>;
  shown: boolean;
  why?: "outside";
}

/** A message's pin, where it was put. */
export interface PinsAnnotation {
  kind: "pins";
  /** ①, ②… as the message's line writes it. */
  mark: string;
  label: string;
  /** Metres, world space; null when the message didn't say where. */
  at: Vec3 | null;
  pixel: Pixel | null;
  shown: boolean;
  why?: "outside" | "nowhere";
}

export type Annotation = DimsAnnotation | NamesAnnotation | ChecksAnnotation | PinsAnnotation;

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
  const marks: Mark[] = [];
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

  // failures first, so the name tags make room for them; drawn last, over the rest
  const placed: Rect[] = [];
  const failed: Annotation[] = [];
  const under: Mark[] = [];
  const onTop: Mark[] = [];
  if (ask.checks?.length) checks(ask.checks, view, data, pic, unit, scale, measure, placed, failed, under, onTop);
  if (ask.pins?.length) pins(ask.pins, pic, scale, measure, placed, failed, onTop);
  if (ask.names) {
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
      const clash = rect.x < 0 || rect.y < 0 || rect.x + rect.w > pic.w || placed.some((r) => overlaps(rect, r));
      if (clash) {
        out.push({ ...base, why: "crowded" });
        continue;
      }
      placed.push(rect);
      out.push({ ...base, shown: true });
      marks.push((ctx, c) => drawTag(ctx, p.px, rect, t.of, scale, c));
    }
  }

  return { annotations: [...out, ...failed], draw: (ctx: CanvasRenderingContext2D, colors: Colors) => [...under, ...marks, ...onTop].forEach((m) => m(ctx, colors)) };
}

type Rect = { x: number; y: number; w: number; h: number };
type Mark = (ctx: CanvasRenderingContext2D, colors: Colors) => void;
type Colors = { fg: string; bg: string; bad: string };

const overlaps = (a: Rect, b: Rect) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

/** The picture rectangle an object's own points cover, clipped to the picture; null when none of it is in it. */
function screenBox(view: SceneView, id: string, pic: Picture): [number, number, number, number] | null {
  const o = view.objectFor(`objects.${id}`);
  if (!o?.visible) return null;
  let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const point of worldPoints(o)) {
    const p = toPixel(point, pic);
    if (!p) continue;
    [x0, y0, x1, y1] = [Math.min(x0, p.px[0]), Math.min(y0, p.px[1]), Math.max(x1, p.px[0]), Math.max(y1, p.px[1])];
  }
  [x0, y0, x1, y1] = [Math.max(0, x0), Math.max(0, y0), Math.min(pic.w, x1), Math.min(pic.h, y1)];
  return x0 < x1 && y0 < y1 ? ([x0, y0, x1, y1].map(Math.round) as [number, number, number, number]) : null;
}

/** --annotate checks: each failure's outline, ring and sentence; those with no place, listed in the top left. */
function checks(found: CheckFound[], view: SceneView, data: Scene, pic: Picture, unit: number, scale: number, measure: (text: string) => number, placed: Rect[], out: Annotation[], under: Mark[], over: Mark[]) {
  const pad = 4 * scale;
  const th = 16 * scale;
  const most = pic.w * 0.6;
  let listY = 12 * scale;
  for (const f of found) {
    const ids = f.of.filter((id) => Object.hasOwn(data.objects, id));
    const at = f.at ? new THREE.Vector3(...f.at).multiplyScalar(unit) : null;
    const spot = at ? toPixel(at, pic) : null;
    const boxes = Object.fromEntries(ids.map((id) => [id, screenBox(view, id, pic)] as const).filter((e): e is [string, [number, number, number, number]] => !!e[1]));
    const all = Object.values(boxes);
    const box = all.length ? ([Math.min(...all.map((b) => b[0])), Math.min(...all.map((b) => b[1])), Math.max(...all.map((b) => b[2])), Math.max(...all.map((b) => b[3]))] as const) : null;
    const text = `✗ ${f.says}`;
    const label = fit(text, most - pad * 2, measure);
    const tw = Math.min(most, measure(label) + pad * 2);
    const base = { kind: "checks" as const, check: f.check, says: f.says, of: f.of, at: at ? round(at) : null, boxes };
    let pixel: Pixel | null = spot?.inside ? spot.px : box ? [(box[0] + box[2]) / 2, (box[1] + box[3]) / 2] : null;
    if (!pixel && (at || ids.length)) {
      // it has a place, but not in this picture
      out.push({ ...base, pixel: spot?.px ?? null, shown: false, why: "outside" });
      continue;
    }
    let rect: Rect;
    if (pixel) {
      // the sentence below its spot, else above, kept in the picture and clear of the tags
      const x = Math.min(Math.max(0, pixel[0] - tw / 2), pic.w - tw);
      const tries = [pixel[1] + 14 * scale, pixel[1] - 14 * scale - th, pixel[1] + 14 * scale + th + 4 * scale, pixel[1] - 18 * scale - th * 2];
      const fits = tries.map((y) => ({ x, y: Math.min(Math.max(0, y), pic.h - th), w: tw, h: th }));
      rect = fits.find((r) => !placed.some((p) => overlaps(r, p))) ?? fits[0];
    } else {
      rect = { x: 12 * scale, y: listY, w: tw, h: th };
      listY += th + 4 * scale;
      pixel = [Math.round(rect.x), Math.round(rect.y)];
    }
    placed.push(rect);
    pixel = [Math.round(pixel[0]), Math.round(pixel[1])];
    out.push({ ...base, pixel, shown: true });
    const ring = spot?.inside ? spot.px : null;
    under.push((ctx, c) => drawCheckPlace(ctx, all, ring, scale, c));
    over.push((ctx, c) => drawCheckSays(ctx, rect, label, scale, c));
  }
}

/** ①…⑳, then (21) and on: context_line.py's pin_mark. */
export function pinMark(i: number): string {
  return i < 20 ? String.fromCodePoint(0x2460 + i) : `(${i + 1})`;
}

/** --annotate pins: each pin's number in a ring at its spot, its label beside it. */
function pins(asked: NonNullable<AnnotateJob["pins"]>, pic: Picture, scale: number, measure: (text: string) => number, placed: Rect[], out: Annotation[], marks: Mark[]) {
  const r = 9 * scale;
  const pad = 4 * scale;
  const th = 16 * scale;
  asked.forEach((pin, i) => {
    const mark = pinMark(i);
    const at = pin.point ? new THREE.Vector3(...pin.point) : null;
    const p = at ? toPixel(at, pic) : null;
    const base = { kind: "pins" as const, mark, label: pin.label, at: at ? round(at) : null, pixel: p?.px ?? null };
    if (!at) return out.push({ ...base, shown: false, why: "nowhere" });
    if (!p?.inside) return out.push({ ...base, shown: false, why: "outside" });
    const label = pin.label ? fit(pin.label, pic.w * 0.4, measure) : "";
    const tw = label ? measure(label) + pad * 2 : 0;
    // its label to the right of its ring, else to the left, kept in the picture
    const right = { x: p.px[0] + r + 4 * scale, y: p.px[1] - th / 2, w: tw, h: th };
    const left = { ...right, x: p.px[0] - r - 4 * scale - tw };
    const rect = label ? ([right, left].find((x) => x.x >= 0 && x.x + x.w <= pic.w && !placed.some((q) => overlaps(x, q))) ?? (right.x + right.w <= pic.w ? right : left)) : null;
    placed.push({ x: p.px[0] - r, y: p.px[1] - r, w: r * 2, h: r * 2 });
    if (rect) placed.push(rect);
    out.push({ ...base, shown: true });
    marks.push((ctx, c) => drawPin(ctx, p.px, mark, rect, label, scale, c));
  });
}

function drawPin(ctx: CanvasRenderingContext2D, at: Pixel, mark: string, rect: Rect | null, label: string, scale: number, c: Colors) {
  const r = 9 * scale;
  ctx.fillStyle = c.fg;
  ctx.strokeStyle = c.bg;
  ctx.lineWidth = 2 * scale;
  ctx.beginPath();
  ctx.arc(at[0], at[1], r, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = c.bg;
  ctx.font = `600 ${11 * scale}px ${MONO}`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  // the number alone: a circled ① drawn inside a ring is a ring in a ring
  ctx.fillText(mark.length === 1 ? String(mark.codePointAt(0)! - 0x2460 + 1) : mark.slice(1, -1), at[0], at[1] + 0.5 * scale);
  if (rect) pill(ctx, rect.x, rect.y, rect.w, rect.h, label, scale, c);
}

/** The text cut to a width, with … at the end. */
function fit(text: string, width: number, measure: (text: string) => number): string {
  if (measure(text) <= width) return text;
  let n = text.length;
  while (n > 1 && measure(text.slice(0, n) + "…") > width) n--;
  return text.slice(0, n).trimEnd() + "…";
}

/** A failure's outlines around its things and ring at its spot: under the other annotations. */
function drawCheckPlace(ctx: CanvasRenderingContext2D, boxes: [number, number, number, number][], ring: Pixel | null, scale: number, c: Colors) {
  const red = { fg: c.bad, bg: c.bg };
  const g = 4 * scale;
  ctx.setLineDash([5 * scale, 4 * scale]);
  for (const b of boxes) haloed(ctx, scale, red, () => ctx.rect(b[0] - g, b[1] - g, b[2] - b[0] + g * 2, b[3] - b[1] + g * 2));
  ctx.setLineDash([]);
  if (ring) {
    haloed(ctx, scale, red, () => {
      ctx.moveTo(ring[0] + 7 * scale, ring[1]);
      ctx.arc(ring[0], ring[1], 7 * scale, 0, Math.PI * 2);
    });
  }
}

/** A failure's sentence, edged in red: over everything. */
function drawCheckSays(ctx: CanvasRenderingContext2D, rect: Rect, text: string, scale: number, c: Colors) {
  ctx.globalAlpha = 0.92;
  ctx.fillStyle = c.bg;
  ctx.beginPath();
  ctx.roundRect(rect.x, rect.y, rect.w, rect.h, 3 * scale);
  ctx.fill();
  ctx.globalAlpha = 1;
  ctx.strokeStyle = c.bad;
  ctx.lineWidth = Math.max(1, scale);
  ctx.stroke();
  ctx.fillStyle = c.fg;
  ctx.font = `400 ${11 * scale}px ${MONO}`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(text, rect.x + rect.w / 2, rect.y + rect.h / 2);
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
  // a 1px line on a whole pixel smears over two: half a pixel over lands it on one
  ctx.save();
  if (Math.max(1, scale) % 2 === 1) ctx.translate(0.5, 0.5);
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
  ctx.restore();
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
