// The mock's stories, after Mycelium's coffee-shop rooms: each project reads
// as real work, so a screen designed on it is designed for the real thing.
//
//   furniture-studio  converged: a small furniture studio's product models,
//                     versions by Julia and the agents, a showroom scene and a
//                     shot, Mycelium threads about the chair and the lamp
//   pendant-lamp      in progress: @design is versioning a pendant lamp, and
//                     goes on while you watch (director.ts)
//   scratch           registered a minute ago, nothing in it: every empty state
//   the busy machine  100 more projects, about 2,400 assets, some with up to
//                     100 versions: Julia's scale test (`load`)
//
// Everything is made from seeded randoms, so the mock is the same on every
// start, with times counted back from when the server started.

import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Project } from "@/lib/api";
import type { LogEntry, Who } from "../scene/changes.ts";
import { readScene } from "../scene/validate.ts";
import { ANIMATED, MODELS, SAMPLES, SCULPTED, SCULPTED_NAMES, SCULPTED_TAGS, type SampleName } from "./samples.ts";
import { fold, newHash, newId, sceneEdited, type MockEvent, type MockProject, type MockScene } from "./store.ts";

/** When the mock started; every fixture time is minutes before it. */
export const NOW = Date.now();
const MIN = 60_000;
const iso = (minutesAgo: number) => new Date(NOW - minutesAgo * MIN).toISOString();

