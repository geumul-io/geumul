// The render page (web/render.html): what `geumul render` drives in a headless
// browser. It builds the scene with the studio's own SceneView, frames it with
// the studio's framing, draws the same floor grid, and adds what an agent
// needs to judge a picture: an axis triad, a scale bar and a caption.
//
// The scene is drawn on a transparent canvas, so tone mapping touches only the
// scene, and then laid on its background in 2D: a background colour comes out
// exactly as asked for.

import "@fontsource-variable/ibm-plex-sans";
import "@fontsource/geist-mono/400.css";
import "@/styles/globals.css";
import "@/styles/geumul.css";
import { GIFEncoder, applyPalette, quantize } from "gifenc";
import { BufferTarget, canEncodeVideo, Mp4OutputFormat, Output, QUALITY_HIGH, VideoSample, VideoSampleSource } from "mediabunny";
import * as THREE from "three";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import type { ChecksJob, ComposeJob, LayoutJob, MeasureJob, Framed, GifJob, RenderPage, StripJob, StripResult, StudioCamera, VideoJob, VideoResult, ViewJob, ViewResult } from "@/scene/render-types.ts";

import { changeSince, sinceText } from "./since.ts";
import { annotate, type Annotation } from "./annotate.ts";
import { fitPoints, placeCamera, viewDirection, worldPoints } from "@/studio/framing";
import { FloorGrid } from "@/studio/grid";
import { SceneView } from "@/studio/scene-view";
import { poseAt, tracks } from "@/scene/feed.ts";
import { readViewportColors, type Rgba } from "@/studio/viewport-colors";
import { exportScene, type ExportResult } from "./export-glb.ts";
import markOnDark from "@/assets/brand/geumul-mark-small-dark.svg";
import markOnLight from "@/assets/brand/geumul-mark-small-light.svg";
import { fitLayout as fitCopies, type LayoutFit } from "@/checks/layout.ts";
import { runChecks as checkScene, measure as measureScene, type ChecksFound, type MeasureFound } from "@/checks/run.ts";

const SANS = '"IBM Plex Sans Variable", sans-serif';
const MONO = '"Geist Mono", monospace';
/** How long a GLB, texture or HDRI may take to arrive. */
const LOAD_TIMEOUT_MS = 20_000;

const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
renderer.setPixelRatio(1);
renderer.outputColorSpace = THREE.SRGBColorSpace;
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(30, 1, 0.01, 1000);
const grid = new FloorGrid();
grid.addTo(scene);
let view: SceneView | null = null;
let viewKey = "";

/** Builds (or updates) the scene for a job, and waits for its files. */
async function load(job: ViewJob): Promise<SceneView> {
  if (!view || viewKey !== job.key) {
    view?.dispose();
    view = new SceneView(scene, renderer, () => {});
    viewKey = job.key;
  }
  view.apply(job.data, job.files);
  view.setPose(job.pose ? poseAt(tracks(job.pose.frames, job.units), job.pose.t) : null);
  const until = performance.now() + LOAD_TIMEOUT_MS;
  while (view.pending > 0 && performance.now() < until) await new Promise((r) => setTimeout(r, 10));
  if (view.pending > 0) view.notes.push(`still loading after ${LOAD_TIMEOUT_MS / 1000}s`);
  return view;
}

function isStudio(v: ViewJob["view"]): v is StudioCamera {
  return !Array.isArray(v);
}

function frameFor(job: ViewJob, v: SceneView): Framed | null {
  if (isStudio(job.view)) {
    const at = job.view.target ?? (new THREE.Box3().setFromPoints(worldPoints(v.root)).getCenter(new THREE.Vector3()).toArray() as [number, number, number]);
    return { target: at, distance: new THREE.Vector3(...job.view.position).distanceTo(new THREE.Vector3(...at)) };
  }
  const f = fitPoints(worldPoints(v.root), viewDirection(job.view), job.fov, job.size[0] / job.size[1], job.fit);
  return f && { target: f.target.toArray() as [number, number, number], distance: f.distance };
}

function applyTheme(theme: ViewJob["theme"]) {
  document.documentElement.className = theme;
}

