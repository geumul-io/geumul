// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Mycelium Contributors
//
// From mycelium-frontend/src/lib/terminal-window.ts (mycelium-io/mycelium
// 93221371): where a floating window sits, dragged and resized, remembered in
// this browser and put back on screen. Changed for geumul: it's the rooms
// window's, remembered by a key (one window), and its first place is on the
// right below the title bar.

/**
 * Where a floating window sits: a window you drag and resize, remembered in
 * this browser, so it opens where you left it. What's remembered is put back
 * inside the window you have now, so it never opens off-screen after the
 * window shrank or a display went.
 */

export interface WindowRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

const STORAGE_KEY = "geumul:floating-windows";

/** The smallest a window gets: a narrow list and a composer. */
export const MIN_WINDOW = { width: 360, height: 300 } as const;

/** The gap it keeps from the edges of the app's window. */
const MARGIN = 8;

/** Room left above it for the title bar, and below it for the status bar. */
const TOP = 56;
const BOTTOM = 40;

/** A first window's place: on the right, under the title bar, most of the
 *  height, so the page's own panel beside it stays in view. */
export function defaultRect(viewport: { width: number; height: number }): WindowRect {
  const width = Math.min(560, viewport.width - 32);
  const height = Math.max(MIN_WINDOW.height, Math.min(720, viewport.height - TOP - BOTTOM));
  return { x: Math.max(16, viewport.width - width - 8), y: TOP, width, height };
}

/** `rect` made to fit `viewport`: wholly inside it, no smaller than the
 *  minimum. In a window too small for even that, its top left stays on it,
 *  so its header can still be reached. */
export function clampRect(rect: WindowRect, viewport: { width: number; height: number }): WindowRect {
  const width = Math.max(MIN_WINDOW.width, Math.min(rect.width, viewport.width - 2 * MARGIN));
  const height = Math.max(MIN_WINDOW.height, Math.min(rect.height, viewport.height - 2 * MARGIN));
  const x = Math.max(MARGIN, Math.min(rect.x, viewport.width - width - MARGIN));
  const y = Math.max(MARGIN, Math.min(rect.y, viewport.height - height - MARGIN));
  return { x, y, width, height };
}

/** An edge or corner a window is resized from, by the compass. */
export type Edge = "n" | "s" | "e" | "w" | "ne" | "nw" | "se" | "sw";

/** `low` to `high`, with `low` winning when they cross (a window too small). */
const within = (v: number, low: number, high: number) => Math.max(low, Math.min(v, high));

/** `start` with its `edge` dragged by `dx`, `dy`: the opposite edges stay
 *  where they are, it's never smaller than the minimum, and it stops at the
 *  edges of `viewport`. */
export function resizeRect(
  start: WindowRect,
  edge: Edge,
  dx: number,
  dy: number,
  viewport: { width: number; height: number },
): WindowRect {
  let { x, y, width, height } = start;
  if (edge.includes("e")) width = within(width + dx, MIN_WINDOW.width, viewport.width - MARGIN - x);
  if (edge.includes("s")) height = within(height + dy, MIN_WINDOW.height, viewport.height - MARGIN - y);
  // The left and top edges move the window's corner; the minimum size wins
  // over the margin, as it does above.
  if (edge.includes("w")) {
    const right = x + width;
    x = Math.min(Math.max(x + dx, MARGIN), right - MIN_WINDOW.width);
    width = right - x;
  }
  if (edge.includes("n")) {
    const bottom = y + height;
    y = Math.min(Math.max(y + dy, MARGIN), bottom - MIN_WINDOW.height);
    height = bottom - y;
  }
  return { x, y, width, height };
}

function readAll(): Record<string, WindowRect> {
  try {
    const parsed = JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? "{}") as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, WindowRect>) : {};
  } catch {
    return {};
  }
}

function isRect(v: unknown): v is WindowRect {
  const r = v as WindowRect | null;
  return !!r && [r.x, r.y, r.width, r.height].every((n) => typeof n === "number" && Number.isFinite(n));
}

/** Where the window `key` was left, or null for one never opened. */
export function savedRect(key: string): WindowRect | null {
  const r = readAll()[key.toLowerCase()];
  return isRect(r) ? r : null;
}

export function saveRect(key: string, rect: WindowRect): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify({ ...readAll(), [key.toLowerCase()]: rect }));
  } catch {
    // A browser refusing storage just forgets it.
  }
}
