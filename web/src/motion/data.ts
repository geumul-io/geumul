// Mock data for the Motion mode prototype: shot 01 of the geumul trailer,
// seeded from the motion spike (spikes/motion/graph.json on spike/motion,
// PR #9). Nothing here is read from a scene file yet. It is the shape such
// a timeline could take: any path `geumul set` can change, carrying keys.

export const SHOT = { id: "01", name: "push-in", duration: 8, fps: 24 };

/** Which scenes have shots. Mock: only the logo has one. */
export const hasShots = (scene: string) => scene === "logo";
export const PREVIEW = "/motion/trailer.mp4";

export type Ease = "smooth" | "in" | "out" | "linear" | "hold";
export interface Key {
  t: number;
  v: number | string;
  ease: Ease;
  thumb?: string;
}
export interface Track {
  path: string;
  label: string;
  unit?: string;
  keys: Key[];
  /** For a param of a graph node: the node's id and the param's name. */
  node?: string;
  param?: string;
}
export interface Owner {
  id: string;
  label: string;
  kind: "camera" | "object" | "node" | "light";
  tracks: Track[];
}

export const MARKERS = [
  { t: 0.8, label: "logo lands" },
  { t: 3.0, label: "agent edit" },
  { t: 6.2, label: "close on the change" },
];

// The camera's keys, as in the spike: where it is, where it looks, what it
// focuses on (metres, the display is 1.6 m wide, centred on the origin).
export const CAMERA_KEYS = [
  { t: 0.0, at: [-0.95, 0.16, 1.55], look: [0.08, 0.06, 0], focus: [0.18, 0.08, 0] },
  { t: 3.0, at: [-0.66, 0.02, 1.05], look: [0.06, -0.08, 0], focus: [0.16, 0.04, 0] },
  { t: 5.0, at: [-0.36, -0.2, 0.5], look: [0.04, -0.35, 0], focus: [0.02, -0.395, 0] },
  { t: 8.0, at: [-0.02, -0.36, 0.17], look: [0.075, -0.396, 0], focus: [0.08, -0.396, 0] },
] as const;

const dist = (a: readonly number[], b: readonly number[]) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const round = (x: number, n = 2) => Number(x.toFixed(n));

export const OWNERS: Owner[] = [
  {
    id: "camera", label: "Camera", kind: "camera",
    tracks: [
      { path: "camera.dolly", label: "dolly", unit: "m", keys: CAMERA_KEYS.map((k) => ({ t: k.t, v: round(dist(k.at, k.look)), ease: "smooth" as Ease })) },
      { path: "camera.truck", label: "truck", unit: "m", keys: CAMERA_KEYS.map((k) => ({ t: k.t, v: k.at[0], ease: "smooth" as Ease })) },
      { path: "camera.focus.distance", label: "focus distance", unit: "m", keys: CAMERA_KEYS.map((k) => ({ t: k.t, v: round(dist(k.at, k.focus)), ease: "smooth" as Ease })) },
      { path: "camera.focus.target", label: "focus target", keys: [{ t: 0, v: "logo", ease: "hold" }, { t: 3.4, v: "log line", ease: "hold" }] },
      { path: "camera.lens", label: "focal length", unit: "mm", keys: [{ t: 0, v: 50, ease: "smooth" }, { t: 8, v: 65, ease: "smooth" }] },
    ],
  },
  {
    id: "display", label: "display", kind: "object",
    tracks: [
      { path: "objects.display.source.frame", label: "frame", keys: [
        { t: 0, v: "before", ease: "hold", thumb: "/motion/before.jpg" },
        { t: 3.0, v: "after", ease: "hold", thumb: "/motion/after.jpg" },
      ] },
      { path: "objects.display.cursor", label: "cursor", keys: [{ t: 0, v: "off", ease: "hold" }, { t: 3.0, v: "blink", ease: "hold" }] },
    ],
  },
  {
    id: "coc", label: "Circle of confusion", kind: "node",
    tracks: [
      { path: "post.coc.aperture", node: "coc", param: "aperture", label: "aperture", keys: [
        { t: 0, v: 0.03, ease: "smooth" }, { t: 3.0, v: 0.016, ease: "smooth" }, { t: 6.2, v: 0.022, ease: "smooth" }, { t: 8, v: 0.034, ease: "smooth" }] },
    ],
  },
  {
    id: "bloom", label: "Bloom", kind: "node",
    tracks: [
      { path: "post.bloom.intensity", node: "bloom", param: "intensity", label: "intensity", keys: [
        { t: 0, v: 0.35, ease: "smooth" }, { t: 3.0, v: 0.95, ease: "out" }, { t: 3.8, v: 0.55, ease: "smooth" }] },
    ],
  },
  {
    id: "final", label: "Final", kind: "node",
    tracks: [
      { path: "post.final.exposure", node: "final", param: "exposure", label: "exposure", unit: "EV", keys: [
        { t: 0, v: -3, ease: "out" }, { t: 0.8, v: 0, ease: "smooth" }, { t: 7.4, v: 0, ease: "in" }, { t: 8, v: -0.8, ease: "in" }] },
      { path: "post.final.vignette", node: "final", param: "vignette", label: "vignette", keys: [{ t: 0, v: 0.2, ease: "smooth" }, { t: 8, v: 0.42, ease: "smooth" }] },
    ],
  },
  {
    id: "pool", label: "pool", kind: "light",
    tracks: [
      { path: "lights.pool.intensity", label: "intensity", keys: [{ t: 0, v: 0.6, ease: "smooth" }, { t: 3.0, v: 1.0, ease: "smooth" }, { t: 8, v: 0.8, ease: "smooth" }] },
    ],
  },
];

