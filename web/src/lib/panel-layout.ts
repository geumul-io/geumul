// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Mycelium Contributors
//
// Changed for geumul: Mycelium's rooms rail is geumul's navigation rail, and
// the room's main and inspector panels are the studio's outliner, viewport,
// log and properties. The sizing rules and the storage shim are Mycelium's.

/**
 * The resizable shell's sizing contract, in one place.
 *
 * Every size is in pixels rather than a percentage of the group: these are
 * rails holding a fixed amount of chrome, so what "too narrow" means doesn't
 * change with the window. A panel declared in pixels also keeps the width you
 * dragged it to when the window resizes, which is what
 * `groupResizeBehavior: "preserve-pixel-size"` buys.
 */

/**
 * How much room to leave above the width where a layout stops fitting, so a
 * rail folds a step before the squeeze rather than in the middle of it.
 */
const FOLD_MARGIN = 60;

/** Group ids. Also the localStorage keys the saved layouts live under. */
export const SHELL_GROUP_ID = "geumul:shell";
export const STUDIO_GROUP_ID = "geumul:studio";
export const STUDIO_CENTRE_GROUP_ID = "geumul:studio-centre";

/** Panel ids within those groups. Stable: a saved layout is keyed by them. */
export const PANEL_RAIL = "rail";
export const PANEL_WORKSPACE = "workspace";
export const PANEL_OUTLINER = "outliner";
export const PANEL_CENTRE = "centre";
export const PANEL_PROPERTIES = "properties";
export const PANEL_VIEWPORT = "viewport";
export const PANEL_LOG = "log";

/**
 * The id lists `useDefaultLayout` takes, as constants rather than array
 * literals at the call site. The hook memoizes the layout it reads back out of
 * storage on the identity of this array.
 */
export const SHELL_PANEL_IDS = [PANEL_RAIL, PANEL_WORKSPACE];
export const STUDIO_PANEL_IDS = [PANEL_OUTLINER, PANEL_CENTRE, PANEL_PROPERTIES];
export const CENTRE_PANEL_IDS = [PANEL_VIEWPORT, PANEL_LOG];

/**
 * The localStorage key a group's dragged widths are saved under: the library
 * keys a layout by its group id and the ids of the panels in it, not by the
 * group id alone. The screenshots clear these, so a shot never starts from
 * the widths the one before it left.
 */
export const savedLayoutKeys = () =>
  (
    [
      [SHELL_GROUP_ID, SHELL_PANEL_IDS],
      [STUDIO_GROUP_ID, STUDIO_PANEL_IDS],
      [STUDIO_CENTRE_GROUP_ID, CENTRE_PANEL_IDS],
    ] as const
  ).map(([group, ids]) => ["react-resizable-panels", group, ...ids].join(":"));

/** The navigation rail: pages, then projects and their scenes. Folds to a
 *  strip of page icons and project monograms rather than to nothing. */
export const RAIL_PANEL = {
  default: "236px",
  min: "180px",
  max: "420px",
  collapsed: "48px",
} as const;

/** Whatever the page puts beside the rail. */
export const WORKSPACE_PANEL = {
  min: "420px",
} as const;

/** The studio's panels, inside the workspace. */
export const OUTLINER_PANEL = { default: "220px", min: "160px", max: "360px" } as const;
export const PROPERTIES_PANEL = { default: "280px", min: "220px", max: "420px" } as const;
export const CENTRE_PANEL = { min: "240px" } as const;
export const LOG_PANEL = { default: "120px", min: "72px", max: "280px" } as const;
export const VIEWPORT_PANEL = { min: "120px" } as const;

/** Under this much workspace, the outliner and properties become sheets. */
export const STUDIO_SHEET_WIDTH = 900;

/** The hairline a `ResizableHandle` draws between two panels. */
const SEAM = 1;

/** The thread panel's width, at first. */
export const THREADS_DOCK = { default: 400, min: 300, max: 640 };

const px = (value: string) => Number.parseInt(value, 10);

/** The Library's Folders column, and the least its gallery should have beside it (two cards). */
export const FOLDERS_COLUMN = { width: 224 } as const;
const GALLERY_MIN = 480;

/** The viewer's Inspect column, and the least its model should have beside it. */
const INSPECT_COLUMN = 290;
const STAGE_MIN = 480;

/** The window width under which the viewer hides Inspect before it squeezes the model. */
export const inspectFoldWidth = (threads: boolean) =>
  px(RAIL_PANEL.default) + INSPECT_COLUMN + STAGE_MIN + (threads ? THREADS_DOCK.default : 0) + 2 * SEAM + FOLD_MARGIN;

/** The window width under which the Library hides its folders before they squeeze the gallery,
 *  with the threads open beside it or not. */
export const foldersFoldWidth = (threads: boolean) =>
  px(RAIL_PANEL.default) + FOLDERS_COLUMN.width + GALLERY_MIN + (threads ? THREADS_DOCK.default : 0) + 2 * SEAM + FOLD_MARGIN;

/** The window width at which the rail folds itself to its strip. */
/** Under this window width, the studio beside the thread panel folds the rail to its strip:
 *  with the rail open its workspace would fall under STUDIO_SHEET_WIDTH. */
export const STUDIO_FOLD_WIDTH = px(RAIL_PANEL.default) + THREADS_DOCK.default + STUDIO_SHEET_WIDTH + 2 * SEAM;

export const RAIL_FOLD_WIDTH = px(RAIL_PANEL.default) + px(WORKSPACE_PANEL.min) + SEAM + FOLD_MARGIN;

/**
 * Below this the shell stops being a split at all: the rail becomes a sheet
 * over the workspace. Matches Tailwind's `md`.
 */
export const SHEET_LAYOUT_WIDTH = 768;

/**
 * A panel is "collapsed" once it's near its collapsed size. The library
 * reports pixel widths mid-animation, so this is a threshold rather than an
 * equality check on `collapsed`.
 */
export const COLLAPSED_THRESHOLD_PX = 72;

/**
 * Where saved layouts go. Quiet when storage is unavailable: a private-mode
 * browser loses the remembered layout, not the app.
 */
export const layoutStorage = {
  getItem(key: string): string | null {
    try {
      return window.localStorage.getItem(key);
    } catch {
      return null;
    }
  },
  setItem(key: string, value: string): void {
    try {
      window.localStorage.setItem(key, value);
    } catch {
      // Storage denied (private mode, quota). The layout just isn't remembered.
    }
  },
};
