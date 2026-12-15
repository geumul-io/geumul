// What the server asks of the render page, and what it answers. The page is
// web/render.html: the studio's own scene code in a headless browser, so an
// agent's PNG and Julia's viewport come from the same code. The server's side
// is geumul-cli's render/engine.py.

import type { AnnotateJob, Annotation } from "@/render/annotate.ts";
import type { ExportResult } from "@/render/export-glb.ts";
import type { ChecksFound, DeclaredJob, MeasureFound } from "@/checks/run.ts";
import type { LayoutFit } from "@/checks/layout.ts";
import type { FeedFrame } from "./feed.ts";
import type { Scene } from "./types.ts";

export type Theme = "light" | "dark";

export interface StudioCamera {
  position: [number, number, number];
  /** The scene's own camera may leave it out: then the middle of what's loaded. */
  target?: [number, number, number];
  /** Vertical, degrees. */
  fov: number;
}

/** One picture of one scene. */
export interface ViewJob {
  /** Which scene this is: the page keeps its three.js objects between jobs with the same key. */
  key: string;
  data: Scene;
  files: Record<string, { url: string; mtime: number; beside?: string }>;
  theme: Theme;
  /** Pixels. */
  size: [number, number];
  /** Azimuth and elevation in degrees, or Julia's camera from the studio. */
  view: [number, number] | StudioCamera;
  /** 0–1: how much of the frame the scene fills. */
  fit: number;
  /** Vertical field of view, degrees (ignored with a studio camera, which has its own). */
  fov: number;
  /** Stand this far back rather than fitting (a sheet's views share one scale). */
  distance?: number;
  /** Look here rather than at the fitted centre (a turntable keeps one target). */
  target?: [number, number, number];
  /** No grid, triad, scale bar, caption or label. */
  clean: boolean;
  /** "theme": the theme's viewport colour. Composited after tone mapping. */
  background: "theme" | "transparent" | string;
  /** Drawn top left, as a sheet labels its tiles. */
  label?: string;
  /** geumul's mark, small and faint: at the strip's right end, or in the bottom right corner without one.
   *  Exported pictures carry it; the server's own thumbnails and stills don't. */
  mark?: boolean;
  /** The caption strip's opening words (the file); the page adds size, triangles and time. */
  caption?: string;
  /** The view's name for the caption. */
  viewName: string;
  /** `--annotate`: measuring lines and names drawn onto the picture (render/annotate.ts). */
  annotate?: AnnotateJob;
  /** What the picture this one replaces measured, by its receipt: the strip's second line says
   *  what changed since ("since the last render: +120 tris · height +2 cm"). */
  before?: { facts: { size: [number, number, number]; triangles: number } };
  /** The scene's length unit, for sizes and the scale bar. */
  units: string;
  /** The picture's format: PNG unless asked (thumbnails are WebP). The result's `png` field holds it either way. */
  format?: "png" | "webp";
  /** The next frame of the video `videoStart` opened, in place of a picture: the result's `png` is empty. */
  video?: boolean;
  /** A model's clip at a time, in seconds (`render "<line>"` from the viewer, playing it). */
  clip?: { name: string; time: number | null };
  /** A moment of a feed's run (`render --at`): the frames around `t`, posed with feed.ts's poseAt as the studio does. */
  pose?: { frames: FeedFrame[]; t: number };
}

export interface Framed {
  target: [number, number, number];
  distance: number;
}

export interface ViewResult extends Framed {
  /** Base64 PNG. */
  png: string;
  ms: number;
  triangles: number;
  /** Metres, width × height × depth. */
  size: [number, number, number];
  /** Files the page couldn't load. */
  notes: string[];
  /** Where the picture was taken from, for its receipt: metres, and the vertical field of view in degrees. */
  camera: ShotFrom;
  /** What `--annotate` drew, or left out and why, each with its place in the scene and in the picture. */
  annotations?: Annotation[];
  /** What changed since `before`, if anything did: the triangles, and the size in metres. */
  change?: { triangles: number; size: [number, number, number] } | null;
}

export interface ShotFrom {
  position: [number, number, number];
  target: [number, number, number];
  fov: number;
}

export interface ComposeJob {
  /** Base64 PNGs, row by row. */
  tiles: string[];
  cols: number;
  /** Pixels between tiles. */
  gap: number;
  /** "transparent", or a CSS colour for the gaps. */
  gapColor: string;
}

/** A video made in the page, frame by frame (`render --video`). */
export interface VideoJob {
  /** Even numbers: H.264 needs them. */
  width: number;
  height: number;
  fps: number;
}

export interface VideoResult {
  /** Base64. */
  mp4: string;
  /** What it's encoded as: H.264 where the browser can, else VP9 or AV1. */
  codec: "avc" | "vp9" | "av1";
  frames: number;
}

export interface GifJob {
  /** Base64 PNGs, all one size. */
  frames: string[];
  delayMs: number;
}

/**
 * One clip of a model, posed at `frames` evenly spaced times across it and
 * drawn from one camera that frames every pose, laid left to right in one
 * picture (a card's hover strip). Each frame is `view.size`.
 */
export interface StripJob {
  view: ViewJob;
  clip: string;
  frames: number;
  /**
   * Only the first frame, framed as the whole strip is: an animated model's
   * still, so its card doesn't jump in scale when the strip starts on hover.
   */
  still?: boolean;
}

export interface StripResult {
  /** Base64, in `view.format`. */
  image: string;
  /** How many frames it holds: 1 for a still. */
  frames: number;
  /** The clip's length, seconds. */
  duration: number;
  ms: number;
}

/** What the page puts on window. */
export interface RenderPage {
  frame(job: ViewJob): Promise<Framed | null>;
  render(job: ViewJob): Promise<ViewResult>;
  strip(job: StripJob): Promise<StripResult>;
  compose(job: ComposeJob): Promise<string>;
  gif(job: GifJob): Promise<string>;
  /** Opens a video; each render job with `video` then adds its frame. */
  videoStart(job: VideoJob): Promise<void>;
  /** Closes the video: the MP4. */
  videoEnd(): Promise<VideoResult>;
  /** The built-in `studio` environment as an equirect image: width × width/2 linear RGB floats, top row first, base64. */
  studioEnvironment(width: number): Promise<string>;
  /** The scene as one GLB, from the studio's own scene (web/src/render/export-glb.ts). */
  exportGlb(job: ViewJob): Promise<ExportResult>;
  /** `geumul test`'s checks that need shapes, on the studio's own scene (web/src/checks/run.ts). */
  runChecks(job: ChecksJob): Promise<ChecksFound>;
  fitLayout(job: LayoutJob): Promise<LayoutFit>;
  /** `geumul measure`, on the studio's own scene (web/src/checks/run.ts). */
  measure(job: MeasureJob): Promise<MeasureFound>;
}

/** A scene with every copy a layout would place in it, and which those copies are, in order. */
export interface LayoutJob extends ViewJob {
  copies: string[];
  /** The least space to anything else on the floor, meters. */
  gap: number;
}

/** Things to measure: loaded as a view job is; `a` and `b` are ids, `fronts` a model's meta.front. */
export interface MeasureJob extends ViewJob {
  a: string[];
  b: string[];
  fronts: Record<string, string>;
}

/** A scene to check: loaded as a view job is, plus what the server knows from the size table. */
export interface ChecksJob extends ViewJob {
  /** Objects that hang on purpose (their category's, or allowed): not floating. */
  hangs: string[];
  /** The scene's own checks that need shapes: ids picked, lengths in meters. */
  declared: DeclaredJob[];
}
