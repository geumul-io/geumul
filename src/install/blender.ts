// Finding Blender, which geumul never bundles (it is GPL, and ~350 MB).
//
// Looked for in this order, and the newest found wins, unless the settings
// name one ([tools] blender), which always wins:
//   GEUMUL_BLENDER, `blender` on PATH, /Applications and ~/Applications on a
//   Mac, ~/opt/blender-*, /opt/blender*, and what `geumul install` downloaded
//   into ~/.geumul/tools/.
//
// The download is Linux x64 only: the 4.5 LTS archive from download.blender.org,
// checked against the SHA-256 pinned here (Blender's own .sha256 says the same).
// On a Mac, Blender ships as a disk image; geumul prints the link instead.

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { loadConfig } from "../config.ts";
import { compareVersions, toolsDir } from "./layout.ts";
import { download, ReleaseError } from "./release.ts";

export const BLENDER_LTS = {
  version: "4.5.17",
  url: "https://download.blender.org/release/Blender4.5/blender-4.5.17-linux-x64.tar.xz",
  sha256: "b7d09d1aa7c346fed1e56390e815dbf1589d47324734fbad9e2007fe75ca0b8d",
  mb: 360,
};
export const BLENDER_PAGE = "https://www.blender.org/download/";

export interface Blender {
  path: string;
  version: string;
  /** Where it was found: "settings", "GEUMUL_BLENDER", "PATH", or a folder. */
  from: string;
}

/** `blender --version`'s first line, as a version; null if it isn't a Blender that runs. */
export function blenderVersion(bin: string): string | null {
  const r = spawnSync(bin, ["--version"], { encoding: "utf8", timeout: 30_000 });
  const m = /Blender (\d+\.\d+(?:\.\d+)?)/.exec(r.stdout ?? "");
  return r.status === 0 && m ? m[1] : null;
}

function onPath(name: string): string | null {
  for (const dir of (process.env.PATH ?? "").split(path.delimiter)) {
    if (!dir) continue;
    const p = path.join(dir, name);
    if (existsSync(p)) return p;
  }
  return null;
}

function globDirs(parent: string, prefix: string, inner: string): string[] {
  try {
    return readdirSync(parent)
      .filter((d) => d.startsWith(prefix))
      .map((d) => path.join(parent, d, inner))
      .filter((p) => existsSync(p));
  } catch {
    return [];
  }
}

/** Every Blender on this machine that runs, with where it came from. */
export function findBlenders(): Blender[] {
  const home = homedir();
  const places: [string | null | undefined, string][] = [
    [process.env.GEUMUL_BLENDER, "GEUMUL_BLENDER"],
    [onPath("blender"), "PATH"],
    ["/Applications/Blender.app/Contents/MacOS/Blender", "/Applications"],
    [path.join(home, "Applications/Blender.app/Contents/MacOS/Blender"), "~/Applications"],
    ...globDirs(path.join(home, "opt"), "blender", "blender").map((p): [string, string] => [p, "~/opt"]),
    ...globDirs("/opt", "blender", "blender").map((p): [string, string] => [p, "/opt"]),
    ...globDirs(toolsDir(), "blender-", "blender").map((p): [string, string] => [p, "geumul install"]),
  ];
  const seen = new Set<string>();
  const found: Blender[] = [];
  for (const [p, from] of places) {
    if (!p || seen.has(p) || !existsSync(p)) continue;
    seen.add(p);
    const version = blenderVersion(p);
    if (version) found.push({ path: p, version, from });
  }
  return found;
}

/** The Blender geumul uses: the settings' if they name one, else the newest found. */
export function chooseBlender(): { chosen: Blender | null; found: Blender[]; setting?: string; settingWorks?: boolean } {
  const setting = loadConfig().get("tools.blender").value as string | undefined;
  if (setting) {
    const version = existsSync(setting) ? blenderVersion(setting) : null;
    if (version) return { chosen: { path: setting, version, from: "settings" }, found: [], setting, settingWorks: true };
  }
  const found = findBlenders();
  const chosen = [...found].sort((a, b) => compareVersions(b.version, a.version))[0] ?? null;
  return { chosen, found, setting, settingWorks: setting ? false : undefined };
}

/** Whether geumul can download Blender here. */
export const canDownloadBlender = () => process.platform === "linux" && process.arch === "x64";

/** Downloads and unpacks the LTS into ~/.geumul/tools/blender-<v>/, returning its binary. */
export async function downloadBlender(): Promise<string> {
  const dest = path.join(toolsDir(), `blender-${BLENDER_LTS.version}`);
  mkdirSync(toolsDir(), { recursive: true });
  const staging = mkdtempSync(path.join(toolsDir(), ".staging-"));
  try {
    const archive = path.join(staging, "blender.tar.xz");
    const got = await download(BLENDER_LTS.url, archive);
    if (got !== BLENDER_LTS.sha256) throw new ReleaseError(`the Blender download's SHA-256 is ${got}, not ${BLENDER_LTS.sha256}; not installed`);
    const tar = spawnSync("tar", ["-xJf", archive, "-C", staging], { encoding: "utf8" });
    if (tar.status !== 0) throw new ReleaseError(`couldn't unpack Blender: ${tar.stderr.trim()}`);
    const inner = readdirSync(staging).find((d) => d.startsWith("blender-") && d !== "blender.tar.xz");
    if (!inner) throw new ReleaseError("the Blender archive had no blender-* folder");
    rmSync(dest, { recursive: true, force: true });
    renameSync(path.join(staging, inner), dest);
    return path.join(dest, "blender");
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}
