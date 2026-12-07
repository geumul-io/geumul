// The rail's Stats: a small readout in the view's corner (viewer/frame-stats.ts
// counts). Shown or not is one choice for the viewer and the studio, kept
// between visits; P or the rail's button changes it.

import { useEffect, useState } from "react";
import type * as THREE from "three";
import { useStoredState } from "@/lib/stored-state";
import type { FrameStats, StatsSnapshot } from "@/viewer/frame-stats";

export const STATS_KEY = "geumul:stats";

/** Whether Stats is shown, and the way to change it. */
export function useStatsShown(): [boolean, () => void] {
  const [shown, setShown] = useStoredState(STATS_KEY, false);
  return [shown, () => setShown((s) => !s)];
}

const mb = (bytes: number) => (bytes < 1e6 ? `${Math.max(1, Math.round(bytes / 1e3))} KB` : `${(bytes / 1e6).toFixed(bytes < 1e8 ? 1 : 0)} MB`);

/**
 * The numbers, twice a second, while Stats is shown. The view is asked for each time (the viewer's comes once its
 * model has loaded, and changes with the version), and `request` draws a frame as it starts counting, so a still
 * studio has a frame to measure.
 */
export function StatsReadout({ stats, scene, request }: { stats: () => FrameStats | null | undefined; scene: () => THREE.Object3D | null | undefined; request?: () => void }) {
  const [shown] = useStatsShown();
  const [now, setNow] = useState<StatsSnapshot>();
  useEffect(() => {
    if (!shown) return;
    let counting: FrameStats | null | undefined;
    const stop = () => {
      if (!counting) return;
      counting.on = false;
      counting.reset();
    };
    const read = () => {
      const s = stats();
      if (s !== counting) {
        stop();
        counting = s;
        if (s) {
          s.on = true;
          request?.();
        }
      }
      const root = scene();
      if (s && root) setNow(s.snapshot(root));
    };
    const first = setTimeout(read, 50);
    const every = setInterval(read, 500);
    return () => {
      clearTimeout(first);
      clearInterval(every);
      stop();
    };
  }, [shown, stats, scene, request]);
  if (!shown || !now) return null;
  return (
    <dl aria-label="Stats" className="pointer-events-none absolute right-3 bottom-3 z-10 grid grid-cols-[auto_auto] gap-x-3 rounded-lg border border-border bg-bg/90 px-2.5 py-1.5 font-mono text-micro text-muted-foreground tabular-nums shadow-sm backdrop-blur">
      <dt>{now.fps === null ? "Idle" : `${now.fps} fps`}</dt>
      <dd className="text-right">{now.fps === null ? "last frame " : ""}{now.ms.toFixed(1)} ms</dd>
      <dt>Draw calls</dt>
      <dd className="text-right text-text">{now.calls.toLocaleString()}</dd>
      <dt>Triangles</dt>
      <dd className="text-right text-text">{now.triangles.toLocaleString()}</dd>
      <dt>Textures</dt>
      <dd className="text-right text-text">{now.textures.toLocaleString()}</dd>
      <dt>GPU memory</dt>
      <dd className="text-right text-text">~{mb(now.bytes)}</dd>
    </dl>
  );
}
