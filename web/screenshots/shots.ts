// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Mycelium Contributors
//
// From mycelium-frontend/screenshots/shots.ts. Changed for geumul: geumul's
// pages on dev:mock's stories, every shot in light and in dark, no custom
// themes or first-visit shots.

/**
 * The shot manifest: the contract between "what states the mock can render" and
 * "what images we publish". Each entry names a route in `npm run dev:mock`, the
 * viewport to capture it at, and a selector to wait on before the shot
 * (deterministic fixtures mean we gate on an element, never a timeout). Every
 * entry is taken twice, in the light theme and in the dark one.
 *
 * Adding a shot is a manifest edit here plus, if the state doesn't exist yet, a
 * story in `web/src/mocks/fixtures.ts`. `targets.ts` decides where each shot lands.
 */

export type Theme = "dark" | "light";
export const THEMES: Theme[] = ["light", "dark"];

export interface Viewport {
  width: number;
  height: number;
  /** Device scale factor. 2 gives retina-crisp PNGs for @2x assets. */
  scale: number;
}

export const VIEWPORTS: Record<string, Viewport> = {
  // The app is a full-screen shell; the viewport is the frame.
  desktop: { width: 1440, height: 900, scale: 2 },
};

export interface Scene {
  /** Stable id: `<id>-<theme>` is the base filename. */
  id: string;
  /** Route under the mock server, e.g. `/p/furniture-studio`. */
  route: string;
  viewport: keyof typeof VIEWPORTS;
  /** CSS selector to await before capturing. Defaults to the shell's ready hook. */
  waitFor?: string;
  /** shotkit actions after the page settles (`click:<name>`, `wait:<ms>`, …), for a state a route can't reach. */
  actions?: string[];
  /** One line on what this shot is meant to show. */
  caption: string;
}

export interface Shot extends Scene {
  /** The scene's id and its theme: `library-dark`. */
  name: string;
  theme: Theme;
}

/** A WebGL view has drawn: a canvas, then a moment for its first frames. */
const DRAWN = ["wait:css=canvas", "wait:1500"];

export const SCENES: Scene[] = [
  {
    id: "library",
    route: "/library",
    viewport: "desktop",
    caption: "The Library on the busy machine: 103 projects, ~2,400 assets, newest first, by day.",
  },
  {
    id: "project",
    route: "/p/furniture-studio",
    viewport: "desktop",
    caption: "A converged project's own Library: the furniture studio's chair, lamp, vase and renders.",
  },
  {
    id: "history",
    route: "/p/furniture-studio/history",
    viewport: "desktop",
    caption: "The furniture studio's History: each version, by you or an agent, with its note.",
  },
  {
    id: "scenes",
    route: "/p/furniture-studio/scenes",
    viewport: "desktop",
    // each card's picture is drawn in the page, one scene after another
    actions: ["wait:css=main li:nth-child(2) img", "wait:500"],
    caption: "The furniture studio's scenes, each with its picture, what's in it, its checks and its last edit.",
  },
  {
    id: "viewer",
    route: "/view/furniture-studio?file=models/chair.glb",
    viewport: "desktop",
    actions: DRAWN,
    caption: "The chair at v3 in the viewer, its versions and the Mycelium threads that mention it.",
  },
  {
    id: "studio",
    route: "/studio/furniture-studio/showroom",
    viewport: "desktop",
    actions: DRAWN,
    caption: "The showroom scene in the studio: the chair, the lamp and the vase on a felt floor.",
  },
  {
    id: "in-progress",
    route: "/p/pendant-lamp",
    viewport: "desktop",
    caption: "The in-progress story where it starts: @design's pendant lamp at v3.",
  },
  {
    id: "empty",
    route: "/p/scratch",
    viewport: "desktop",
    caption: "A project registered a minute ago, with nothing in it.",
  },
  {
    id: "home",
    route: "/",
    viewport: "desktop",
    caption: "Home on the busy machine.",
  },
];

export const SHOTS: Shot[] = SCENES.flatMap((s) => THEMES.map((theme) => ({ ...s, theme, name: `${s.id}-${theme}` })));