/** A small seeded random, so the mock is the same on every start. */
export function rng(seed: number) {
  let s = seed >>> 0;
  return () => (s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32;
}
const pick = <T,>(r: () => number, list: readonly T[]): T => list[Math.floor(r() * list.length)];

export const HOME = "/home/julia/work";
export const AGENTS = ["coder", "design", "lead", "research"] as const;
const agent = (handle: string) => `agent:${handle}`;
export const JULIA = "julia";

// ---------- building a project ----------

/** Builds one project's log, in any order; `done` sorts it by time, as appends would have made it. */
class Story {
  readonly p: MockProject;
  private readonly r: () => number;

  constructor(slug: string, opts: { name?: string; addedMinutesAgo: number; seed: number; missing?: boolean }) {
    this.r = rng(opts.seed);
    this.p = {
      project: { slug, name: opts.name ?? slug, path: `${HOME}/${slug}`, addedAt: iso(opts.addedMinutesAgo), missing: opts.missing ?? false, scenes: [], shots: {}, edited: {}, room: null },
      events: [],
      scenes: new Map(),
      samples: new Map(),
      disk: new Map(),
      absent: new Set(),
    };
  }

  /** A new asset at v1. */
  add(path: string, sample: SampleName, by: string, minutesAgo: number, note?: string, tags: string[] = []): string {
    const id = newId(this.r);
    const hash = newHash(this.r);
    this.p.samples.set(hash, sample);
    const at = iso(minutesAgo);
    this.p.events.push({ id, op: "add", at, by, path, v: 1, hash, size: SAMPLES[sample].bytes, note });
    for (const tag of tags) this.p.events.push({ id, op: "tag", at, by, tag });
    return id;
  }

  /** The next version of an asset. */
  version(id: string, sample: SampleName, by: string, minutesAgo: number, note?: string): void {
    const v = this.p.events.filter((e) => e.id === id && (e.op === "add" || e.op === "version")).length + 1;
    const hash = newHash(this.r);
    this.p.samples.set(hash, sample);
    this.p.events.push({ id, op: "version", at: iso(minutesAgo), by, v, hash, size: SAMPLES[sample].bytes, from: "disk", note });
  }

  event(e: Omit<MockEvent, "at"> & { minutesAgo: number }): void {
    const { minutesAgo, ...rest } = e;
    this.p.events.push({ ...rest, at: iso(minutesAgo) });
  }

  /** A scene; `fileMinutesAgo` when its file was written after its last change (or it has none). */
  scene(name: string, text: string, log: LogEntry[] = [], fileMinutesAgo?: number): void {
    this.p.scenes.set(name, { name, file: `scenes/${name}.scene.json`, text, log, version: 0, ...(fileMinutesAgo !== undefined && { fileAt: iso(fileMinutesAgo) }) });
  }

  /** A model's own lighting. */
  lighting(id: string, setup: Record<string, unknown>) {
    (this.p.lighting ??= new Map()).set(id, setup);
  }

  done(): MockProject {
    // stable: events written together stay in their order
    this.p.events = this.p.events.map((e, i) => [e, i] as const).sort(([a, i], [b, j]) => a.at.localeCompare(b.at) || i - j).map(([e]) => e);
    this.p.project.scenes = [...this.p.scenes.keys()].sort();
    this.p.folded = undefined;
    return this.p;
  }
}

const entry = (who: "agent" | "julia", minutesAgo: number, path: string, from: unknown, to: unknown): LogEntry => ({ path, from, to, who, at: iso(minutesAgo) });
/** A line of one save (version `v`), with what that save says. */
const saved = (v: number, who: Who, minutesAgo: number, path: string, from: unknown, to: unknown, said: Partial<LogEntry> = {}): LogEntry => ({ path, from, to, who, at: iso(minutesAgo), v, ...said });

// ---------- furniture-studio: converged ----------

/** The furniture studio's assets by name, for the threads and the director. */
export const STUDIO: Record<string, string> = {};

function furnitureStudio(): MockProject {
  const s = new Story("furniture-studio", { addedMinutesAgo: 60 * 24 * 9, seed: 11 });
  const chair = (STUDIO.chair = s.add("models/chair.glb", "chair-v1", agent("coder"), 2890, "imported: a stool, no back", ["furniture", "seating"]));
  s.version(chair, "chair-v2", JULIA, 1460, "a back with two rails, rust felt");
  s.version(chair, "chair", agent("design"), 12, "one wide rail, bevelled seat, teal felt");
  s.event({ id: chair, op: "tag", by: JULIA, tag: "hero", minutesAgo: 11 });

  const lamp = (STUDIO.lamp = s.add("models/desk-lamp.glb", "lamp", agent("design"), 2400, "the arm and the shade", ["lighting"]));
  s.version(lamp, "lamp", agent("coder"), 600, "shade tipped 8° lower");
  s.version(lamp, "lamp", agent("design"), 38, "brass for the stem");
  // its own lighting (`geumul lighting`): warm, low and from the side, no rim
  s.lighting(lamp, {
    lights: { key: { type: "directional", color: "#ffd9a8", intensity: 3.5, direction: [-1, -0.45, -0.2], shadow: true } },
    environment: { hdri: "studio", intensity: 0.35, rotate: 0 },
    look: { toneMapping: "pbr-neutral", exposure: 0.3 },
  });

  const vase = (STUDIO.vase = s.add("models/vase.glb", "vase", JULIA, 4100, "imported from the scan", ["ceramics"]));
  s.version(vase, "vase", agent("research"), 3900, "halved the triangles");
  s.version(vase, "vase", agent("design"), 3000, "glaze: celadon");
  s.version(vase, "vase", JULIA, 95, "lip a little thinner");

  const crate = (STUDIO.crate = s.add("models/storage-crate.glb", "crate", agent("coder"), 5000, "first pass", ["storage"]));
  s.version(crate, "crate", agent("coder"), 4990, "fixed the normals");
  s.event({ id: crate, op: "rename", by: JULIA, path: "models/crate.glb", was: "models/storage-crate.glb", minutesAgo: 4000 });

  const stool = s.add("models/bar-stool.glb", "chair-v1", agent("design"), 7000, "a stool, from the chair's first pass", ["seating"]);
  s.event({ id: stool, op: "remove", by: JULIA, minutesAgo: 6800 });

  const hero = (STUDIO.hero = s.add("renders/chair-hero.png", "chair-v1-render", agent("coder"), 2880, "the stool, for the catalogue", ["render", "catalogue"]));
  s.version(hero, "chair-render", agent("coder"), 10, "v3 of the chair, the showroom camera");
  s.add("renders/desk-lamp.png", "lamp-render", agent("coder"), 36, "the lamp at v3", ["render"]);
  s.add("renders/vase.png", "vase-render", agent("coder"), 90, undefined, ["render"]);

  s.scene(
    "showroom",
    `// The showroom: the chair, the lamp and the vase on a felt floor.
{
  "geumul": 1,
  "units": "cm",
  "objects": {
    "chair": { "source": "models/chair.glb", "at": [0, 0, 0], "rotate": [0, 20, 0] },
    "lamp": { "source": "models/desk-lamp.glb", "at": [55, 0, -20] },
    "vase": { "source": "models/vase.glb", "at": [-50, 0, 10] },
    "floor": { "build": { "primitive": "plane", "size": [300, 200] }, "material": "felt" }
  },
  "materials": {
    "felt": { "baseColor": "#d9d2c5", "roughness": 0.95 }
  },
  "lights": {
    "key": { "type": "directional", "intensity": 3, "direction": [-0.5, -1, -0.4], "shadow": true },
    "warm": { "type": "point", "color": "#ffd9a8", "intensity": 40, "at": [55, 60, -20] }
  },
  "environment": { "hdri": "studio", "intensity": 0.8 },
  "camera": { "view": [28, 14], "fit": 0.8, "fov": 30, "size": [1600, 1000] },
  "shots": {
    "turntable": {
      "duration": 6,
      "fps": 24,
      "markers": [{ "t": 3, "label": "front on" }],
      "tracks": {
        "camera.at": [{ "t": 0, "value": [220, 120, 220] }, { "t": 3, "value": [0, 110, 300] }, { "t": 6, "value": [-220, 120, 220] }],
        "camera.target": [{ "t": 0, "value": [0, 45, 0] }],
        "camera.fov": [{ "t": 0, "value": 30 }],
        "lights.warm.intensity": [{ "t": 0, "value": 40 }, { "t": 6, "value": 90 }]
      }
    }
  }
}
`,
    [
      // v1 is the file before Geumul's first change; then seven saves: two agents and Julia, an edit
      // outside Geumul, a restore, one made in a thread
      saved(2, "agent:design", 1500, "objects.lamp.at", [60, 0, -20], [55, 0, -20], { note: "Lamp and vase either side of the chair" }),
      saved(2, "agent:design", 1500, "objects.vase.at", [-40, 0, 10], [-50, 0, 10], { note: "Lamp and vase either side of the chair" }),
      saved(3, "julia", 900, "lights.warm.intensity", 60, 40),
      saved(4, "agent:coder", 300, "materials.felt.baseColor", "#c9c2b5", "#e0d8ca", { note: "Lighter felt" }),
      saved(5, "julia", 200, "environment.intensity", 1, 0.8, { via: "disk" }),
      saved(6, "julia", 120, "materials.felt.baseColor", "#e0d8ca", "#c9c2b5", { restored: "v3" }),
      saved(7, "agent:coder", 60, "materials.felt.baseColor", "#c9c2b5", "#d9d2c5", { note: "The stool's felt", thread: { room: "furniture-kit", task: "t_felt" } }),
      saved(8, "julia", 14, "objects.chair.rotate", [0, 0, 0], [0, 20, 0]),
    ],
  );
  s.scene(
    "chair-hero",
    `// The catalogue shot of the chair: a set camera, a warm key.
{
  "geumul": 1,
  "units": "cm",
  "objects": {
    "chair": { "source": "models/chair.glb", "rotate": [0, 35, 0] },
    "floor": { "build": { "primitive": "plane", "size": [200, 200] }, "material": "paper" }
  },
  "materials": { "paper": { "baseColor": "#f1ede6", "roughness": 1 } },
  "lights": {
    "key": { "type": "spot", "color": "#ffe8cc", "intensity": 80, "at": [80, 140, 90], "target": "chair", "angle": 28, "shadow": true }
  },
  "environment": { "hdri": "studio", "intensity": 0.5 },
  "camera": { "view": [35, 12], "fit": 0.7, "fov": 28, "size": [1600, 1600], "background": "#f1ede6" }
}
`,
    [entry("agent", 10, "camera.view", [30, 10], [35, 12])],
  );
  // a scene just made (an agent wrote the file), with no changes yet
  s.scene(
    "side-table",
    `{
  "geumul": 1,
  "units": "cm",
  "objects": {
    "top": { "build": { "primitive": "cylinder", "radius": 25, "height": 3 }, "at": [0, 55, 0], "material": "oak" },
    "leg": { "build": { "primitive": "cylinder", "radius": 2.5, "height": 54 }, "at": [0, 27, 0], "material": "oak" }
  },
  "materials": { "oak": { "baseColor": "#b8875a", "roughness": 0.6 } },
  "lights": { "key": { "type": "directional", "intensity": 3 } },
  "environment": { "hdri": "studio" }
}
`,
    [],
    2,
  );
  return s.done();
}

// ---------- pendant-lamp: in progress ----------

export const PENDANT: { id?: string; story?: Story } = {};

function pendantLamp(): MockProject {
  const s = new Story("pendant-lamp", { addedMinutesAgo: 45, seed: 23 });
  const id = (PENDANT.id = s.add("models/pendant.glb", "lamp", agent("design"), 40, "blocked out: a cone shade on a cord", ["lighting", "wip"]));
  s.version(id, "lamp", agent("design"), 26, "rounder shade, 30 cm across");
  s.version(id, "lamp", agent("design"), 9, "brass cap, cord 1.2 m");
  s.scene(
    "pendant",
    `// The pendant over a table, for the in-progress story.
{
  "geumul": 1,
  "units": "cm",
  "objects": {
    "pendant": { "source": "models/pendant.glb", "at": [0, 120, 0] },
    "table": { "build": { "primitive": "box", "size": [120, 4, 70] }, "at": [0, 72, 0], "material": "oak" }
  },
  "materials": { "oak": { "baseColor": "#b48a5a", "roughness": 0.6 } },
  "lights": { "bulb": { "type": "point", "color": "#ffd9a8", "intensity": 30, "at": [0, 112, 0] } },
  "environment": { "hdri": "studio", "intensity": 0.6 },
  "camera": { "view": [20, 10], "fit": 0.8, "fov": 35 }
}
`,
    [entry("agent", 20, "lights.bulb.intensity", 50, 30), entry("agent", 8, "objects.pendant.at", [0, 130, 0], [0, 120, 0])],
    3, // and then written on disk, not through geumul
  );
  PENDANT.story = s;
  return s.done();
}

/** What @design does next in pendant-lamp, one step every few seconds (director.ts). */
export const PENDANT_SCRIPT: { note: string; sample: SampleName; scene?: { path: string; from: unknown; to: unknown }; render?: string }[] = [
  { note: "shade split into two shells", sample: "lamp" },
  { note: "opal glass inside the shade", sample: "lamp", scene: { path: "lights.bulb.intensity", from: 30, to: 24 } },
  { note: "bevelled the rim", sample: "lamp" },
  { note: "a canopy for the ceiling", sample: "lamp", render: "renders/pendant.png" },
  { note: "cord 1 m, so it clears the table", sample: "lamp", scene: { path: "objects.pendant.at", from: [0, 120, 0], to: [0, 128, 0] } },
  { note: "halved the triangles", sample: "lamp" },
  { note: "UVs for the brass", sample: "lamp" },
  { note: "the finish Julia asked for: brushed, not polished", sample: "lamp", render: "renders/pendant.png" },
];

// ---------- showcase: the sculpted samples ----------

/** The showcase's assets by sample name, for its room. */
export const SHOWCASE: Partial<Record<SampleName, string>> = {};

/**
 * The samples made with `geumul make` from their sculta scripts (assets/samples/),
 * added these last hours, each with a render, and two scenes of them: a garden
 * (the studio's screenshot) and a desk.
 */
function showcase(): MockProject {
  const s = new Story("showcase", { addedMinutesAgo: 60 * 6, seed: 41 });
  const makers = ["design", "coder", "research", "lead"] as const;
  for (const [i, name] of SCULPTED.entries()) {
    const by = agent(makers[i % makers.length]);
    // older than the pendant lamp's latest, so with nothing open the thread panel keeps to furniture-kit
    // whichever project's assets come in first
    const at = 16 + i * 7;
    const id = (SHOWCASE[name] = s.add(`models/${name}.glb`, name, by, at + 30, `made from ${name}.sculta`, SCULPTED_TAGS[name]));
    s.version(id, name, by, at, "edited the script and made it again");
    s.add(`renders/${name}.png`, `${name}-render`, by, at - 1, undefined, ["render"]);
  }
  s.scene(
    "garden",
    `// The garden: the pavilion, the knot sculpture on its plinth, sunflowers along the path.
{
  "geumul": 1,
  "units": "m",
  "objects": {
    "pavilion": { "source": "models/pavilion.glb", "at": [0, 0, -2] },
    "knot": { "source": "models/knot-sculpture.glb", "at": [-0.6, 0, 4.6], "rotate": [0, 30, 0] },
    "sunflower": { "source": "models/sunflower.glb", "at": [3.3, 0, 2.6] },
    "sunflower-2": { "source": "models/sunflower.glb", "at": [4.2, 0, 1.4], "rotate": [0, 70, 0], "scale": 0.9 },
    "sunflower-3": { "source": "models/sunflower.glb", "at": [2.5, 0, 3.8], "rotate": [0, 140, 0], "scale": 0.82 },
    "lawn": { "build": { "primitive": "plane", "size": [13, 11] }, "at": [0, 0, 0.5], "material": "lawn" }
  },
  "materials": { "lawn": { "baseColor": "#5f7044", "roughness": 0.95 } },
  "lights": {
    "sun": { "type": "directional", "color": "#fff1dc", "intensity": 3.2, "direction": [-0.6, -1, -0.5], "shadow": true }
  },
  "environment": { "hdri": "studio", "intensity": 0.9 },
  "camera": { "view": [30, 12], "fit": 0.85, "fov": 32, "size": [1600, 1000] }
}
`,
    [
      saved(2, "agent:design", 40, "objects.knot.at", [-1.2, 0, 3.2], [-0.6, 0, 4.6], { note: "The knot beside the steps" }),
      saved(3, "julia", 25, "objects.sunflower-3.scale", 1, 0.82),
      saved(4, "agent:design", 12, "lights.sun.color", "#ffffff", "#fff1dc", { note: "A warmer afternoon sun" }),
    ],
  );
  s.scene(
    "desk",
    `// The desk: the espresso machine and the DNA model on walnut.
{
  "geumul": 1,
  "units": "m",
  "objects": {
    "espresso": { "source": "models/espresso-machine.glb", "at": [-0.25, 0.75, 0] },
    "dna": { "source": "models/dna-helix.glb", "at": [0.3, 0.75, 0.05], "rotate": [0, 25, 0] },
    "desk": { "build": { "primitive": "box", "size": [1.4, 0.04, 0.7] }, "at": [0, 0.73, 0], "material": "walnut" }
  },
  "materials": { "walnut": { "baseColor": "#6b4a32", "roughness": 0.55 } },
  "lights": { "key": { "type": "directional", "intensity": 3, "direction": [-0.4, -1, -0.6], "shadow": true } },
  "environment": { "hdri": "studio", "intensity": 0.7 },
  "camera": { "view": [25, 15], "fit": 0.8, "fov": 30 }
}
`,
    [],
    20,
  );
  return s.done();
}

// ---------- scratch: empty ----------

function scratch(): MockProject {
  return new Story("scratch", { addedMinutesAgo: 1, seed: 31 }).done();
}

// ---------- the busy machine: 100 projects, ~2,400 assets ----------

const FIRST = ["oak", "ash", "harbor", "north", "atlas", "cedar", "lumen", "delta", "pine", "kiln", "slate", "maple", "orbit", "quarry", "fjord", "linen", "copper", "tidal", "ember", "birch"];
const SECOND = ["studio", "showroom", "kit", "props", "scans", "lookdev", "set", "catalog", "rig", "lab", "archive", "proto", "gallery", "mockups", "assets", "shots", "sim", "yard", "works", "line"];
const ADJ = ["oak", "ash", "walnut", "steel", "brass", "worn", "lowpoly", "hero", "proxy", "rustic", "modern", "nordic", "industrial", "tall", "small", "round", "square", "folding", "stacked", "cracked"];
const NOUNS: Record<(typeof MODELS)[number] | (typeof ANIMATED)[number], string[]> = {
  chair: ["chair", "stool", "bench", "armchair"],
  lamp: ["lamp", "sconce", "pendant", "floor-lamp"],
  vase: ["vase", "bottle", "urn", "jar"],
  gear: ["gear", "sprocket", "flange", "pulley"],
  crate: ["crate", "box", "pallet", "bin"],
  rock: ["rock", "boulder", "pebble", "cliff-chunk"],
  ...SCULPTED_NAMES,
  "robot-arm": ["robot-arm", "manipulator", "gantry", "picker"],
  ball: ["ball", "mascot", "blob", "bouncer"],
};
const TAGS: Record<string, string[]> = {
  chair: ["furniture"], lamp: ["lighting"], vase: ["ceramics"], gear: ["mechanical"], crate: ["props"], rock: ["nature", "scan"], ...SCULPTED_TAGS,
  "robot-arm": ["rig", "mechanical"], ball: ["toy", "props"],
};
const EXTRA_TAGS = ["lod0", "lod1", "needs-review", "approved", "pbr", "baked", "draft", "photoscan", "kitbash"];
const NOTES = [
  "first pass", "bevelled the edges", "fixed the normals", "halved the triangles", "UVs unwrapped", "scale to metres",
  "new material", "rotated to +Y up", "merged the meshes", "LOD for the far view", "cleaned up stray vertices", "lighter wood",
];
const OTHER_FORMATS = ["fbx", "obj", "usdz", "stl"] as const;
const RENDER_OF: Partial<Record<SampleName, SampleName>> = {
  chair: "chair-render", lamp: "lamp-render", vase: "vase-render", "robot-arm": "arm-render",
  ...Object.fromEntries(SCULPTED.map((n) => [n, `${n}-render`])),
};

/** The 100 project names, two words each, none twice. */
function loadNames(): string[] {
  const r = rng(101);
  const names = new Set<string>();
  while (names.size < 100) names.add(`${pick(r, FIRST)}-${pick(r, SECOND)}`);
  return [...names];
}

export const LOAD_PROJECTS = loadNames();

function busyProject(slug: string, i: number): MockProject {
  const r = rng(1000 + i);
  // most were added weeks ago; two folders have since gone
  const s = new Story(slug, { addedMinutesAgo: 60 * 24 * (5 + Math.floor(r() * 60)), seed: 5000 + i, missing: i === 17 || i === 63 });
  // ~24 assets a project, unevenly: a few have a hundred, some only two
  const count = Math.max(1, Math.round(2 + r() ** 3.6 * 95));
  const span = 60 * 24 * 30; // a month of work
  for (let k = 0; k < count; k++) {
    const animated = r() < 0.12;
    const base = animated ? pick(r, ANIMATED) : pick(r, MODELS);
    const noun = pick(r, NOUNS[base]);
    const adj = pick(r, ADJ);
    const f = r();
    // a render is of a model there's a render of; the rest stay models
    const format = f < 0.72 || animated ? "glb" : f < 0.86 ? (RENDER_OF[base] ? "png" : "glb") : pick(r, OTHER_FORMATS);
    const name = `${adj}-${noun}-${(k + 1).toString(36).padStart(2, "0")}`;
    const path = format === "png" ? `renders/${name}.png` : `${animated ? "anim" : `models/${base}`}/${name}.${format}`;
    const sample: SampleName = format === "png" ? RENDER_OF[base]! : base;
    // most have a few versions; about one in six has dozens, up to 100
    const n = r() < 0.17 ? 20 + Math.floor(r() * 81) : 1 + Math.floor(r() ** 2 * 8);
    const newest = 5 + Math.floor(r() ** 1.6 * span);
    const who = () => (r() < 0.65 ? agent(pick(r, AGENTS)) : JULIA);
    // versions come in sessions: one author, a run a few minutes apart, then a
    // pause (the project home merges a session into one card)
    const when: { at: number; by: string }[] = [];
    for (let at = newest; when.length < n; ) {
      const by = who();
      const run = 1 + Math.floor(r() ** 1.5 * 6);
      for (let j = 0; j < run && when.length < n; j++) {
        when.unshift({ at, by });
        at += 2 + Math.floor(r() * 14);
      }
      at += n > 12 ? 60 + r() * 300 : 300 + r() * 3000;
    }
    const tags = [...(format === "png" ? ["render"] : TAGS[base]), ...(r() < 0.4 ? [pick(r, EXTRA_TAGS)] : [])];
    const id = s.add(path, sample, when[0].by, when[0].at, "imported", tags);
    for (let v = 2; v <= n; v++) s.version(id, sample, when[v - 1].by, when[v - 1].at, r() < 0.15 ? undefined : pick(r, NOTES));
    // a little of everything else the log records
    const x = r();
    if (x < 0.03) s.event({ id, op: "remove", by: who(), minutesAgo: Math.max(1, newest - 10) });
    else if (x < 0.06) s.event({ id, op: "move", by: who(), path: `archive/${name}.${format}`, was: path, minutesAgo: Math.max(1, newest - 5) });
    else if (x < 0.1) s.event({ id, op: "tag", by: JULIA, tag: "approved", minutesAgo: Math.max(1, newest - 3) });
  }
  const p = s.done();
  // some working files differ from their head, and a few versions' bytes are on another machine
  for (const a of fold(p).values()) {
    const y = r();
    if (y < 0.03) p.disk.set(a.asset.id, "changed");
    else if (y < 0.04) p.disk.set(a.asset.id, "missing");
    if (r() < 0.03) for (const v of a.versions.slice(0, -1)) p.absent.add(v.hash);
  }
  // a fifth have a look-dev scene of their first two models
  const models = [...fold(p).values()].filter((a) => !a.asset.removed && a.asset.path.endsWith(".glb")).slice(0, 2);
  if (r() < 0.2 && models.length) {
    const objects = models.map((a, k) => `    "${a.asset.path.split("/").pop()!.replace(/\.glb$/, "")}": { "source": "${a.asset.path}", "at": [${k * 80 - 40}, 0, 0] }`).join(",\n");
    s.scene("lookdev", `{\n  "geumul": 1,\n  "units": "cm",\n  "objects": {\n${objects}\n  },\n  "lights": { "key": { "type": "directional", "intensity": 3 } },\n  "environment": { "hdri": "studio" }\n}\n`);
    p.project.scenes = ["lookdev"];
  }
  return p;
}

// ---------- every project ----------

export interface MockWorld {
  projects: Map<string, MockProject>;
}

/**
 * The mock's whole world, made fresh: the four stories, then the busy machine.
 * `fresh` is a first launch instead: no project at all (GEUMUL_UI_MOCK_WORLD=fresh).
 */
export function makeWorld(kind: "stories" | "fresh" = "stories"): MockWorld {
  const list = kind === "fresh" ? [] : [furnitureStudio(), pendantLamp(), scratch(), showcase(), ...LOAD_PROJECTS.map(busyProject)];
  // their Mycelium rooms (web/src/mocks/mycelium.ts): the furniture studio's talk is in furniture-kit
  for (const p of list) if (p.project.slug === "furniture-studio" || p.project.slug === "pendant-lamp") p.project.room = "furniture-kit";
  for (const p of list) if (p.project.slug === "showcase") p.project.room = "showcase";
  return { projects: new Map(list.map((p) => [p.project.slug, p])) };
}

// ---------- projects added from the app ----------

const slugify = (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "project";

/** Puts a project on the list for a folder, as geumul-cli's home.py does: the same folder answers its entry again. */
export function addFolder(world: MockWorld, path: string, fill?: (s: Story) => void): MockProject {
  const known = [...world.projects.values()].find((p) => p.project.path === path);
  if (known) return known;
  const name = path.split("/").filter(Boolean).pop() ?? "project";
  let slug = slugify(name);
  for (let n = 2; world.projects.has(slug); n++) slug = `${slugify(name)}-${n}`;
  const s = new Story(slug, { name, addedMinutesAgo: 0, seed: world.projects.size + 7 });
  s.p.project.path = path;
  fill?.(s);
  const p = s.done();
  world.projects.set(slug, p);
  return p;
}

/** What the folder picker picks in the mock: a folder on the desktop with a chair in it. */
export const PICKED = "/home/julia/Desktop/chair";

export function pickedFolder(world: MockWorld): MockProject {
  return addFolder(world, PICKED, (s) => s.add("chair.glb", "chair", JULIA, 60 * 24 * 3));
}

/** geumul's example project, as POST /api/projects/example copies it: the files are the Python package's own. */
function exampleDir(): string {
  // from the checkout's top, wherever the mock runs from (the dev server, a test)
  for (let d = process.cwd(); ; d = dirname(d)) {
    const here = join(d, "geumul-cli", "src", "geumul", "example");
    if (existsSync(here)) return here;
    if (dirname(d) === d) throw new Error("no geumul-cli/src/geumul/example above the working folder");
  }
}
export const EXAMPLE = "/home/julia/geumul-example";

export function exampleFolder(world: MockWorld): MockProject {
  const known = [...world.projects.values()].find((p) => p.project.path === EXAMPLE && !p.project.missing);
  if (known) return known;
  let path = EXAMPLE;
  for (let n = 2; [...world.projects.values()].some((p) => p.project.path === path); n++) path = `${EXAMPLE}-${n}`;
  return addFolder(world, path, (s) => s.scene("example", readFileSync(join(exampleDir(), "scenes", "example.scene.json"), "utf8")));
}

/** The projects as GET /api/projects lists them: in the order they were registered (geumul-cli's home.py). */
export function projectList(world: MockWorld): Project[] {
  return [...world.projects.values()].map(listed).sort((a, b) => a.addedAt.localeCompare(b.addedAt));
}

/** A project as the server sends it (geumul-cli's project_item): with its scenes' files, when each was last edited, and shots. */
export function listed(p: MockProject): Project {
  return { ...p.project, sceneFiles: Object.fromEntries([...p.scenes.values()].map((s) => [s.name, s.file])), shots: shotsOf(p), edited: editedOf(p) };
}

/** When each scene was last edited, as geumul-cli's project_item lists it. */
function editedOf(p: MockProject): Project["edited"] {
  const out: Project["edited"] = {};
  for (const s of p.scenes.values()) {
    const e = sceneEdited(s, p.project.addedAt);
    out[s.name] = e.who ? { at: e.at, who: e.who } : { at: e.at };
  }
  return out;
}

/** Each scene's shots, as geumul-cli's project_item lists them: names and lengths, for scenes that have any. */
function shotsOf(p: MockProject): Project["shots"] {
  const out: Project["shots"] = {};
  for (const s of p.scenes.values()) {
    if (!s.text.includes('"shots"')) continue;
    const shots = (readScene(s.text).raw as { shots?: Record<string, { duration?: unknown }> } | undefined)?.shots;
    const listed = Object.entries(shots ?? {})
      .filter(([name, v]) => /^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(name) && typeof v?.duration === "number")
      .map(([name, v]) => ({ name, duration: v.duration as number }));
    if (listed.length) out[s.name] = listed;
  }
  return out;
}

export type { MockScene };