function cssVar(name: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || "#888";
}

const css = (c: Rgba) => `rgba(${c.r}, ${c.g}, ${c.b}, ${c.a})`;

/** The faces the page draws with: the triad's and the caption's (SANS), the strip's and the scale bar's (MONO). */
const FACES = [`500 11px ${SANS}`, `600 11px ${SANS}`, `400 11px ${MONO}`, `500 11px ${MONO}`];
/** Characters the strip uses beyond plain letters, so each face's files for them load too. */
const SAMPLE = "Aa0 ×·…✓✗°";
let fonts: Promise<unknown> | null = null;

/**
 * Loads the fonts before the first picture. A browser loads a font when the page first uses it, and drawing on a
 * canvas doesn't count, so `document.fonts.ready` resolved with nothing loaded and a fresh page's first picture
 * was drawn in a stand-in font: its strip differed from every later one's.
 */
async function fontsLoaded(): Promise<void> {
  fonts ??= Promise.all(FACES.map((f) => document.fonts.load(f, SAMPLE)));
  await fonts;
  await document.fonts.ready;
}

/** `pose` runs after the scene is loaded and before it's framed and drawn (a strip's clip time). */
async function renderView(job: ViewJob, pose?: (v: SceneView) => void): Promise<ViewResult> {
  const t0 = performance.now();
  applyTheme(job.theme);
  await fontsLoaded();
  const marks = job.mark ? await marksLoaded() : null;
  const v = await load(job);
  pose?.(v);
  const colors = readViewportColors(document.documentElement);
  const [w, h] = job.size;
  renderer.setSize(w, h, false);

  // Camera.
  let framed = frameFor(job, v) ?? { target: [0, 0, 0] as [number, number, number], distance: 1 };
  if (job.target) framed = { ...framed, target: job.target };
  if (job.distance) framed = { ...framed, distance: job.distance };
  camera.aspect = w / h;
  if (isStudio(job.view)) {
    camera.fov = job.view.fov;
    camera.position.set(...job.view.position);
    camera.up.set(0, 1, 0);
    camera.lookAt(...(job.view.target ?? framed.target));
    camera.near = framed.distance / 100;
    camera.far = framed.distance * 100;
    camera.updateProjectionMatrix();
  } else {
    camera.fov = job.fov;
    placeCamera(camera, { target: new THREE.Vector3(...framed.target), distance: framed.distance }, viewDirection(job.view));
  }

  // The scene, on a transparent canvas. Light markers are the studio's handles, not part of the picture.
  v.root.traverse((o) => {
    if (o.userData.marker) o.visible = false;
  });
  grid.visible = !job.clean;
  grid.setColors(colors);
  grid.fade(framed.distance);
  renderer.setClearColor(0x000000, 0);
  renderer.render(scene, camera);

  // Then laid on its background, with the overlays.
  const out = document.createElement("canvas");
  out.width = w;
  out.height = h;
  const ctx = out.getContext("2d")!;
  const bg = job.background === "theme" ? css(colors["viewport-bg"]) : job.background;
  if (bg !== "transparent") {
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);
  }
  ctx.drawImage(renderer.domElement, 0, 0);

  const points = worldPoints(v.root);
  const box = new THREE.Box3().setFromPoints(points);
  const size = (box.isEmpty() ? [0, 0, 0] : box.getSize(new THREE.Vector3()).toArray()) as [number, number, number];
  const triangles = countTriangles(v.root);
  const ms = Math.round(performance.now() - t0);
  const shotFrom = { position: camera.position.toArray() as [number, number, number], target: framed.target, fov: camera.fov };
  const change = job.before ? changeSince(job.before, size, triangles) : null;
  const scale = Math.max(1, Math.min(w, h) / 600);
  // --annotate: drawn over the scene and under the strip
  let annotations: Annotation[] | undefined;
  if (job.annotate) {
    ctx.font = `400 ${11 * scale}px ${MONO}`;
    const made = annotate(job.annotate, v, job.data, { camera, w, h }, job.units, scale, (t) => ctx.measureText(t).width);
    made.draw(ctx, { fg: cssVar("--text"), bg: cssVar("--bg"), bad: cssVar("--red") });
    annotations = made.annotations;
  }
  // where the mark goes: the strip's right end when there's a strip and room in it, else the corner
  let strip: { height: number; markFits: boolean } | null = null;
  if (!job.clean) {
    const since = job.caption !== undefined && change ? sinceText(change, job.units) : "";
    // the strip's height, in units of `scale`: the triad and the scale bar stand above it
    const stripUnits = since ? STRIP_TWO : STRIP_ONE;
    drawTriad(ctx, camera, colors, scale, h, stripUnits);
    drawScaleBar(ctx, camera, framed.distance, w, h, scale, job.units, stripUnits);
    if (job.label) drawLabel(ctx, job.label, scale);
    if (job.caption !== undefined) {
      const sizeText = size.map((m) => fmtLength(m, job.units)).join(" × ") + ` ${job.units}`;
      // what the picture is first; on a narrow picture the end goes first
      const kept = [job.caption, sizeText];
      const dropped = [`${triangles.toLocaleString("en")} tris`, job.viewName, "preview"].filter(Boolean);
      strip = drawCaption(ctx, kept, dropped, since, w, h, scale, marks ? (MARK_IN_STRIP.width + MARK_GAP) * scale : 0);
    }
  }
  if (marks) {
    // its tone follows what's under it: the strip is the theme's, and so is a see-through background
    const onDark = strip || job.background === "theme" || bg === "transparent" ? job.theme === "dark" : isDark(bg);
    const img = onDark ? marks.onDark : marks.onLight;
    if (strip) {
      // the caption's words come first: in a strip too full for both, the mark is left out
      if (strip.markFits) drawMark(ctx, img, MARK_IN_STRIP, w - 12 * scale, h - strip.height / 2, scale);
    } else {
      drawMark(ctx, img, MARK_IN_CORNER, w - 10 * scale, h - 10 * scale - (MARK_IN_CORNER.height * scale) / 2, scale);
    }
  }
  if (job.video) {
    await addFrame(out);
    return { png: "", ms, triangles, size, notes: [...v.notes], camera: shotFrom, change, annotations, ...framed };
  }
  const encoded = job.format === "webp" ? out.toDataURL("image/webp", 0.85) : out.toDataURL("image/png");
  return { png: encoded.split(",")[1], ms, triangles, size, notes: [...v.notes], camera: shotFrom, change, annotations, ...framed };
}

