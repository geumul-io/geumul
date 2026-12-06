// Mock data for the viewer-first shell, shaped like the store it stands in for:
// `.geumul/assets.jsonl`, one line per asset whose versions point at content
// in `.geumul/objects/<hash>`. A few assets are real files: six sample GLBs
// made in Blender (web/public/mock/models), three chair versions, and the
// logo from any registered project. The other ~2,400 are generated
// deterministically around those, so the Library has a scale to show.
// Nothing here is read from disk yet.

import { useMemo } from "react";
import { useProjects } from "@/lib/projects";

export interface Version {
  v: number;
  hash: string;
  /** "julia", or an agent's handle. */
  by: string;
  agent: boolean;
  note: string;
  /** Minutes ago. */
  at: number;
  src: string;
  bytes: number;
  triangles: number;
}

export interface Asset {
  id: string;
  name: string;
  path: string;
  project: string;
  format: Format;
  tags: string[];
  versions: Version[];
  /** Undefined while the thumbnail is still rendering. */
  thumb?: string;
  /** Mycelium messages that mention it. */
  threads: number;
  to: string;
  /** Its animation clips, if it's animated. */
  clips?: Clip[];
  /** A looping strip of its first clip, for the card's hover: one row of frames. */
  strip?: { src: string; frames: number };
}

/** As the list API's stats give it: `clips: [{name, duration, channels}]`. */
export interface Clip {
  name: string;
  /** Seconds. */
  duration: number;
  /** Animated properties (glTF channels). */
  channels: number;
}

export const FORMATS = ["glb", "fbx", "obj", "usdz", "stl"] as const;
export type Format = (typeof FORMATS)[number];

export const latest = (a: Asset) => a.versions[a.versions.length - 1];

// ---------- the real files ----------

const BASES = {
  chair: { bytes: 42508, triangles: 592, nouns: ["chair", "stool", "bench", "armchair"], tags: ["furniture", "interior"] },
  lamp: { bytes: 43804, triangles: 632, nouns: ["lamp", "sconce", "pendant", "floor lamp"], tags: ["lighting", "interior"] },
  vase: { bytes: 25876, triangles: 1248, nouns: ["vase", "bottle", "urn", "jar"], tags: ["ceramics", "decor"] },
  gear: { bytes: 49936, triangles: 604, nouns: ["gear", "sprocket", "flange", "pulley"], tags: ["mechanical", "metal"] },
  crate: { bytes: 7584, triangles: 68, nouns: ["crate", "box", "pallet", "bin"], tags: ["props", "wood"] },
  rock: { bytes: 131840, triangles: 1280, nouns: ["rock", "boulder", "pebble", "cliff chunk"], tags: ["nature", "scan"] },
} as const;
type Base = keyof typeof BASES;

const model = (base: Base) => `/mock/models/${base}.glb`;
const thumb = (base: string) => `/mock/thumbs/${base}.png`;

const AGENTS = ["coder", "design", "lead", "research"];
const NOTES = [
  "first pass", "bevelled the edges", "fixed the normals", "halved the triangles", "UVs unwrapped", "scale to metres",
  "new material", "rotated to +Y up", "merged the meshes", "LOD for the far view", "cleaned up stray vertices", "lighter wood",
];

