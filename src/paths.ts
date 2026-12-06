// Where geumul's own files are: in a git checkout (src/ run as TypeScript),
// or in an unpacked release, where the CLI is one bundled file:
//
//   geumul/                     a release (see scripts/package.sh)
//     bin/geumul                the launcher: lib/node runs lib/app/geumul.mjs
//     lib/node                  a pinned official Node
//     lib/app/geumul.mjs        this code, bundled; playwright-core beside it in node_modules/
//     web/                      the built studio
//     skills/geumul/SKILL.md    the agent skill
//     VERSION
//
// The bundler defines __GEUMUL_PACKAGED__; a checkout never has it.

import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

declare const __GEUMUL_PACKAGED__: boolean | undefined;

/** Whether this is a release's bundle rather than a checkout. */
export const PACKAGED = typeof __GEUMUL_PACKAGED__ !== "undefined" && __GEUMUL_PACKAGED__ === true;

/** The checkout's top level, or the release's geumul/ folder. */
export const APP_ROOT = fileURLToPath(new URL(PACKAGED ? "../../" : "../", import.meta.url));

/** The built web app. */
export const WEB_DIR = PACKAGED ? path.join(APP_ROOT, "web") : path.join(APP_ROOT, "dist", "web");

/** The script `node <ENTRY> app --background` runs: this bundle, or bin/geumul.mjs. */
export const ENTRY = PACKAGED ? fileURLToPath(import.meta.url) : path.join(APP_ROOT, "bin", "geumul.mjs");

/** The agent skill's folder. */
export const SKILL_DIR = path.join(APP_ROOT, "skills", "geumul");

/** The version: a release's VERSION file (stamped from its tag), or package.json's. */
export const VERSION: string = PACKAGED
  ? readFileSync(path.join(APP_ROOT, "VERSION"), "utf8").trim()
  : (JSON.parse(readFileSync(path.join(APP_ROOT, "package.json"), "utf8")) as { version: string }).version;