function countTriangles(root: THREE.Object3D): number {
  let n = 0;
  root.traverseVisible((o) => {
    if (!(o instanceof THREE.Mesh) || o.userData.marker) return;
    const g = o.geometry;
    n += (g.index ? g.index.count : g.attributes.position.count) / 3;
  });
  return Math.round(n);
}

const LENGTH_UNITS: Record<string, number> = { mm: 0.001, cm: 0.01, m: 1, km: 1000, in: 0.0254, ft: 0.3048 };

function fmtLength(metres: number, units: string): string {
  const v = metres / (LENGTH_UNITS[units] ?? 1);
  return v >= 100 ? v.toFixed(0) : v >= 10 ? v.toFixed(1) : v.toFixed(2);
}

/** Bottom left: X, Y and Z as the camera sees them, Y marked as up. */
function drawTriad(ctx: CanvasRenderingContext2D, cam: THREE.PerspectiveCamera, colors: Record<string, Rgba>, scale: number, h: number, strip: number) {
  const len = 26 * scale;
  const cx = 18 * scale + len;
  const cy = h - (strip + 18) * scale - len;
  const inverse = cam.quaternion.clone().invert();
  const axes: [string, THREE.Vector3, Rgba][] = [
    ["X", new THREE.Vector3(1, 0, 0), colors["axis-x"]],
    ["Y", new THREE.Vector3(0, 1, 0), colors["axis-y"]],
    ["Z", new THREE.Vector3(0, 0, 1), colors["axis-z"]],
  ];
  // Farthest first, so the nearest axis draws on top.
  const placed = axes.map(([name, dir, color]) => ({ name, color, d: dir.applyQuaternion(inverse) })).sort((a, b) => a.d.z - b.d.z);
  ctx.lineCap = "round";
  for (const { name, color, d } of placed) {
    const x = cx + d.x * len;
    const y = cy - d.y * len;
    // An axis pointing at the camera (or away) is a dot: its label goes beside it, not on top of the others.
    const endOn = Math.hypot(d.x, d.y) < 0.25;
    ctx.strokeStyle = css(color);
    ctx.lineWidth = 2 * scale;
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(x, y);
    ctx.stroke();
    ctx.fillStyle = css(color);
    ctx.font = `${name === "Y" ? 600 : 500} ${11 * scale}px ${SANS}`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    const text = `${name === "Y" ? "Y up" : name}${endOn ? (d.z > 0 ? " ⊙" : " ⊗") : ""}`;
    if (endOn) ctx.fillText(text, cx - 20 * scale, cy - 14 * scale);
    else ctx.fillText(text, cx + d.x * (len + 12 * scale), cy - d.y * (len + 10 * scale));
  }
}

