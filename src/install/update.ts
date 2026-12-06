// `geumul update`: a newer release, downloaded, checked against checksums.txt,
// unpacked beside the one in use, tried, and only then made current, by one
// rename. The version it replaced is kept for `--rollback`; older ones go.
//
// And the daily notice: at most once a day, after a command on a terminal and
// never with --json, one stderr line when a newer release is out.

import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "../cli/args.ts";
import { EXIT, timing, UsageError, type ExitCode, type Io } from "../cli/output.ts";
import { loadConfig } from "../config.ts";
import { ENTRY, VERSION } from "../paths.ts";
import {
  compareVersions,
  currentVersion,
  home,
  readInstall,
  swapCurrent,
  VERSION_NAME,
  versionDir,
  versionsDir,
  writeInstall,
  writeShim,
  type Channel,
  type InstallInfo,
} from "./layout.ts";
import { fetchVerified, hostTarget, latestRelease, ReleaseError, releaseBase, tagOf } from "./release.ts";

export const UPDATE_USAGE = `  geumul update [--check] [--version X] [--channel stable|nightly]
                                                 the newest release, checked against its checksums.txt, tried, then
                                                 made current; --check only says (exit 1 when there's a newer one)
  geumul update --rollback                       back to the version before`;

const checkPath = () => path.join(home(), "update-check.json");
const DAY_MS = 24 * 60 * 60 * 1000;

interface CheckCache {
  checkedAt: number;
  latest: string;
  channel: Channel;
}

function writeCheck(c: CheckCache): void {
  try {
    mkdirSync(home(), { recursive: true });
    writeFileSync(checkPath(), JSON.stringify(c) + "\n");
  } catch {
    // a read-only home: the notice just comes back tomorrow
  }
}

function readCheck(): CheckCache | null {
  try {
    return JSON.parse(readFileSync(checkPath(), "utf8")) as CheckCache;
  } catch {
    return null;
  }
}

/** Why this copy can't update itself, or null when it can. */
function refusal(info: InstallInfo | null): string | null {
  const method = info?.method;
  if (method === "standalone") return currentVersion() ? null : `${home()}/current is missing; reinstall with install.sh`;
  if (method === "npm") return "this geumul came from npm: npm i -g geumul@latest";
  if (method === "desktop") return "this geumul is the desktop app's: use its Check for Updates…";
  return `there's no geumul installed in ${home()} (this is ${method === "dev" ? "a git checkout: git pull" : "not an install.sh install"}); install with install.sh`;
}

const channelOf = (flag: string | undefined, info: InstallInfo | null): Channel => {
  const c = flag ?? info?.channel ?? (loadConfig().get("update.channel").value as string | undefined) ?? "stable";
  if (c !== "stable" && c !== "nightly") throw new UsageError(`--channel is stable or nightly, not "${c}"`);
  return c;
};

/** Runs a version's own geumul: it must say its version and give doctor's JSON. */
function tryVersion(dir: string, version: string): string | null {
  const bin = path.join(dir, "bin", "geumul");
  const v = spawnSync(bin, ["--version"], { encoding: "utf8", timeout: 30_000 });
  if (v.status !== 0) return `${bin} --version failed (${v.status ?? v.signal}): ${(v.stderr || v.error?.message || "").trim().split("\n").at(-1)}`;
  if (version !== "nightly" && v.stdout.trim() !== version) return `${bin} says it is ${v.stdout.trim()}, not ${version}`;
  const d = spawnSync(bin, ["doctor", "--json"], { encoding: "utf8", timeout: 60_000 });
  try {
    JSON.parse(d.stdout);
  } catch {
    return `${bin} doctor --json gave no JSON (exit ${d.status ?? d.signal}): ${(d.stderr || "").trim().split("\n").at(-1)}`;
  }
  return null;
}

/** Keeps `current` and `previous`; removes every other version. */
function prune(keep: (string | undefined)[]): string[] {
  const removed: string[] = [];
  for (const v of readdirSync(versionsDir())) {
    if (keep.includes(v) || v.startsWith(".")) continue;
    rmSync(versionDir(v), { recursive: true, force: true });
    removed.push(v);
  }
  return removed;
}

