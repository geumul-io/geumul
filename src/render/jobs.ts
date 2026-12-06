// `geumul render`'s work, once the server has it: which pictures to make, in
// what order, and where they go. Each picture comes from the render page (the
// studio's own scene code); this file only decides the cameras, the themes and
// the layout, and writes the files to <project>/.geumul/renders/.
//
//   one view          <scene>.<view>.png                  (and one per --view)
//   --sheet           <scene>.sheet.png                   front, right, top, iso at one scale
//   --variants        <scene>.variants.png, then <scene>.<variant>.png each
//   --turntable N     <scene>.turntable.gif with --gif, else <scene>.turntable.<i>.png
//
// --sheet light+dark (the default for --sheet) puts a row in each theme.

import { mkdirSync, renameSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { loadScene, problemLine, resolveRef, SceneError, type SceneRef } from "../scene/files.ts";
import type { Framed, StripResult, StudioCamera, Theme, ViewJob } from "../scene/render-types.ts";
import type { Scene } from "../scene/types.ts";
import { checkScene, variantScene } from "../scene/validate.ts";
import { fileUrl } from "../server/scene-hub.ts";
import type { PageCalls, RenderEngine } from "./engine.ts";

export type ViewSpec = "front" | "back" | "left" | "right" | "top" | "iso" | [number, number];

const NAMED: Record<string, [number, number]> = {
  front: [0, 0],
  back: [180, 0],
  left: [-90, 0],
  right: [90, 0],
  top: [0, 89.9],
  iso: [45, 30],
};

/** "front", "3/4" (= iso), or "<azimuth>,<elevation>" in degrees. Throws with a message for a person. */
export function parseView(text: string): ViewSpec {
  const t = text.trim().toLowerCase();
  if (t === "3/4") return "iso";
  if (t in NAMED) return t as ViewSpec;
  const m = /^(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)$/.exec(t);
  if (m) {
    const el = Number(m[2]);
    if (el < -89.9 || el > 89.9) throw new Error(`elevation ${el} is out of range; use -89.9 to 89.9 degrees`);
    return [Number(m[1]), el];
  }
  throw new Error(`"${text}" isn't a view; use front, back, left, right, top, iso (or 3/4), or <azimuth>,<elevation> in degrees`);
}

const angles = (v: ViewSpec): [number, number] => (typeof v === "string" ? NAMED[v] : v);
const viewLabel = (v: ViewSpec) => (typeof v === "string" ? v : `${v[0]},${v[1]}`);
const fileLabel = (v: ViewSpec) => (typeof v === "string" ? v : `az${v[0]}el${v[1]}`);

export interface RenderOptions {
  views: ViewSpec[];
  /** Render this variant rather than the base scene. */
  variant?: string;
  /** A lineup of these variants (every one, when empty). */
  variants?: string[];
  /** A contact sheet, a row per theme. */
  sheet?: Theme[];
  turntable?: { frames: number; swing?: number; gif: boolean };
  camera: "scene" | "studio";
  fit?: number;
  size?: [number, number];
  /** "theme", "transparent" or a CSS colour. */
  background: string;
  theme: Theme;
  clean: boolean;
  /** A timestamp in each file name, so nothing is overwritten. */
  unique: boolean;
}

export type RenderTarget =
  | { kind: "scene"; root: string; slug: string; ref: SceneRef }
  | { kind: "model"; root: string; slug: string; file: string };

export interface RenderOutcome {
  paths: string[];
  /** Whether the browser had to start for this render, and how long that took. */
  cold: boolean;
  startMs: number;
  /** The size of each picture made (a sheet's tiles). */
  size: [number, number];
  /** What was made, for the timing line: "sheet light+dark", "iso". */
  what: string;
  warnings: string[];
}

export class RenderInputError extends Error {}

interface Loaded {
  name: string;
  /** For the caption. */
  file: string;
  data: Scene;
  raw: unknown;
  files: ViewJob["files"];
  key: string;
  warnings: string[];
}

function load(target: RenderTarget): Loaded {
  if (target.kind === "scene") {
    const loaded = loadScene(target.root, target.ref);
    if (!loaded.scene) throw new SceneError(target.ref, loaded.problems.filter((p) => p.level === "error"));
    return {
      name: target.ref.name,
      file: path.basename(target.ref.file),
      data: loaded.scene,
      raw: loaded.raw,
      files: fileMap(target.root, target.ref.file, target.slug, loaded.files),
      key: `${target.slug}/${target.ref.rel}`,
      warnings: loaded.problems.filter((p) => p.level === "warn").map((p) => problemLine(target.ref, p)),
    };
  }
  const rel = path.relative(target.root, target.file).split(path.sep).join("/");
  const { raw, data } = modelScene(rel);
  const name = path.basename(target.file).replace(/\.(glb|gltf)$/i, "");
  return {
    name,
    file: path.basename(target.file),
    data,
    raw,
    files: fileMap(target.root, path.join(target.root, "x"), target.slug, [{ ref: rel, file: target.file, mtime: mtime(target.file) }]),
    key: `${target.slug}/${rel}`,
    warnings: [],
  };
}

function fileMap(root: string, _sceneFile: string, slug: string, files: { ref: string; file: string; mtime: number }[]): ViewJob["files"] {
  return Object.fromEntries(files.map((f) => [f.ref, { url: fileUrl(slug, path.relative(root, f.file)), mtime: f.mtime }]));
}

function mtime(file: string): number {
  try {
    return statSync(file).mtimeMs;
  } catch {
    return 0;
  }
}

/** The base scene, or one variant of it, ready for the page. */
function withVariant(base: Loaded, target: RenderTarget, variant: string): Loaded {
  const read = variantScene(base.raw, variant);
  if (!read) {
    const names = Object.keys(base.data.variants);
    throw new RenderInputError(`${base.file} has no variant "${variant}"${names.length ? `; it has ${names.join(", ")}` : ""}`);
  }
  if (!read.scene) throw new RenderInputError(`variant "${variant}": ${read.problems.find((p) => p.level === "error")?.message}`);
  let files = base.files;
  if (target.kind === "scene") {
    // A variant may point a source somewhere else.
    const refs = new Set(Object.keys(base.files));
    const more = Object.values(read.scene.objects)
      .map((o) => o.source)
      .filter((s): s is string => !!s && !refs.has(s));
    for (const r of more) {
      const file = resolveRef(target.root, target.ref.file, r);
      if (file) files = { ...files, [r]: { url: fileUrl(target.slug, path.relative(target.root, file)), mtime: mtime(file) } };
    }
  }
  return { ...base, data: read.scene, raw: read.raw, files };
}

/** A model on its own: a scene of just it, lit as the studio lights a new scene. */
function modelScene(rel: string, { rim = false } = {}): { raw: unknown; data: Scene } {
  const raw = {
    geumul: 1,
    units: "m",
    objects: { model: { source: rel } },
    lights: {
      key: { type: "directional", intensity: 2.5, direction: [-0.5, -1, -0.6], shadow: true },
      // From behind and above, toward the iso camera: a bright edge, so a near-black model still shows on a dark card.
      ...(rim ? { rim: { type: "directional", intensity: 7, direction: [0.61, -0.6, 0.61] } } : {}),
    },
    environment: { hdri: "studio", intensity: 0.8 },
    camera: { view: "iso", fit: 0.85, fov: 30, size: [1024, 1024] },
  };
  return { raw, data: checkScene(raw, { exists: () => true }).scene! };
}

/**
 * A model version's thumbnail, as WebP: the model on its own from the iso
 * view, clean, on a transparent background (it sits on either theme). `url`
 * is where the page fetches the bytes: the server's object route, since a
 * version's bytes have no file name of their own.
 */
export async function renderThumb(engine: RenderEngine, { hash, url, size }: { hash: string; url: string; size: number }): Promise<Buffer> {
  const ref = `${hash}.glb`;
  const { data } = modelScene(ref, { rim: true });
  const { value } = await engine.run((page) =>
    page.render({
      key: `thumb/${hash}`,
      data,
      files: { [ref]: { url, mtime: 0 } },
      theme: "dark",
      size: [size, size],
      view: angles("iso"),
      fit: 0.85,
      fov: data.camera.fov,
      clean: true,
      background: "transparent",
      viewName: "iso",
      units: data.units,
      format: "webp",
    }),
  );
  return Buffer.from(value.png, "base64");
}

/**
 * A model version's hover strip, as WebP: `clip` posed at `frames` times
 * across it, each drawn as the thumbnail is (iso, clean, transparent), from
 * one camera that frames every pose, laid left to right.
 */
export async function renderStrip(engine: RenderEngine, { hash, url, size, clip, frames, still = false }: { hash: string; url: string; size: number; clip: string; frames: number; still?: boolean }): Promise<StripResult & { webp: Buffer }> {
  const ref = `${hash}.glb`;
  const { data } = modelScene(ref, { rim: true });
  const { value } = await engine.run((page) =>
    page.strip({
      clip,
      frames,
      still,
      view: {
        key: `strip/${hash}`,
        data,
        files: { [ref]: { url, mtime: 0 } },
        theme: "dark",
        size: [size, size],
        view: angles("iso"),
        fit: 0.85,
        fov: data.camera.fov,
        clean: true,
        background: "transparent",
        viewName: "iso",
        units: data.units,
        format: "webp",
      },
    }),
  );
  return { ...value, webp: Buffer.from(value.image, "base64") };
}

export async function render(engine: RenderEngine, target: RenderTarget, opts: RenderOptions, studioCamera?: StudioCamera): Promise<RenderOutcome> {
  const base = load(target);
  const outDir = path.join(target.root, ".geumul", "renders");
  mkdirSync(outDir, { recursive: true });
  const stamp = opts.unique ? `.${new Date().toISOString().replace(/[-:]/g, "").replace(/\..*/, "")}` : "";
  const out = (name: string) => path.join(outDir, `${name}${stamp}`);
  const write = (file: string, base64: string) => {
    // Written whole and renamed into place, so a reader never sees half a PNG.
    const tmp = `${file}.${process.pid}.tmp`;
    writeFileSync(tmp, Buffer.from(base64, "base64"));
    renameSync(tmp, file);
    return file;
  };
  if (opts.camera === "studio" && !studioCamera) {
    throw new RenderInputError(`the studio doesn't have ${base.name} open, so there's no camera to render from; open it, or leave out --camera studio`);
  }

  const size: [number, number] = opts.size ?? (opts.sheet || opts.variants ? [800, 600] : base.data.camera.size);
  const fit = opts.fit ?? base.data.camera.fit;
  const job = (scene: Loaded, view: ViewSpec | StudioCamera, theme: Theme, extra: Partial<ViewJob> = {}): ViewJob => ({
    key: scene.key,
    data: scene.data,
    files: scene.files,
    theme,
    size,
    view: Array.isArray(view) || typeof view === "string" ? angles(view as ViewSpec) : (view as StudioCamera),
    fit,
    fov: base.data.camera.fov,
    clean: opts.clean,
    background: opts.background,
    caption: scene.file,
    viewName: Array.isArray(view) || typeof view === "string" ? viewLabel(view as ViewSpec) : "studio camera",
    units: base.data.units,
    ...extra,
  });

  const notes = new Set<string>();
  const note = (r: { notes: string[] }) => r.notes.forEach((n) => notes.add(n));
  const name = opts.variant ? `${base.name}.${opts.variant}` : base.name;
  const scene = opts.variant ? withVariant(base, target, opts.variant) : base;
  const camView = (v: ViewSpec) => (opts.camera === "studio" ? studioCamera! : v);

  const { value, cold, startMs } = await engine.run(async (page): Promise<{ paths: string[]; what: string }> => {
    if (opts.turntable) return turntable(page, scene, opts, job, out(`${name}.turntable`), write, note);

    if (opts.variants) {
      const names = opts.variants.length ? opts.variants : Object.keys(base.data.variants);
      if (!names.length) throw new RenderInputError(`${base.file} declares no variants`);
      const variants = names.map((v) => withVariant(base, target, v));
      const themes = opts.sheet ?? [opts.theme];
      // Each variant from its own camera (a variant may be a camera angle), unless --view says.
      const viewOf = (v: Loaded): ViewSpec => opts.views[0] ?? v.data.camera.view;
      // One scale for the whole lineup: the farthest any variant needs.
      const distance = await sharedDistance(page, variants.map((v) => job(v, camView(viewOf(v)), themes[0])));
      const tiles: string[] = [];
      const singles: string[] = [];
      for (const theme of themes) {
        for (const [i, v] of variants.entries()) {
          const r = await page.render(job(v, camView(viewOf(v)), theme, { distance, label: names[i], caption: undefined }));
          note(r);
          tiles.push(r.png);
          if (theme === themes[0]) {
            const one = await page.render(job(v, camView(viewOf(v)), theme, { size: opts.size ?? base.data.camera.size }));
            note(one);
            singles.push(write(`${out(`${base.name}.${names[i]}`)}.png`, one.png));
          }
        }
      }
      const sheet = await page.compose({ tiles, cols: variants.length, gap: 2, gapColor: "#808080" });
      return { paths: [write(`${out(`${base.name}.variants`)}.png`, sheet), ...singles], what: `variants ${names.join(",")} · ${themes.join("+")}` };
    }

    if (opts.sheet) {
      // Front, right, top and iso at true relative scale, a row per theme.
      const views: ViewSpec[] = opts.views.length > 1 ? opts.views : ["front", "right", "top", "iso"];
      const jobs = views.map((v) => job(scene, v, opts.sheet![0]));
      const distance = await sharedDistance(page, jobs);
      const tiles: string[] = [];
      for (const theme of opts.sheet) {
        for (const v of views) {
          const r = await page.render(job(scene, v, theme, { distance, label: `${viewLabel(v)} · ${theme}`, caption: undefined }));
          note(r);
          tiles.push(r.png);
        }
      }
      const sheet = await page.compose({ tiles, cols: views.length, gap: 2, gapColor: "#808080" });
      return { paths: [write(`${out(`${name}.sheet`)}.png`, sheet)], what: `sheet ${opts.sheet.join("+")}` };
    }

    // With no --view, the scene's own camera.
    const views = opts.camera === "studio" ? ["studio" as const] : opts.views.length ? opts.views : [scene.data.camera.view];
    const paths: string[] = [];
    for (const v of views) {
      const r = await page.render(job(scene, v === "studio" ? studioCamera! : v, opts.theme));
      note(r);
      paths.push(write(`${out(`${name}.${v === "studio" ? "studio" : fileLabel(v)}`)}.png`, r.png));
    }
    return { paths, what: views.map((v) => (v === "studio" ? "studio camera" : viewLabel(v))).join(", ") };
  });

  return { paths: value.paths, cold, startMs, size, what: value.what, warnings: [...scene.warnings, ...[...notes].map((n) => `the render page ${n}`)] };
}

/** The farthest distance any of the jobs needs, so they all show at one scale. */
async function sharedDistance(page: PageCalls, jobs: ViewJob[]): Promise<number | undefined> {
  let d = 0;
  for (const j of jobs) {
    if (!Array.isArray(j.view)) return undefined; // a studio camera keeps its own distance
    const f = await page.frame(j);
    if (f) d = Math.max(d, f.distance);
  }
  return d || undefined;
}

async function turntable(
  page: PageCalls,
  scene: Loaded,
  opts: RenderOptions,
  job: (s: Loaded, v: ViewSpec | StudioCamera, t: Theme, extra?: Partial<ViewJob>) => ViewJob,
  stem: string,
  write: (file: string, b64: string) => string,
  note: (r: { notes: string[] }) => void,
): Promise<{ paths: string[]; what: string }> {
  const { frames, swing, gif } = opts.turntable!;
  const [az, el] = angles(opts.views[0] ?? "iso");
  // Swinging: a sine either side of the view, so the loop has no jump. Else all the way round.
  const azimuths = Array.from({ length: frames }, (_, i) => (swing ? az + swing * Math.sin((2 * Math.PI * i) / frames) : az + (360 * i) / frames));
  // One target and one distance for every frame, so the model doesn't pump.
  let framed: Framed | null = null;
  let distance = 0;
  for (const a of azimuths) {
    const f = await page.frame(job(scene, [a, el], opts.theme));
    if (f) {
      framed ??= f;
      distance = Math.max(distance, f.distance);
    }
  }
  const pngs: string[] = [];
  for (const a of azimuths) {
    const r = await page.render(
      job(scene, [Number(a.toFixed(2)), el], opts.theme, { distance: distance || undefined, target: framed?.target }),
    );
    note(r);
    pngs.push(r.png);
  }
  const what = `turntable ${frames}${swing ? ` ±${swing}°` : ""}`;
  if (gif) {
    const data = await page.gif({ frames: pngs, delayMs: swing ? 120 : 80 });
    return { paths: [write(`${stem}.gif`, data)], what };
  }
  const width = String(frames - 1).length;
  return { paths: pngs.map((p, i) => write(`${stem}.${String(i).padStart(width, "0")}.png`, p)), what };
}