/** Bottom right: a bar of a round length, at the depth of what the camera looks at. */
function drawScaleBar(ctx: CanvasRenderingContext2D, cam: THREE.PerspectiveCamera, distance: number, w: number, h: number, scale: number, units: string, strip: number) {
  const pxPerMetre = h / (2 * Math.tan((cam.fov / 2) * (Math.PI / 180)) * distance);
  const unit = LENGTH_UNITS[units] ?? 1;
  const want = (w * 0.16) / pxPerMetre / unit; // in scene units
  const pow = 10 ** Math.floor(Math.log10(want));
  const step = [1, 2, 5, 10].map((m) => m * pow).filter((x) => x <= want).pop() ?? pow;
  const px = step * unit * pxPerMetre;
  const x1 = w - 18 * scale;
  const x0 = x1 - px;
  const y = h - (strip + 20) * scale;
  ctx.strokeStyle = cssVar("--text");
  ctx.fillStyle = cssVar("--text");
  ctx.lineWidth = 1.5 * scale;
  ctx.beginPath();
  ctx.moveTo(x0, y - 4 * scale);
  ctx.lineTo(x0, y);
  ctx.lineTo(x1, y);
  ctx.lineTo(x1, y - 4 * scale);
  ctx.stroke();
  ctx.font = `500 ${11 * scale}px ${MONO}`;
  ctx.textAlign = "center";
  ctx.textBaseline = "bottom";
  ctx.fillText(`${Number(step.toPrecision(3))} ${units}`, (x0 + x1) / 2, y - 6 * scale);
}

function drawLabel(ctx: CanvasRenderingContext2D, label: string, scale: number) {
  ctx.font = `600 ${13 * scale}px ${SANS}`;
  ctx.textAlign = "left";
  ctx.textBaseline = "top";
  ctx.fillStyle = cssVar("--text");
  ctx.fillText(label, 14 * scale, 12 * scale);
}

/** The strip's height, in units of the picture's scale: one line, or two with "since the last render". */
const STRIP_ONE = 28;
const STRIP_TWO = 46;
const SEP = "  ·  ";

/** The strip: `kept` always (the file and its commit, the size), then as many of `dropped` as fit,
 *  so on a narrow picture the end goes first; and `since`, when there is one, on a line of its own. */
function drawCaption(ctx: CanvasRenderingContext2D, kept: string[], dropped: string[], since: string, w: number, h: number, scale: number, markRoom: number) {
  const strip = (since ? STRIP_TWO : STRIP_ONE) * scale;
  ctx.fillStyle = cssVar("--bg");
  ctx.globalAlpha = 0.92;
  ctx.fillRect(0, h - strip, w, strip);
  ctx.globalAlpha = 1;
  ctx.fillStyle = cssVar("--muted-foreground");
  ctx.font = `400 ${11 * scale}px ${MONO}`;
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  const room = w - 24 * scale;
  const parts = [...kept, ...dropped];
  while (parts.length > kept.length && ctx.measureText(parts.join(SEP)).width > room) parts.pop();
  const first = since ? h - strip + 14 * scale : h - strip / 2;
  ctx.fillText(parts.join(SEP), 12 * scale, first, room);
  if (since) ctx.fillText(since, 12 * scale, first + 18 * scale, room);
  const widest = Math.max(ctx.measureText(parts.join(SEP)).width, since ? ctx.measureText(since).width : 0);
  return { height: strip, markFits: widest + markRoom <= room };
}