// The timeline's groups: what moves (Camera), what the display shows
// (Screen), and how it's graded (Look).
export const GROUPS = [
  { id: "camera", label: "Camera", owners: ["camera"] },
  { id: "screen", label: "Screen", owners: ["display"] },
  { id: "look", label: "Look", owners: ["coc", "bloom", "final", "pool"] },
] as const;
export type GroupId = (typeof GROUPS)[number]["id"];

// The pass graph, from the spike: the display material, then the post passes.
export interface GraphNode {
  id: string;
  type: string;
  dot: string;
  x: number;
  y: number;
  params: Record<string, number>;
}
export const NODES: GraphNode[] = [
  { id: "twin", type: "Twin frame", dot: "var(--yellow)", x: 0, y: 0, params: { "mip bias": -0.35 } },
  { id: "mask", type: "Subpixel mask", dot: "var(--yellow)", x: 220, y: 0, params: { gap: 0.055, gain: 3.4, "glass glow": 0.06 } },
  { id: "glass", type: "Glass", dot: "var(--green)", x: 440, y: 0, params: { sheen: 0.01, rim: 0.012, fresnel: 4 } },
  { id: "output", type: "Output", dot: "var(--red)", x: 660, y: 0, params: {} },
  { id: "scene", type: "Scene", dot: "var(--green)", x: 0, y: 160, params: {} },
  { id: "coc", type: "Circle of confusion", dot: "var(--red)", x: 220, y: 160, params: { aperture: 0.022, "max px": 18 } },
  { id: "dof", type: "Depth of field", dot: "var(--accent)", x: 440, y: 160, params: { taps: 96 } },
  { id: "bloom", type: "Bloom", dot: "var(--yellow)", x: 660, y: 160, params: { threshold: 0.85, intensity: 0.55, passes: 3 } },
  { id: "final", type: "Final", dot: "var(--accent)", x: 880, y: 160, params: { exposure: 0, shoulder: 0.35, vignette: 0.32, grain: 0.035 } },
];
export const EDGES: [string, string][] = [
  ["twin", "mask"], ["mask", "glass"], ["glass", "output"], ["output", "scene"],
  ["scene", "coc"], ["coc", "dof"], ["dof", "bloom"], ["bloom", "final"],
];

// ---------- evaluation ----------

const smooth = (x: number) => x * x * (3 - 2 * x);
export const EASES: Record<Ease, (x: number) => number> = {
  smooth,
  in: (x) => x ** 3,
  out: (x) => 1 - (1 - x) ** 3,
  linear: (x) => x,
  hold: () => 0,
};

export function valueAt(track: Track, t: number): number | string {
  const k = track.keys;
  if (t <= k[0].t) return k[0].v;
  for (let i = 0; i < k.length - 1; i++) {
    const a = k[i], b = k[i + 1];
    if (t < b.t) {
      if (typeof a.v !== "number" || typeof b.v !== "number") return a.v;
      return a.v + (b.v - a.v) * EASES[a.ease]((t - a.t) / (b.t - a.t));
    }
  }
  return k[k.length - 1].v;
}

export const isNumeric = (track: Track) => track.keys.every((k) => typeof k.v === "number");

/** The camera at t: a Catmull-Rom spline through the keys, the whole move eased. */
export function rigAt(t: number) {
  const k = CAMERA_KEYS;
  const tt = SHOT.duration * smooth(Math.min(1, Math.max(0, t / SHOT.duration)));
  let i = 0;
  while (i < k.length - 2 && tt > k[i + 1].t) i++;
  const u = Math.min(1, Math.max(0, (tt - k[i].t) / (k[i + 1].t - k[i].t)));
  const at = (j: number) => k[Math.min(k.length - 1, Math.max(0, j))];
  const cr = (f: "at" | "look" | "focus") =>
    [0, 1, 2].map((d) => {
      const p0 = at(i - 1)[f][d], p1 = at(i)[f][d], p2 = at(i + 1)[f][d], p3 = at(i + 2)[f][d];
      return 0.5 * (2 * p1 + (-p0 + p2) * u + (2 * p0 - 5 * p1 + 4 * p2 - p3) * u * u + (-p0 + 3 * p1 - 3 * p2 + p3) * u * u * u);
    });
  return { at: cr("at"), look: cr("look"), focus: cr("focus") };
}

export function fmt(v: number | string, digits = 3): string {
  if (typeof v !== "number") return v;
  if (Number.isInteger(v)) return String(v);
  return Math.abs(v) >= 10 ? v.toFixed(1) : v.toFixed(digits).replace(/0+$/, "").replace(/\.$/, "");
}

/** Timecode as seconds and frames: 0:03:05 is 3 s and 5 frames. */
export function timecode(t: number): string {
  const f = Math.round(t * SHOT.fps);
  return `0:${String(Math.floor(f / SHOT.fps)).padStart(2, "0")}:${String(f % SHOT.fps).padStart(2, "0")}`;
}
