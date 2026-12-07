// What a message from the thread panel is about: the page says what's on
// screen (the asset and version open, its camera, the clip and time, the
// selection) and how to take a picture of it. The page registers a getter, so
// the context is read when it's needed (on opening the window, on sending),
// with the camera where it is then, not where it was when the page loaded.

import { useEffect, useSyncExternalStore } from "react";
import type { PostContext } from "@/lib/mycelium";

export interface ScreenContext extends PostContext {
  /** How the chip names it: "Chair v3". */
  label: string;
  /** Takes a picture of what's on screen, as a PNG data URL; absent where there's nothing to picture. */
  snapshot?: () => string | null;
  /** The asset's versions, to name one by its hash ("Made v3"); absent for a scene. */
  versions?: { hash: string; v: number }[];
}

type Getter = () => ScreenContext | null;

let current: Getter | null = null;
let version = 0;
const listeners = new Set<() => void>();
const changed = () => {
  version++;
  for (const l of listeners) l();
};

/** A page's context, while it's mounted: the latest page to say wins. */
export function useProvideScreenContext(get: Getter | null): void {
  useEffect(() => {
    if (!get) return;
    current = get;
    changed();
    return () => {
      if (current === get) {
        current = null;
        changed();
      }
    };
  }, [get]);
}

/** The context now, read afresh. */
export function readScreenContext(): ScreenContext | null {
  return current?.() ?? null;
}

/** Goes up whenever a page starts or stops saying what's on screen. */
export function useScreenContextVersion(): number {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => version,
  );
}

/** "camera at (1.2, 0.8, 2.4) · Wave at 1.20 s · 2 selected", for the chip's second line. */
export function describeContext(c: PostContext): string {
  const parts: string[] = [];
  if (c.camera) parts.push(`camera at (${c.camera.position.map((n) => n.toFixed(1)).join(", ")})`);
  if (c.clip) parts.push(`${c.clip.name} at ${c.clip.time.toFixed(2)} s`);
  if (c.shot) parts.push(`shot ${c.shot.name} at ${c.shot.time.toFixed(2)} s`);
  if (c.selection?.length) parts.push(c.selection.length === 1 ? c.selection[0] : `${c.selection.length} selected`);
  if (c.point) parts.push(`point (${c.point.map((n) => n.toFixed(2)).join(", ")})`);
  return parts.join(" · ");
}