/** The mark's size, in units of the picture's scale: in the strip, and smaller in a clean picture's corner. */
const MARK_IN_STRIP = { width: 13, height: 13, alpha: 0.55 };
const MARK_IN_CORNER = { width: 10, height: 10, alpha: 0.45 };
/** The least space between the caption's last word and the mark. */
const MARK_GAP = 16;

/** The small mark (그) on a dark and on a light ground, as the app's title bar shows it. */
let markImages: Promise<{ onDark: HTMLImageElement; onLight: HTMLImageElement }> | null = null;

function marksLoaded() {
  const one = async (src: string) => {
    const img = new Image();
    img.src = src;
    await img.decode();
    return img;
  };
  markImages ??= Promise.all([one(markOnDark), one(markOnLight)]).then(([onDark, onLight]) => ({ onDark, onLight }));
  return markImages;
}

/** The mark, its right edge at `right` and its middle at `middle`, faint. */
function drawMark(ctx: CanvasRenderingContext2D, img: HTMLImageElement, size: { width: number; height: number; alpha: number }, right: number, middle: number, scale: number) {
  const mw = size.width * scale;
  const mh = size.height * scale;
  ctx.save();
  ctx.globalAlpha = size.alpha;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(img, Math.round(right - mw), Math.round(middle - mh / 2), mw, mh);
  ctx.restore();
}

/** Whether a CSS colour is dark, by its luminance. */
function isDark(color: string): boolean {
  const probe = document.createElement("canvas").getContext("2d")!;
  probe.fillStyle = color;
  probe.fillRect(0, 0, 1, 1);
  const [r, g, b] = probe.getImageData(0, 0, 1, 1).data;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b < 128;
}


async function image(png: string): Promise<HTMLImageElement> {
  const img = new Image();
  img.src = `data:image/png;base64,${png}`;
  await img.decode();
  return img;
}

async function compose(job: ComposeJob): Promise<string> {
  const imgs = await Promise.all(job.tiles.map(image));
  const tw = imgs[0].naturalWidth;
  const th = imgs[0].naturalHeight;
  const rows = Math.ceil(imgs.length / job.cols);
  const out = document.createElement("canvas");
  out.width = job.cols * tw + (job.cols - 1) * job.gap;
  out.height = rows * th + (rows - 1) * job.gap;
  const ctx = out.getContext("2d")!;
  if (job.gapColor !== "transparent") {
    ctx.fillStyle = job.gapColor;
    ctx.fillRect(0, 0, out.width, out.height);
  }
  imgs.forEach((img, i) => ctx.drawImage(img, (i % job.cols) * (tw + job.gap), Math.floor(i / job.cols) * (th + job.gap)));
  return out.toDataURL("image/png").split(",")[1];
}