export async function update(argv: string[], io: Io): Promise<ExitCode> {
  const t0 = performance.now();
  const { args, flags } = parseArgs(argv, { valued: ["version", "channel"], bare: ["json", "check", "rollback"] });
  if (args.length) throw new UsageError(`update takes no arguments, got "${args[0]}"`);
  const json = flags.has("json");
  const say = (o: Record<string, unknown>, line: string) => io.out(json ? JSON.stringify(o) : line);
  const info = readInstall();
  const current = currentVersion();

  if (flags.has("rollback")) {
    if (flags.has("version") || flags.has("check") || flags.has("channel")) throw new UsageError("--rollback goes alone");
    const why = refusal(info);
    if (why) throw new UsageError(why);
    const back = info!.previous;
    if (!back || !existsSync(versionDir(back))) throw new UsageError(`there's no earlier version to go back to (${current} is the only one kept)`);
    swapCurrent(back);
    writeInstall({ ...info!, version: back, previous: current ?? undefined });
    say({ version: back, previous: current, rolledBack: true }, back);
    timing(io, "update --rollback", performance.now() - t0, `${current} → ${back}`);
    return EXIT.ok;
  }

  const channel = channelOf(flags.get("channel") as string | undefined, info);
  const pinned = flags.get("version") as string | undefined;
  if (pinned !== undefined && !VERSION_NAME.test(pinned.replace(/^v/, ""))) throw new UsageError(`--version is a version such as 0.2.0, not "${pinned}"`);

  // --check needs no install of its own: a checkout can ask too.
  if (flags.has("check")) {
    const latest = pinned?.replace(/^v/, "") ?? (await latestRelease(channel));
    writeCheck({ checkedAt: Date.now(), latest, channel });
    const have = current ?? VERSION;
    const newer = latest === "nightly" || compareVersions(latest, have) > 0;
    say({ latest, current: have, channel, update: newer }, newer ? `${latest} is out (you have ${have}): geumul update` : `${have} is the newest`);
    timing(io, "update --check", performance.now() - t0, `latest ${latest}`, releaseBase());
    return newer ? EXIT.check : EXIT.ok;
  }

  const why = refusal(info);
  if (why) throw new UsageError(why);
  const target = hostTarget();
  const version = pinned?.replace(/^v/, "") ?? (await latestRelease(channel));
  if (version === current && version !== "nightly") {
    say({ version, previous: info!.previous ?? null, updated: false }, version);
    timing(io, "update", performance.now() - t0, `${version} is current already`);
    return EXIT.ok;
  }

  // Everything happens in versions/.staging-*, on the same disk, so the last step is a rename.
  mkdirSync(versionsDir(), { recursive: true });
  const staging = mkdtempSync(path.join(versionsDir(), ".staging-"));
  try {
    const tarball = path.join(staging, "release.tar.gz");
    await fetchVerified(tagOf(version), target, tarball);
    const unpacked = path.join(staging, "unpacked");
    mkdirSync(unpacked);
    const tar = spawnSync("tar", ["-xzf", tarball, "-C", unpacked], { encoding: "utf8" });
    if (tar.status !== 0) throw new ReleaseError(`couldn't unpack ${tarball}: ${tar.stderr.trim()}`);
    const root = path.join(unpacked, "geumul");
    let real: string;
    try {
      real = readFileSync(path.join(root, "VERSION"), "utf8").trim();
    } catch {
      throw new ReleaseError("the release has no geumul/VERSION; it isn't a geumul release");
    }
    if (!VERSION_NAME.test(real) || (version !== "nightly" && real !== version)) throw new ReleaseError(`the ${tagOf(version)} tarball says it is ${real}`);
    if (real === current) {
      say({ version: real, previous: info!.previous ?? null, updated: false }, real);
      timing(io, "update", performance.now() - t0, `${real} is current already`);
      return EXIT.ok;
    }
    const problem = tryVersion(root, real);
    if (problem) throw new ReleaseError(`${real} didn't start, so it isn't installed and ${current} stays: ${problem}`);

    rmSync(versionDir(real), { recursive: true, force: true });
    renameSync(root, versionDir(real));
    swapCurrent(real);
    writeShim();
    // And once more through the shim, as a user would run it; if that fails, back it goes.
    const after = spawnSync(path.join(home(), "bin", "geumul"), ["--version"], { encoding: "utf8", timeout: 30_000 });
    if (after.status !== 0 || after.stdout.trim() !== real) {
      if (current) swapCurrent(current);
      rmSync(versionDir(real), { recursive: true, force: true });
      throw new ReleaseError(`${real} didn't run once current, so ${current} is current again`);
    }
    writeInstall({ ...info!, version: real, previous: current ?? undefined, channel });
    const removed = prune([real, current ?? undefined]);
    writeCheck({ checkedAt: Date.now(), latest: real, channel });
    say({ version: real, previous: current, updated: true, removed }, real);
    timing(io, "update", performance.now() - t0, `${current} → ${real}`, channel, ...(removed.length ? [`removed ${removed.join(", ")}`] : []));
    return EXIT.ok;
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}

/**
 * The daily notice, called after a command. It prints from the last check
 * only (no network on the way out), and when that is a day old it starts
 * `geumul update --check` in the background to refresh it for next time.
 */
export function updateNotice(io: Io, argv: string[], opts: { tty?: boolean; now?: number; refresh?: () => void } = {}): void {
  try {
    const tty = opts.tty ?? process.stderr.isTTY === true;
    const [command] = argv;
    if (!tty || argv.includes("--json") || process.env.GEUMUL_NO_UPDATE_CHECK) return;
    if (!command || command.startsWith("-") || command === "update" || command === "uninstall" || command === "app") return;
    if (readInstall()?.method !== "standalone") return;
    if (loadConfig().get("update.check").value === false) return;
    const now = opts.now ?? Date.now();
    const last = readCheck();
    const have = currentVersion() ?? VERSION;
    if (last && last.latest !== "nightly" && compareVersions(last.latest, have) > 0) {
      io.err(`[geumul] note: ${last.latest} is out (you have ${have}): geumul update`);
    }
    if (!last || now - last.checkedAt > DAY_MS) {
      // Record the attempt first, so a machine offline isn't asked again on every command.
      writeCheck({ checkedAt: now, latest: last?.latest ?? have, channel: last?.channel ?? "stable" });
      (opts.refresh ?? refreshInBackground)();
    }
  } catch {
    // the notice never gets in the way of a command
  }
}

function refreshInBackground(): void {
  const child = spawn(process.execPath, [ENTRY, "update", "--check", "--json"], { detached: true, stdio: "ignore", env: process.env });
  child.unref();
}
