// The 3D background (the keymap's B): the theme's own, or light, or dark,
// whatever the app's theme. A model often reads better against the other
// one, a dark chair on light, and the app around it stays as it is.
//
// The viewport takes Mycelium's plain `light` or `dark` class, which scopes
// the theme's tokens to it, and `data-backdrop`, under which geumul.css works
// out the 3D tokens again so they follow. Kept in this browser, for every
// viewer and studio.

import { useStoredState } from "@/lib/stored-state";

export type Backdrop = "theme" | "light" | "dark";
export const BACKDROPS: readonly Backdrop[] = ["theme", "light", "dark"];
export const BACKDROP_KEY = "geumul:backdrop";

export function nextBackdrop(b: Backdrop): Backdrop {
  return BACKDROPS[(BACKDROPS.indexOf(b) + 1) % BACKDROPS.length];
}

/** What to put on the viewport's element. */
export function backdropProps(b: Backdrop): { className: string; "data-backdrop": Backdrop } {
  return { className: b === "theme" ? "" : b, "data-backdrop": b };
}

export function useBackdrop(): [Backdrop, () => void] {
  const [b, set] = useStoredState<Backdrop>(BACKDROP_KEY, "theme");
  const valid = BACKDROPS.includes(b) ? b : "theme";
  return [valid, () => set((x) => nextBackdrop(BACKDROPS.includes(x) ? x : "theme"))];
}