async function gif(job: GifJob): Promise<string> {
  const imgs = await Promise.all(job.frames.map(image));
  const w = imgs[0].naturalWidth;
  const h = imgs[0].naturalHeight;
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
  const enc = GIFEncoder();
  for (const img of imgs) {
    ctx.clearRect(0, 0, w, h);
    ctx.drawImage(img, 0, 0);
    const { data } = ctx.getImageData(0, 0, w, h);
    const palette = quantize(data, 256);
    enc.writeFrame(applyPalette(data, palette), w, h, { palette, delay: job.delayMs });
  }
  enc.finish();
  const bytes = enc.bytes();
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

/** The video being made: frames go straight from the canvas to the encoder, never through PNGs. */
let video: { output: Output; source: VideoSampleSource; target: BufferTarget; codec: VideoResult["codec"]; fps: number; n: number; width: number; height: number } | null = null;

/**
 * H.264 plays everywhere, so it's first; a Chromium built without its encoder
 * still has VP9 and AV1, which MP4 holds too and every current browser plays.
 */
const CODECS = ["avc", "vp9", "av1"] as const;

async function videoStart(job: VideoJob): Promise<void> {
  if (video) await video.output.cancel();
  if (job.width % 2 || job.height % 2) throw new Error(`a video's size must be even, not ${job.width}x${job.height}`);
  let codec: (typeof CODECS)[number] | undefined;
  for (const c of CODECS) {
    if (await canEncodeVideo(c, { width: job.width, height: job.height, bitrate: QUALITY_HIGH })) {
      codec = c;
      break;
    }
  }
  if (!codec) throw new Error("this browser can't encode video (no H.264, VP9 or AV1 encoder)");
  const target = new BufferTarget();
  const output = new Output({ format: new Mp4OutputFormat({ fastStart: "in-memory" }), target });
  const source = new VideoSampleSource({ codec, bitrate: QUALITY_HIGH });
  output.addVideoTrack(source, { frameRate: job.fps });
  await output.start();
  video = { output, source, target, codec, fps: job.fps, n: 0, width: job.width, height: job.height };
}

async function addFrame(canvas: HTMLCanvasElement): Promise<void> {
  if (!video) throw new Error("no video is open: videoStart first");
  if (canvas.width !== video.width || canvas.height !== video.height) throw new Error(`a frame of ${canvas.width}x${canvas.height} in a ${video.width}x${video.height} video`);
  const sample = new VideoSample(canvas, { timestamp: video.n / video.fps, duration: 1 / video.fps });
  try {
    await video.source.add(sample);
  } finally {
    sample.close();
  }
  video.n++;
}

async function videoEnd(): Promise<VideoResult> {
  if (!video) throw new Error("no video is open");
  const { output, target, n, codec } = video;
  video = null;
  if (!n) {
    await output.cancel();
    throw new Error("a video needs at least one frame");
  }
  await output.finalize();
  const bytes = new Uint8Array(target.buffer!);
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return { mp4: btoa(bin), codec, frames: n };
}

async function frame(job: ViewJob): Promise<Framed | null> {
  return frameFor(job, await load(job));
}

/**
 * The pose a still should show, seen along `dir` (orthographic is close
 * enough to compare): the largest on screen, and among those about as large
 * (within 5%), the one nearest the middle of every pose's bounds, so a ball
 * that's the same size all through its bounce is shown mid-air, not at the
 * top. Ties go to the earliest.
 */
function stillPose(poses: THREE.Vector3[][], dir: THREE.Vector3): number {
  const back = dir.clone().normalize();
  const worldUp = Math.abs(back.y) > 0.999 ? new THREE.Vector3(0, 0, -1) : new THREE.Vector3(0, 1, 0);
  const right = new THREE.Vector3().crossVectors(worldUp, back).normalize();
  const up = new THREE.Vector3().crossVectors(back, right).normalize();
  const bounds = (pts: THREE.Vector3[]) => {
    let [x0, x1, y0, y1] = [Infinity, -Infinity, Infinity, -Infinity];
    for (const p of pts) {
      const x = p.dot(right);
      const y = p.dot(up);
      [x0, x1, y0, y1] = [Math.min(x0, x), Math.max(x1, x), Math.min(y0, y), Math.max(y1, y)];
    }
    return { area: pts.length ? (x1 - x0) * (y1 - y0) : 0, cx: (x0 + x1) / 2, cy: (y0 + y1) / 2 };
  };
  const each = poses.map(bounds);
  const all = bounds(poses.flat());
  const max = Math.max(...each.map((b) => b.area));
  let best = 0;
  let bestOff = Infinity;
  each.forEach((b, i) => {
    if (b.area < max * 0.95) return;
    const off = Math.hypot(b.cx - all.cx, b.cy - all.cy);
    if (off < bestOff - 1e-9) [best, bestOff] = [i, off];
  });
  return best;
}

/** The loaded model that has this clip, and the clip. */
function findClip(v: SceneView, name: string): { root: THREE.Object3D; clip: THREE.AnimationClip } | null {
  let found: { root: THREE.Object3D; clip: THREE.AnimationClip } | null = null;
  v.root.traverse((o) => {
    const clip = (o.userData.animations as THREE.AnimationClip[] | undefined)?.find((c) => c.name === name);
    if (clip && !found) found = { root: o, clip };
  });
  return found;
}

async function strip(job: StripJob): Promise<StripResult> {
  const t0 = performance.now();
  const v = await load(job.view);
  const found = findClip(v, job.clip);
  if (!found) throw new Error(`no clip "${job.clip}" in ${Object.keys(job.view.files).join(", ")}`);
  const { root, clip } = found;
  const mixer = new THREE.AnimationMixer(root);
  mixer.clipAction(clip).play();
  // A loop: frame i of n at i/n of the way, so the last runs back into the first.
  const sampled = Array.from({ length: job.frames }, (_, i) => (clip.duration * i) / job.frames);
  const at = (t: number) => {
    mixer.setTime(t);
    root.updateMatrixWorld(true);
  };
  try {
    // One camera for every frame, fitted to every pose, so the model moves and the camera doesn't.
    const poses = sampled.map((t) => (at(t), worldPoints(v.root)));
    const dir = Array.isArray(job.view.view) ? viewDirection(job.view.view) : null;
    const f = dir ? fitPoints(poses.flat(), dir, job.view.fov, job.view.size[0] / job.view.size[1], job.view.fit) : null;
    // Start the loop at the pose a still should show (the still is the first
    // frame, so hovering carries on from it without a jump).
    const start = dir ? stillPose(poses, dir) : 0;
    const times = sampled.map((_, i) => sampled[(i + start) % sampled.length]);
    const fixed = f ? { target: f.target.toArray() as [number, number, number], distance: f.distance } : {};
    const [w, h] = job.view.size;
    const shown = job.still ? times.slice(0, 1) : times;
    const out = document.createElement("canvas");
    out.width = w * shown.length;
    out.height = h;
    const ctx = out.getContext("2d")!;
    for (const [i, t] of shown.entries()) {
      const r = await renderView({ ...job.view, ...fixed, format: "png" }, () => at(t));
      ctx.drawImage(await image(r.png), i * w, 0);
    }
    const encoded = job.view.format === "webp" ? out.toDataURL("image/webp", 0.8) : out.toDataURL("image/png");
    return { image: encoded.split(",")[1], frames: shown.length, duration: clip.duration, ms: Math.round(performance.now() - t0) };
  } finally {
    mixer.stopAllAction();
    mixer.uncacheRoot(root);
    // the pose stays on the copy: drop the view, so the next job loads it at rest
    view?.dispose();
    view = null;
    viewKey = "";
  }
}

/** One picture; with a clip, the model posed at its time, as the viewer showed it. */
async function render(job: ViewJob): Promise<ViewResult> {
  const want = job.clip;
  if (!want) return renderView(job);
  let posed: { mixer: THREE.AnimationMixer; root: THREE.Object3D } | null = null;
  let missing = false;
  try {
    const r = await renderView(job, (v) => {
      const found = findClip(v, want.name);
      if (!found) {
        missing = true;
        return;
      }
      const mixer = new THREE.AnimationMixer(found.root);
      mixer.clipAction(found.clip).play();
      mixer.setTime(Math.min(Math.max(want.time ?? 0, 0), found.clip.duration));
      found.root.updateMatrixWorld(true);
      posed = { mixer, root: found.root };
    });
    return missing ? { ...r, notes: [...r.notes, `has no clip "${want.name}"; drawn at rest`] } : r;
  } finally {
    const p = posed as { mixer: THREE.AnimationMixer; root: THREE.Object3D } | null;
    if (p) {
      p.mixer.stopAllAction();
      p.mixer.uncacheRoot(p.root);
      // the pose stays on the copy: drop the view, so the next job loads it at rest
      view?.dispose();
      view = null;
      viewKey = "";
    }
  }
}

/**
 * The built-in `studio` environment (three's RoomEnvironment, as light-rig.ts lights the studio
 * with) as an equirectangular image, for a file other tools read: `width` × width/2 pixels of
 * linear RGB floats, top row first, base64. The same mapping three reads an .hdr with, so the
 * file lights a scene as the studio's room does. scripts/studio_hdri.py writes it out.
 */
async function studioEnvironment(width: number): Promise<string> {
  const height = width / 2;
  const room = new RoomEnvironment();
  const cube = new THREE.WebGLCubeRenderTarget(512, { type: THREE.HalfFloatType });
  const camera = new THREE.CubeCamera(0.1, 100, cube);
  camera.update(renderer, room);
  const target = new THREE.WebGLRenderTarget(width, height, { type: THREE.FloatType });
  const unwrap = new THREE.ShaderMaterial({
    uniforms: { cube: { value: cube.texture } },
    vertexShader: "varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }",
    // three's equirectUv, turned round: u = atan(z, x) / 2π + 0.5, v = asin(y) / π + 0.5
    fragmentShader: `
      uniform samplerCube cube;
      varying vec2 vUv;
      void main() {
        float phi = (vUv.x - 0.5) * 6.283185307179586;
        float theta = (vUv.y - 0.5) * 3.141592653589793;
        vec3 dir = vec3(cos(theta) * cos(phi), sin(theta), cos(theta) * sin(phi));
        gl_FragColor = vec4(textureCube(cube, dir).rgb, 1.0);
      }`,
  });
  const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), unwrap);
  const flat = new THREE.Scene().add(quad);
  const was = renderer.getRenderTarget();
  renderer.setRenderTarget(target);
  renderer.render(flat, new THREE.Camera());
  const px = new Float32Array(width * height * 4);
  renderer.readRenderTargetPixels(target, 0, 0, width, height, px);
  renderer.setRenderTarget(was);
  room.dispose();
  cube.dispose();
  target.dispose();
  unwrap.dispose();
  quad.geometry.dispose();
  // RGB, rows from the top (GL reads from the bottom)
  const rgb = new Float32Array(width * height * 3);
  for (let y = 0; y < height; y++) {
    const from = (height - 1 - y) * width * 4;
    for (let x = 0; x < width; x++) {
      rgb.set(px.subarray(from + x * 4, from + x * 4 + 3), (y * width + x) * 3);
    }
  }
  const bytes = new Uint8Array(rgb.buffer);
  let text = "";
  for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(text);
}

