// Where an installed geumul lives, all of it in one folder, as Mycelium keeps
// ~/.mycelium (GEUMUL_HOME moves it):
//
//   ~/.geumul/
//     versions/<v>/        an unpacked release (see scripts/package.sh)
//     current -> versions/<v>   the one in use; swapped by renaming a new link over it
//     bin/geumul           a shim that runs current/bin/geumul; this folder goes on PATH
//     install.json         how it was installed: { method, version, previous, channel }
//     update-check.json    the last look for a newer release (the daily notice)
//     tools/               what `geumul install` downloaded (Blender), and only that
//     config.toml, projects.json   settings and the project list: kept by uninstall
//
// install.sh makes the first install; `geumul update` and `--rollback` swap
// `current`; `geumul uninstall` takes it all away but the settings.

import { existsSync, lstatSync, mkdirSync, readFileSync, readlinkSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { geumulHome } from "../registry.ts";
import { APP_ROOT, PACKAGED } from "../paths.ts";

export type Channel = "stable" | "nightly";

export interface InstallInfo {
  /** standalone: install.sh's; dev: a git checkout; npm and desktop come later. */
  method: "standalone" | "dev" | "npm" | "desktop";
  version?: string;
  /** The version `--rollback` goes back to. */
  previous?: string;
  channel?: Channel;
}

export const home = () => geumulHome();
export const versionsDir = () => path.join(home(), "versions");
export const versionDir = (v: string) => path.join(versionsDir(), v);
export const currentLink = () => path.join(home(), "current");
export const binDir = () => path.join(home(), "bin");
export const shimPath = () => path.join(binDir(), "geumul");
export const installJsonPath = () => path.join(home(), "install.json");
export const toolsDir = () => path.join(home(), "tools");

/** A version name as a folder: digits, letters, dots, dashes and plus only. */
export const VERSION_NAME = /^[0-9][0-9A-Za-z.+-]{0,63}$/;

export function readInstall(): InstallInfo | null {
  try {
    const info = JSON.parse(readFileSync(installJsonPath(), "utf8")) as InstallInfo;
    return info && typeof info.method === "string" ? info : null;
  } catch {
    return null;
  }
}

export function writeInstall(info: InstallInfo): void {
  mkdirSync(home(), { recursive: true });
  const tmp = `${installJsonPath()}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(info, null, 2) + "\n");
  renameSync(tmp, installJsonPath());
}

/** The version `current` points at, or null when there's no install. */
export function currentVersion(): string | null {
  try {
    return path.basename(readlinkSync(currentLink()));
  } catch {
    return null;
  }
}

/**
 * Points `current` at versions/<v>: a new link made beside it, then renamed
 * over it, so `current` is never missing, even for a moment.
 */
export function swapCurrent(v: string): void {
  if (!existsSync(versionDir(v))) throw new Error(`${versionDir(v)} isn't there`);
  const tmp = `${currentLink()}.${process.pid}.tmp`;
  rmSync(tmp, { force: true });
  symlinkSync(path.join("versions", v), tmp);
  renameSync(tmp, currentLink());
}

/** The shim on PATH: it runs whatever `current` is. A file of its own, so it survives every swap. */
export function writeShim(): void {
  mkdirSync(binDir(), { recursive: true });
  const tmp = `${shimPath()}.${process.pid}.tmp`;
  writeFileSync(tmp, `#!/bin/sh\n# geumul: runs the version ${currentLink()} points at (see geumul update).\nexec "${currentLink()}/bin/geumul" "$@"\n`, { mode: 0o755 });
  renameSync(tmp, shimPath());
}

/** Whether `p` is a symlink (not a file or folder of the user's). */
export function isLink(p: string): boolean {
  try {
    return lstatSync(p).isSymbolicLink();
  } catch {
    return false;
  }
}

/** How this running copy came to be here. */
export function thisInstall(): { method: InstallInfo["method"] | "tarball"; root: string } {
  if (!PACKAGED) return { method: "dev", root: APP_ROOT };
  const inside = path.relative(versionsDir(), APP_ROOT);
  if (!inside.startsWith("..") && !path.isAbsolute(inside)) return { method: readInstall()?.method ?? "standalone", root: APP_ROOT };
  return { method: "tarball", root: APP_ROOT }; // unpacked by hand, somewhere else
}

/** Compares two versions, X.Y.Z with an optional -pre part; a prerelease sorts before its release. */
export function compareVersions(a: string, b: string): number {
  const split = (v: string) => {
    const [core, pre] = v.replace(/^v/, "").split(/-(.*)/s, 2);
    return { nums: core.split(".").map((n) => Number.parseInt(n, 10) || 0), pre };
  };
  const x = split(a);
  const y = split(b);
  for (let i = 0; i < Math.max(x.nums.length, y.nums.length); i++) {
    const d = (x.nums[i] ?? 0) - (y.nums[i] ?? 0);
    if (d) return Math.sign(d);
  }
  if (x.pre === y.pre) return 0;
  if (x.pre === undefined) return 1;
  if (y.pre === undefined) return -1;
  return x.pre.localeCompare(y.pre, "en", { numeric: true });
}
