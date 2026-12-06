// `geumul doctor`: what geumul needs, whether it's here, and the fix when it isn't.
//
// FAIL is something geumul can't work without (exit 1); warn is worth knowing
// and fixing, but nothing breaks (Blender is optional, a stale server restarts).
// Each line says its fix. There is no --fix: none of these has one geumul
// should run unasked.

import { accessSync, constants, existsSync, mkdirSync, readFileSync, realpathSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "./args.ts";
import { EXIT, timing, UsageError, type ExitCode, type Io } from "./output.ts";
import { portFrom } from "./server-client.ts";
import { defaultWebDir, findRunningServer } from "../server/app-server.ts";
import { candidates, launchChromium } from "../render/browser.ts";
import { loadConfig } from "../config.ts";
import { projectRoot } from "../registry.ts";
import { SKILL_DIR, VERSION } from "../paths.ts";
import { chooseBlender } from "../install/blender.ts";
import { compareVersions, currentLink, currentVersion, home, readInstall, shimPath, thisInstall } from "../install/layout.ts";
import { skillLinks } from "../install/skill.ts";

export interface Check {
  name: string;
  ok: boolean;
  /** Worth fixing, but nothing fails for it. */
  warn?: boolean;
  detail: string;
}

/** The skill folder agents should link to: through `current` for an install, the checkout's own otherwise. */
export function skillSource(): string {
  return readInstall()?.method === "standalone" ? path.join(currentLink(), "skills", "geumul") : SKILL_DIR;
}

const tilde = (p: string) => {
  const h = process.env.HOME;
  return h && p.startsWith(h + path.sep) ? `~${p.slice(h.length)}` : p;
};

function firstOnPath(name: string): string | null {
  for (const dir of (process.env.PATH ?? "").split(path.delimiter)) {
    if (dir && existsSync(path.join(dir, name))) return path.join(dir, name);
  }
  return null;
}

async function browserCheck(): Promise<Check> {
  const tb = performance.now();
  try {
    const { browser, which } = await launchChromium();
    const version = browser.version();
    await browser.close();
    return { name: "browser", ok: true, detail: `${which === "chromium-headless-shell" || which === "chromium" ? `Playwright's ${which}` : which} ${version}, starts in ${Math.round(performance.now() - tb)}ms` };
  } catch (e) {
    const found = candidates();
    return { name: "browser", ok: false, detail: `${found.length ? `found ${found[0]} but it didn't start` : "none found"}; \`geumul install\` fetches one, or set GEUMUL_CHROMIUM (${(e as Error).message.split("\n")[0].slice(0, 120)})` };
  }
}

function installChecks(): Check[] {
  const checks: Check[] = [];
  const me = thisInstall();
  const info = readInstall();
  const where = me.method === "dev" ? `a git checkout at ${tilde(me.root)}` : me.method === "tarball" ? `an unpacked release at ${tilde(me.root)}` : `installed in ${tilde(home())} (${me.method})`;
  checks.push({ name: "geumul", ok: true, detail: `${VERSION}, ${where}${info?.channel && info.channel !== "stable" ? `, ${info.channel} channel` : ""}` });

  if (info?.method === "standalone") {
    const cur = currentVersion();
    if (!cur || !existsSync(currentLink())) checks.push({ name: "install", ok: false, detail: `${tilde(currentLink())} is missing or broken; run install.sh again` });
    // Which geumul a shell runs, and whether it's this one.
    const first = firstOnPath("geumul");
    const bin = path.dirname(shimPath());
    if (!first) checks.push({ name: "PATH", ok: true, warn: true, detail: `${tilde(bin)} isn't on PATH; open a new terminal, or add: export PATH="${bin}:$PATH"` });
    else if (realpathSync(first) !== realpathSync(shimPath()) && first !== shimPath()) checks.push({ name: "PATH", ok: true, warn: true, detail: `${tilde(first)} comes first on PATH, not ${tilde(shimPath())}; remove it, or put ${tilde(bin)} earlier` });
    else checks.push({ name: "PATH", ok: true, detail: `geumul is ${tilde(shimPath())} → ${cur ?? "?"}` });
  }

  const links = skillLinks(skillSource());
  if (!links.length) checks.push({ name: "skill", ok: true, detail: "no agent skill folders here (~/.claude)" });
  for (const l of links) {
    if (l.linked) checks.push({ name: "skill", ok: true, detail: `${l.agent}: ${tilde(l.link)} → ${tilde(skillSource())}` });
    else if (l.present && l.points === undefined) checks.push({ name: "skill", ok: true, warn: true, detail: `${l.agent}: ${tilde(l.link)} is a folder of its own, not geumul's link; it may be out of date` });
    else checks.push({ name: "skill", ok: true, warn: true, detail: `${l.agent}: geumul's skill isn't linked${l.points ? ` (${tilde(l.link)} → ${l.points})` : ""}; \`geumul install\` links it` });
  }
  return checks;
}

function blenderCheck(): Check {
  const { chosen, setting, settingWorks } = chooseBlender();
  if (setting && !settingWorks) return { name: "Blender", ok: true, warn: true, detail: `tools.blender is ${setting}, which doesn't run${chosen ? `; using Blender ${chosen.version} at ${tilde(chosen.path)}` : ""}; \`geumul config set tools.blender <path>\`` };
  if (!chosen) return { name: "Blender", ok: true, warn: true, detail: "not found (optional: only final renders and modelling need it); `geumul install --blender`" };
  return { name: "Blender", ok: true, detail: `${chosen.version} at ${tilde(chosen.path)} (${chosen.from})` };
}

async function serverCheck(): Promise<Check> {
  const port = portFrom(new Map());
  const running = await findRunningServer(port, 500);
  if (!running) return { name: "server", ok: true, detail: `not running on port ${port} (geumul starts it when needed)` };
  if (running.version && running.version !== VERSION) return { name: "server", ok: true, warn: true, detail: `port ${port} runs geumul ${running.version}, this is ${VERSION}; geumul restarts it for the next command that writes, or stop it with \`geumul app\` → Ctrl-C` };
  return { name: "server", ok: true, detail: `running on port ${port}, ${running.version ?? VERSION}` };
}

function updateCheck(): Check | null {
  try {
    const last = JSON.parse(readFileSync(path.join(home(), "update-check.json"), "utf8")) as { latest: string; checkedAt: number };
    const have = currentVersion() ?? VERSION;
    if (last.latest !== "nightly" && compareVersions(last.latest, have) > 0) return { name: "update", ok: true, warn: true, detail: `${last.latest} is out (you have ${have}): geumul update` };
    return { name: "update", ok: true, detail: `${have} is the newest as of ${new Date(last.checkedAt).toISOString().slice(0, 10)}` };
  } catch {
    return null; // never checked: no line
  }
}

function settingsChecks(cwd: string): Check[] {
  const checks: Check[] = [];
  const c = loadConfig(projectRoot(cwd) ?? undefined);
  checks.push(c.problems.length ? { name: "settings", ok: true, warn: true, detail: c.problems.join("; ") } : { name: "settings", ok: true, detail: "config.toml reads (`geumul config --sources`)" });
  try {
    mkdirSync(home(), { recursive: true });
    accessSync(home(), constants.W_OK);
    checks.push({ name: "home", ok: true, detail: `${tilde(home())} is writable` });
  } catch (e) {
    checks.push({ name: "home", ok: false, detail: `${tilde(home())} isn't writable (${(e as NodeJS.ErrnoException).code}); geumul keeps its settings and project list there` });
  }
  return checks;
}

/** Every check, in the order doctor prints them. */
export async function doctorChecks(cwd: string): Promise<Check[]> {
  const [major, minor] = process.versions.node.split(".").map(Number);
  const webDir = defaultWebDir();
  const built = existsSync(path.join(webDir, "index.html"));
  const checks: Check[] = [
    ...installChecks(),
    { name: "node", ok: major > 22 || (major === 22 && minor >= 22), detail: `v${process.versions.node} (needs 22.22 or later)` },
    { name: "web app", ok: built, detail: built ? `built, in ${webDir}` : "not built; run `npm run build`" },
    await browserCheck(),
    blenderCheck(),
    await serverCheck(),
    ...settingsChecks(cwd),
  ];
  const u = updateCheck();
  if (u) checks.push(u);
  return checks;
}

export function printChecks(io: Io, checks: Check[]): void {
  const width = Math.max(...checks.map((c) => c.name.length));
  for (const c of checks) io.out(`${!c.ok ? "FAIL" : c.warn ? "warn" : "ok  "}  ${c.name.padEnd(width)}  ${c.detail}`);
}

export async function doctor(argv: string[], io: Io, cwd: string): Promise<ExitCode> {
  const t0 = performance.now();
  const { args, flags } = parseArgs(argv, { valued: [], bare: ["json"] });
  if (args.length) throw new UsageError(`doctor takes no arguments, got "${args[0]}"`);
  const checks = await doctorChecks(cwd);
  const failed = checks.filter((c) => !c.ok).length;
  const warned = checks.filter((c) => c.ok && c.warn).length;
  if (flags.has("json")) io.out(JSON.stringify({ ok: failed === 0, checks }));
  else printChecks(io, checks);
  timing(io, "doctor", performance.now() - t0, failed ? `${failed} failed` : "all ok", ...(warned ? [`${warned} to look at`] : []));
  return failed ? EXIT.check : EXIT.ok;
}
