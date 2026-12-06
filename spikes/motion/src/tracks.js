// The keyed values of shot 01, as they'd sit in a scene file's timeline:
// any path `geumul set` can change can carry keys. Mock data for the shell,
// taken from the trailer spike (graph.json) so the preview video matches.

import graph from "../graph.json";

const cam = graph.camera.keys;
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

export const SHOT = { name: "push-in", duration: 8, fps: 24 };

export const GROUPS = [
  {
    id: "rig", label: "Camera rig", icon: "camera",
    tracks: [
      { path: "camera.dolly", label: "dolly", unit: "m", keys: cam.map((k) => ({ t: k.t, v: +dist(k.at, k.look).toFixed(2), ease: "smooth" })) },
      { path: "camera.at.x", label: "truck", unit: "m", keys: cam.map((k) => ({ t: k.t, v: k.at[0], ease: "smooth" })) },
      { path: "camera.focus.target", label: "focus", unit: "", step: true,
        keys: [{ t: 0, v: "logo", ease: "hold" }, { t: 3.4, v: "log line", ease: "pull 1.2 s" }] },
      { path: "camera.lens", label: "lens", unit: "mm", keys: [{ t: 0, v: 50, ease: "smooth" }, { t: 8, v: 65, ease: "smooth" }] },
    ],
  },
  {
    id: "twin", label: "Twin frame", icon: "image",
    tracks: [
      { path: "objects.display.source.frame", label: "frame", unit: "", step: true, thumbs: true,
        keys: [{ t: 0, v: "before", ease: "hold", src: "/frames/before.png" }, { t: 3.0, v: "after", ease: "cut", src: "/frames/after.png" }] },
      { path: "material.cursor.visible", label: "cursor", unit: "", step: true,
        keys: [{ t: 0, v: "off", ease: "hold" }, { t: 3.0, v: "blink", ease: "hold" }] },
    ],
  },
  {
    id: "passes", label: "Passes", icon: "layers",
    tracks: [
      { path: "post.coc.aperture", node: "coc", param: "aperture", label: "aperture", unit: "",
        keys: [{ t: 0, v: 0.03, ease: "smooth" }, { t: 3.0, v: 0.016, ease: "smooth" }, { t: 6.2, v: 0.022, ease: "smooth" }, { t: 8, v: 0.034, ease: "smooth" }] },
      { path: "post.bloom.intensity", node: "bloom", param: "intensity", label: "bloom", unit: "",
        keys: [{ t: 0, v: 0.35, ease: "smooth" }, { t: 3.0, v: 0.95, ease: "out" }, { t: 3.8, v: 0.55, ease: "smooth" }] },
      { path: "post.final.exposure", node: "final", param: "exposure", label: "exposure", unit: "EV",
        keys: [{ t: 0, v: -3, ease: "out" }, { t: 0.8, v: 0, ease: "smooth" }, { t: 7.4, v: 0, ease: "in" }, { t: 8, v: -0.8, ease: "in" }] },
      { path: "post.final.vignette", node: "final", param: "vignette", label: "vignette", unit: "",
        keys: [{ t: 0, v: 0.2, ease: "smooth" }, { t: 8, v: 0.42, ease: "smooth" }] },
    ],
  },
];

const smooth = (x) => x * x * (3 - 2 * x);
const curve = { smooth, out: (x) => 1 - (1 - x) ** 3, in: (x) => x ** 3, linear: (x) => x };

export function valueAt(track, t) {
  const k = track.keys;
  if (t <= k[0].t) return k[0].v;
  for (let i = 0; i < k.length - 1; i++) {
    const a = k[i], b = k[i + 1];
    if (t <= b.t) {
      if (track.step || typeof a.v !== "number") return a.v;
      const f = (curve[a.ease] ?? smooth)((t - a.t) / (b.t - a.t));
      return a.v + (b.v - a.v) * f;
    }
  }
  return k.at(-1).v;
}

export const ALL = GROUPS.flatMap((g) => g.tracks.map((tr) => ({ ...tr, group: g.id })));
export const keyedParams = new Map(ALL.filter((t) => t.node).map((t) => [`${t.node}.${t.param}`, t]));

// the rig, for the top-down view: camera positions, look points, focus points
export function rigAt(t) {
  const tt = SHOT.duration * smooth(Math.min(1, Math.max(0, t / SHOT.duration)));
  let i = 0;
  while (i < cam.length - 2 && tt > cam[i + 1].t) i++;
  const u = Math.min(1, Math.max(0, (tt - cam[i].t) / (cam[i + 1].t - cam[i].t)));
  const at = (j) => cam[Math.min(cam.length - 1, Math.max(0, j))];
  const cr = (f) => at(i)[f].map((_, d) => {
    const p0 = at(i - 1)[f][d], p1 = at(i)[f][d], p2 = at(i + 1)[f][d], p3 = at(i + 2)[f][d];
    return 0.5 * (2 * p1 + (-p0 + p2) * u + (2 * p0 - 5 * p1 + 4 * p2 - p3) * u * u + (-p0 + 3 * p1 - 3 * p2 + p3) * u * u * u);
  });
  return { at: cr("at"), look: cr("look"), focus: cr("focus") };
}
export const CAMERA_KEYS = cam;
export { graph };