/** The scene as one GLB (`geumul export <scene> --format glb`): the studio's own scene, its camera where a render of the job's view stands. */
async function exportGlb(job: ViewJob): Promise<ExportResult> {
  const v = await load(job);
  const notes = [...v.notes];
  const f = frameFor(job, v);
  let camera = null;
  if (f) {
    const target = new THREE.Vector3(...f.target);
    const position = isStudio(job.view)
      ? new THREE.Vector3(...job.view.position)
      : target.clone().add(viewDirection(job.view).multiplyScalar(f.distance));
    const fov = isStudio(job.view) ? (job.view.fov ?? job.fov) : job.fov;
    camera = { position: position.toArray() as [number, number, number], target: f.target, fov, aspect: job.size[0] / job.size[1] };
  }
  const done = await exportScene(v, job.data, camera);
  return { ...done, leftOut: [...done.leftOut, ...notes] };
}

/** `geumul test`'s shape checks, on the studio's own scene: what they found, in meters; the server words it. */
async function runChecks(job: ChecksJob): Promise<ChecksFound> {
  const v = await load(job);
  return checkScene(v, job.data, { hangs: job.hangs, declared: job.declared });
}

/** `geumul layout`'s collisions: which of a layout's copies fit, on the scene with every copy in it. */
async function fitLayout(job: LayoutJob): Promise<LayoutFit> {
  const v = await load(job);
  return fitCopies(v, job.data, job.copies, job.gap);
}

/** `geumul measure`, on the studio's own scene: in meters; the server words it. */
async function measure(job: MeasureJob): Promise<MeasureFound> {
  const v = await load(job);
  return measureScene(v, job.data, job.a, job.b, job.fronts);
}

const page: RenderPage = { frame, render, compose, gif, strip, videoStart, videoEnd, studioEnvironment, exportGlb, runChecks, fitLayout, measure };
(window as unknown as { geumul: RenderPage }).geumul = page;
document.body.dataset.ready = "true";
