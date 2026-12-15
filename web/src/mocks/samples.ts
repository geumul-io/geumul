/**
 * The real files behind the mock's bytes. Every version the fixtures make
 * names one of these, and the mock answers a request for the version's bytes,
 * its thumbnail or its hover strip by redirecting to the file in
 * `web/public/mock/`. So the viewer loads a real GLB and the Library shows the
 * server's own renders, whatever the fixtures call the asset.
 *
 * The stats were read from the files with geumul's glTF reader
 * (geumul-cli's `scene/gltf.py`), as the server's `model_stats` reads them.
 *
 * Two kinds: the hand-made models committed in `web/public/mock/models/`,
 * and the sculpted ones, whose sculta scripts are in `assets/samples/` with a
 * line each in its samples.json. Those are built by `npm run samples` (which
 * dev:mock and the screenshots run first) and served at /mock/samples/; their
 * stills and renders are committed, and their numbers are in the line.
 */

import type { ApiClip, ApiStats } from "@/lib/assets";
import manifest from "../../../assets/samples/samples.json";

export interface Sample {
  /** The GLB under /mock/models/, or the image under /mock/thumbs/ for a render. */
  file: string;
  /** The still under /mock/api/ (the server's own thumbnail, 256 px webp). */
  still: string;
  /** The hover strip under /mock/api/, for an animated model. */
  strip?: string;
  bytes: number;
  /** Null for an image. */
  stats: ApiStats | null;
}

const clips = (list: [string, number, number][]): ApiClip[] => list.map(([name, duration, channels]) => ({ name, duration, channels }));

function model(name: string, bytes: number, triangles: number, vertices: number, size: [number, number, number], materials: number, anim: ApiClip[] = []): Sample {
  return {
    file: `/mock/models/${name}.glb`,
    still: `/mock/api/${name}.webp`,
    strip: anim.length ? `/mock/api/${name}.strip.webp` : undefined,
    bytes,
    stats: { clips: anim, triangles, vertices, size, materials, textures: 0 },
  };
}

/** A line of assets/samples/samples.json, as `npm run samples -- --write` measured it. */
interface Line {
  area: string;
  names?: string[];
  tags?: string[];
  bytes?: number;
  triangles?: number;
  vertices?: number;
  size?: number[];
  materials?: number;
  textures?: number;
  renderBytes?: number;
}

type Sculpted = keyof typeof manifest.samples;
const LINES: Record<Sculpted, Line> = manifest.samples;
/** The sculpted samples, in samples.json's order. */
export const SCULPTED = Object.keys(LINES) as Sculpted[];

function sculpted(name: string, l: Line): Sample {
  const [w = 0, h = 0, d = 0] = l.size ?? [];
  return {
    file: `/mock/samples/${name}.glb`,
    still: `/mock/api/${name}.webp`,
    bytes: l.bytes ?? 0,
    stats: { clips: [], triangles: l.triangles ?? 0, vertices: l.vertices ?? 0, size: [w, h, d], materials: l.materials ?? 0, textures: l.textures ?? 0 },
  };
}

/** What the busy machine calls a sculpted sample's files, and tags them. */
export const SCULPTED_NAMES = Object.fromEntries(SCULPTED.map((n) => [n, LINES[n].names ?? [n]])) as Record<Sculpted, string[]>;
export const SCULPTED_TAGS = Object.fromEntries(SCULPTED.map((n) => [n, LINES[n].tags ?? [LINES[n].area]])) as Record<Sculpted, string[]>;

function image(name: string, bytes: number): Sample {
  return { file: `/mock/thumbs/${name}.png`, still: `/mock/thumbs/${name}.png`, bytes, stats: null };
}

export const SAMPLES = {
  ball: model("ball", 29424, 960, 559, [0.24, 0.24, 0.24], 1, clips([["Bounce", 1.292, 2], ["Squash", 1.042, 1], ["Roll", 2.042, 2]])),
  "chair-v1": model("chair-v1", 14896, 188, 312, [0.48, 0.505, 0.48], 2),
  "chair-v2": model("chair-v2", 28616, 396, 648, [0.48, 0.99, 0.48], 2),
  chair: model("chair", 42508, 592, 1056, [0.48, 0.92, 0.48], 2),
  crate: model("crate", 7584, 68, 144, [0.52, 0.5, 0.52], 1),
  gear: model("gear", 49936, 604, 1012, [0.24, 0.03, 0.238785], 1),
  lamp: model("lamp", 43804, 632, 1152, [0.3, 0.55, 0.3], 2),
  "robot-arm": model("robot-arm", 93288, 900, 1664, [0.32, 0.68, 0.74], 4, clips([["Idle", 4.042, 18], ["Wave", 2.042, 18], ["Pick", 4.708, 18]])),
  rock: model("rock", 131840, 1280, 3838, [0.754191, 0.429273, 0.61789], 1),
  vase: model("vase", 25876, 1248, 722, [0.3, 0.4, 0.3], 1),
  // Renders kept as assets: images, which preview as themselves.
  "chair-render": image("chair", 27699),
  "chair-v1-render": image("chair-v1", 30960),
  "lamp-render": image("lamp", 19800),
  "vase-render": image("vase", 43656),
  "arm-render": image("robot-arm", 19729),
  "logo-render": image("geumul-logo", 129714),
  ...(Object.fromEntries(SCULPTED.map((n) => [n, sculpted(n, LINES[n])])) as Record<Sculpted, Sample>),
  ...(Object.fromEntries(SCULPTED.map((n) => [`${n}-render`, image(n, LINES[n].renderBytes ?? 0)])) as Record<`${Sculpted}-render`, Sample>),
} satisfies Record<string, Sample>;

export type SampleName = keyof typeof SAMPLES;

/** The models the generated assets are made from. */
export const MODELS = ["chair", "lamp", "vase", "gear", "crate", "rock", ...SCULPTED] as const satisfies readonly SampleName[];
export const ANIMATED = ["robot-arm", "ball"] as const satisfies readonly SampleName[];