// a small seeded random, so the mock is the same on every load
function rng(seed: number) {
  let s = seed >>> 0;
  return () => (s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32;
}
const hash = (r: () => number) => Array.from({ length: 12 }, () => "0123456789abcdef"[Math.floor(r() * 16)]).join("");

function versions(r: () => number, n: number, src: string, bytes: number, triangles: number, newest: number): Version[] {
  return Array.from({ length: n }, (_, i) => {
    const agent = r() < 0.65;
    return {
      v: i + 1, hash: hash(r), agent,
      by: agent ? AGENTS[Math.floor(r() * AGENTS.length)] : "julia",
      note: i === 0 ? "imported" : NOTES[Math.floor(r() * NOTES.length)],
      at: newest + (n - 1 - i) * Math.round(60 + r() * 2000),
      src, bytes: Math.round(bytes * (0.8 + i * 0.1)), triangles: Math.round(triangles * (0.7 + i * 0.15)),
    };
  });
}

const mockTo = (id: string) => `/view/mock?asset=${encodeURIComponent(id)}`;

// The hand-made ones: real files, real stats.
const CHAIR: Asset = {
  id: "chair", name: "Chair", path: "models/chair.glb", project: "furniture-kit", format: "glb", tags: ["furniture", "interior", "hero"],
  thumb: thumb("chair"), threads: 4, to: mockTo("chair"),
  versions: [
    { v: 1, hash: "3f9a1c07be42", by: "coder", agent: true, note: "imported: a stool, no back", at: 2890, src: "/mock/models/chair-v1.glb", bytes: 14896, triangles: 188 },
    { v: 2, hash: "a71d0e5c9b18", by: "julia", agent: false, note: "a back with two rails, rust felt", at: 1460, src: "/mock/models/chair-v2.glb", bytes: 28616, triangles: 396 },
    { v: 3, hash: "c4e8b2f61a90", by: "design", agent: true, note: "one wide rail, bevelled seat, teal felt", at: 12, src: model("chair"), bytes: 42508, triangles: 592 },
  ],
};
const r0 = rng(7);
const hand = (id: Base, name: string, path: string, project: string, tags: string[], threads: number, n: number, newest: number): Asset => ({
  id, name, path, project, format: "glb", tags, thumb: thumb(id), threads, to: mockTo(id),
  versions: versions(r0, n, model(id), BASES[id].bytes, BASES[id].triangles, newest),
});
// Animated, and real: the robot arm lives in the geumul project itself
// (assets/robot-arm, made in Blender with three clips); the ball is a sample.
const ARM: Asset = {
  id: "robot-arm", name: "Robot arm", path: "assets/robot-arm/robot-arm.glb", project: "geumul", format: "glb", tags: ["rig", "mechanical", "hero"],
  thumb: thumb("robot-arm"), threads: 1, to: mockTo("robot-arm"), strip: { src: "/mock/thumbs/robot-arm.strip.png", frames: 24 },
  clips: [{ name: "Idle", duration: 4.04, channels: 18 }, { name: "Wave", duration: 2.04, channels: 18 }, { name: "Pick", duration: 4.71, channels: 18 }],
  versions: [
    { v: 1, hash: "07a3e91fd2b4", by: "design", agent: true, note: "the rig: turret, shoulder, elbow, gripper", at: 75, src: "/mock/models/robot-arm.glb", bytes: 93288, triangles: 900 },
    { v: 2, hash: "b85c2e40a1f7", by: "design", agent: true, note: "clips: Idle, Wave, Pick", at: 6, src: "/mock/models/robot-arm.glb", bytes: 93288, triangles: 900 },
  ],
};
const BALL: Asset = {
  id: "ball", name: "Bouncing ball", path: "anim/ball.glb", project: "game-props", format: "glb", tags: ["toy", "props"],
  thumb: thumb("ball"), threads: 0, to: mockTo("ball"), strip: { src: "/mock/thumbs/ball.strip.png", frames: 24 },
  clips: [{ name: "Bounce", duration: 1.29, channels: 2 }, { name: "Squash", duration: 1.04, channels: 1 }, { name: "Roll", duration: 2.04, channels: 2 }],
  versions: [{ v: 1, hash: "4d61b0c39ae2", by: "julia", agent: false, note: "imported", at: 140, src: "/mock/models/ball.glb", bytes: 29448, triangles: 960 }],
};

const HAND: Asset[] = [
  ARM,
  BALL,
  CHAIR,
  hand("lamp", "Desk lamp", "models/lamp.glb", "furniture-kit", ["lighting", "interior"], 1, 2, 38),
  hand("vase", "Vase", "models/vase.glb", "furniture-kit", ["ceramics", "decor"], 0, 4, 95),
  hand("gear", "Gear", "parts/gear.glb", "factory-sim", ["mechanical", "metal"], 2, 1, 180),
  hand("crate", "Crate", "props/crate.glb", "factory-sim", ["props", "wood"], 0, 2, 300),
  hand("rock", "Rock", "scans/rock.glb", "terrain", ["nature", "scan"], 0, 1, 1440),
];

// ---------- the generated many ----------

const PROJECTS = ["furniture-kit", "factory-sim", "terrain", "showroom", "game-props", "arch-viz", "museum-scans", "product-shots"];
const ADJ = ["oak", "ash", "walnut", "steel", "brass", "worn", "lowpoly", "hero", "proxy", "rustic", "modern", "nordic", "industrial", "tall", "small", "round", "square", "folding", "stacked", "cracked"];
const EXTRA_TAGS = ["lod0", "lod1", "needs-review", "approved", "pbr", "baked", "draft", "photoscan", "kitbash"];
const FORMAT_WEIGHTS: [Format, number][] = [["glb", 0.55], ["fbx", 0.17], ["obj", 0.13], ["usdz", 0.09], ["stl", 0.06]];

function generate(count: number): Asset[] {
  const r = rng(42);
  const bases = Object.keys(BASES) as Base[];
  const out: Asset[] = [];
  for (let i = 0; i < count; i++) {
    const base = bases[Math.floor(r() * bases.length)];
    const b = BASES[base];
    const noun = b.nouns[Math.floor(r() * b.nouns.length)];
    const adj = ADJ[Math.floor(r() * ADJ.length)];
    const project = PROJECTS[Math.floor(r() * PROJECTS.length)];
    let f = r(), format: Format = "glb";
    for (const [fmt, w] of FORMAT_WEIGHTS) if ((f -= w) < 0) { format = fmt; break; }
    const id = `${adj}-${noun.replace(/ /g, "-")}-${(i + 1).toString(36).padStart(3, "0")}`;
    const scale = 0.2 + r() ** 2 * 60; // most small, a few huge
    const n = 1 + Math.floor(r() ** 2 * 6);
    const tags = [...b.tags, ...(r() < 0.5 ? [EXTRA_TAGS[Math.floor(r() * EXTRA_TAGS.length)]] : [])];
    out.push({
      id, name: `${adj[0].toUpperCase()}${adj.slice(1)} ${noun}`, path: `assets/${base}/${id}.${format}`, project, format, tags,
      thumb: r() < 0.06 ? undefined : thumb(base),
      threads: r() < 0.12 ? 1 + Math.floor(r() * 5) : 0,
      to: mockTo(id),
      versions: versions(r, n, model(base), b.bytes * scale, b.triangles * scale, 20 + Math.floor(r() * 60 * 24 * 40)),
    });
  }
  return out;
}

// ~15% of the generated ones are animated: rigs and bouncing things, which
// have real sample files to show. A random of their own, so every other
// generated asset stays as it was.
const ANIMATED = {
  arm: { nouns: ["robot arm", "arm", "manipulator", "gantry"], tags: ["rig", "mechanical"], clips: ["Idle", "Wave", "Pick", "Place", "Reach", "Home", "Weld", "Sort", "Inspect"], bytes: 93288, triangles: 900 },
  ball: { nouns: ["ball", "bouncy ball", "blob", "mascot"], tags: ["toy", "props"], clips: ["Bounce", "Squash", "Roll", "Hop", "Walk", "Idle", "Jump", "Spin"], bytes: 29448, triangles: 960 },
} as const;

function animate(assets: Asset[]): Asset[] {
  return assets.map((a, i) => {
    const r = rng(9000 + i);
    if (a.format === "obj" || a.format === "stl" || r() > 0.19) return a;
    const kind = r() < 0.6 ? "arm" : "ball";
    const k = ANIMATED[kind];
    const noun = k.nouns[Math.floor(r() * k.nouns.length)];
    const adj = a.name.split(" ")[0];
    const x = r(), n = x < 0.4 ? 1 : x < 0.85 ? 2 + Math.floor(r() * 4) : 6 + Math.floor(r() * 3);
    const pool = [...k.clips].sort(() => r() - 0.5).slice(0, n);
    const scale = latest(a).bytes / 40000;
    return {
      ...a, name: `${adj} ${noun}`, tags: [...k.tags, ...a.tags.filter((t) => !Object.values(BASES).some((b) => (b.tags as readonly string[]).includes(t)))],
      path: a.path.replace(/assets\/\w+\/[^.]+/, `anim/${kind}/${a.id}`),
      thumb: a.thumb && thumb(kind === "arm" ? "robot-arm" : "ball"),
      strip: { src: `/mock/thumbs/${kind === "arm" ? "robot-arm" : "ball"}.strip.png`, frames: 24 },
      clips: pool.map((name) => ({ name, duration: Math.round((0.8 + r() * 5) * 100) / 100, channels: kind === "arm" ? 18 : 1 + Math.floor(r() * 3) })),
      versions: a.versions.map((v) => ({ ...v, src: model(kind === "arm" ? "robot-arm" as Base : "ball" as Base), bytes: Math.round(k.bytes * scale), triangles: Math.round(k.triangles * scale) })),
    };
  });
}

const GENERATED = animate(generate(2400));
export const LOGO_PATH = "assets/logo/geumul-logo.glb";

/** Every asset, newest first: the logo if a project has it, the hand-made ones, and the generated many. */
export function useAssets(): Asset[] {
  const { projects } = useProjects();
  return useMemo(() => {
    const p = projects?.find((p) => p.scenes.includes("logo"));
    const src = p ? `/api/projects/${encodeURIComponent(p.slug)}/files/${LOGO_PATH}` : "";
    const logo: Asset[] = p
      ? [{
          id: "geumul-logo", name: "geumul logo", path: LOGO_PATH, project: p.name, format: "glb", tags: ["brand", "hero"],
          thumb: thumb("geumul-logo"), threads: 3, to: `/view/${encodeURIComponent(p.slug)}?file=${LOGO_PATH}`,
          versions: [
            { v: 1, hash: "5b0e7d2a91c3", by: "design", agent: true, note: "그 as cloth, 물 as a wireframe", at: 1500, src, bytes: 171000, triangles: 17840 },
            { v: 2, hash: "e2c94f10a7b6", by: "julia", agent: false, note: "the cloth runs into itself, fix the overlap", at: 300, src, bytes: 186000, triangles: 19196 },
            { v: 3, hash: "9d1f3a6ce804", by: "design", agent: true, note: "layer gap 0.2, seams flat", at: 4, src, bytes: 191308, triangles: 19196 },
          ],
        }]
      : [];
    return [...logo, ...HAND, ...GENERATED].sort((a, b) => latest(a).at - latest(b).at);
  }, [projects]);
}

export function findAsset(assets: Asset[], project: string, file?: string, id?: string): Asset | undefined {
  if (id) return assets.find((a) => a.id === id);
  return assets.find((a) => a.path === file && a.to.startsWith(`/view/${encodeURIComponent(project)}?`));
}

// ---------- threads: Mycelium messages that mention an asset ----------

export interface Thread {
  room: string;
  author: string;
  snippet: string;
  at: number;
  v: number;
}

/** Whether Mycelium is on this machine. Mock: yes, unless ?mycelium=off. */
export function useMycelium(): boolean {
  return new URLSearchParams(window.location.search).get("mycelium") !== "off";
}

export function threadsFor(a: Asset): Thread[] {
  if (!a.threads) return [];
  const n = latest(a).v, t = latest(a).at;
  const all: Thread[] = [
    { room: a.project, author: "design", snippet: `v${n} is up: ${latest(a).note}. geumul:${a.id}@v${n}`, at: t, v: n },
    { room: a.project, author: "julia", snippet: `the ${a.name.toLowerCase()} reads heavy from the front, can we thin it?`, at: t + 40, v: Math.max(1, n - 1) },
    { room: "geumul", author: "lead", snippet: `${a.id} is the Library's demo asset: it has real versions to compare`, at: Math.max(1, t - 3), v: n },
    { room: "showroom", author: "coder", snippet: `placed geumul:${a.id}@v1 in the showroom scene, still on v1 there`, at: t + 1400, v: 1 },
    { room: a.project, author: "research", snippet: `${latest(a).triangles.toLocaleString()} triangles at v${n}, fine for the web`, at: t + 5, v: n },
  ];
  return all.slice(0, Math.min(all.length, Math.max(3, a.threads))).sort((x, y) => x.at - y.at);
}

// ---------- formatting ----------

export function ago(minutes: number): string {
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  if (minutes < 1440) return `${Math.round(minutes / 60)} h ago`;
  return `${Math.round(minutes / 1440)} d ago`;
}

export function bytes(n: number): string {
  if (!n) return "—";
  return n < 1024 * 1024 ? `${Math.round(n / 1024)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`;
}
