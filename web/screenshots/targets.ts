// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Mycelium Contributors
//
// From mycelium-frontend/screenshots/targets.ts. Changed for geumul: the docs
// target is docs/screenshots/, the splash repo is geumul-io.github.io, and
// there is no themes repo.

/**
 * The seam between captured shots and the consumers that publish them: this
 * repo's `docs/screenshots/` and the site repo (`geumul-io.github.io/`).
 *
 * Paths are resolved relative to this file so a capture run works from any cwd.
 * Every tree receives committed PNGs: nothing that shows them needs a browser.
 */

import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { SCENES, SHOTS } from "./shots.ts";

const HERE = dirname(fileURLToPath(import.meta.url));

/** web/screenshots -> repo root. */
export const REPO_ROOT = resolve(HERE, "..", "..");

/** Every shot, light and dark, with the contact sheet beside them. */
export const DOCS_DIR = resolve(REPO_ROOT, "docs", "screenshots");

/**
 * The site repo sits beside the geumul checkout. Overridable so CI (which
 * checks it out elsewhere) can point at the right path. Its shots are written
 * only when it's there.
 */
export const SITE_DIR = process.env.GEUMUL_SITE_DIR ? resolve(process.env.GEUMUL_SITE_DIR) : resolve(REPO_ROOT, "..", "geumul-io.github.io");
export const hasSite = () => existsSync(join(SITE_DIR, ".git"));

export interface Target {
  /** Absolute directory the PNG is written into. */
  dir: string;
  /** Basename (without extension) for the written file in this target. */
  name: string;
  /** Also emit an `<name>@2x.png` at full device-scale resolution. */
  retina?: boolean;
  /** Written only when the directory's repo is checked out. */
  optional?: boolean;
}

/** The site's pictures: both themes, as geumul-io.github.io follows light and dark. */
const SITE: Record<string, string> = {
  "library-dark": "app-library",
  "library-light": "app-library-light",
  "viewer-dark": "app-viewer",
  "viewer-light": "app-viewer-light",
  "studio-dark": "app-studio",
  "studio-light": "app-studio-light",
  "history-dark": "app-history",
  "history-light": "app-history-light",
};

/**
 * Map a shot to where its PNG(s) land. Every shot is in docs/screenshots/; a
 * few are on the site too.
 */
export const TARGETS: Record<string, Target[]> = Object.fromEntries(
  SHOTS.map((s) => [
    s.name,
    [
      { dir: DOCS_DIR, name: s.name },
      ...(SITE[s.name] ? [{ dir: join(SITE_DIR, "screens"), name: SITE[s.name], retina: true, optional: true }] : []),
    ],
  ]),
);

/** The contact sheet: every shot, a row each, light then dark. */
export const SHEET = join(DOCS_DIR, "contact-sheet.png");

export { SCENES };
