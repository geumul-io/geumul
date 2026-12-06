// `geumul install`: first-run setup, safe to run again. Each step says ok
// (already so), done (it did it) or skipped (and why), and asks before
// anything big or outside ~/.geumul. --yes answers yes for an agent.
//
// `geumul uninstall`: takes away what install.sh and `geumul install` put
// here, and keeps what is the user's: settings, the project list, and every
// project's .geumul/ (its assets and their versions).

import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import path from "node:path";
import { createInterface } from "node:readline/promises";
import { parseArgs } from "../cli/args.ts";
import { EXIT, timing, UsageError, type ExitCode, type Io } from "../cli/output.ts";
import { doctorChecks, printChecks, skillSource, type Check } from "../cli/doctor-command.ts";
import { portFrom } from "../cli/server-client.ts";
import { KEYS, loadConfig, setValue, userConfigPath } from "../config.ts";
import { findRunningServer, HOST } from "../server/app-server.ts";
import { launchChromium } from "../render/browser.ts";
import { projectRoot, registerProject } from "../registry.ts";
import { VERSION } from "../paths.ts";
import { BLENDER_LTS, BLENDER_PAGE, canDownloadBlender, chooseBlender, downloadBlender } from "./blender.ts";
import { binDir, currentLink, home, installJsonPath, isLink, readInstall, shimPath, thisInstall, toolsDir, versionsDir, writeInstall } from "./layout.ts";
import { linkSkill, OTHER_AGENTS_HINT, skillLinks, unlinkSkill } from "./skill.ts";

export const INSTALL_USAGE = `  geumul install [--yes] [--blender] [--no-browser] [--no-skill]
                                                 set this machine up: settings, the headless Chromium, Blender (found,
                                                 or with --blender downloaded), this project, and the agent skill
  geumul uninstall [--yes] [--purge]             remove geumul; keeps ~/.geumul's settings and projects (--purge
                                                 takes those too) and every project's .geumul/ folder`;

type Status = "ok" | "done" | "skipped" | "failed";
interface Step {
  step: string;
  status: Status;
  detail: string;
}

/** A yes/no question on the terminal. Without one (and without --yes) the answer is no. */
export type Ask = (question: string) => Promise<boolean | null>;

export const terminalAsk: Ask = async (question) => {
  if (!process.stdin.isTTY) return null;
  const rl = createInterface({ input: process.stdin, output: process.stderr });
  try {
    const a = (await rl.question(`${question} [Y/n] `)).trim().toLowerCase();
    return a === "" || a === "y" || a === "yes";
  } finally {
    rl.close();
  }
};

let ask: Ask = terminalAsk;
/** For tests: answer the questions. */
export function setAsk(fn: Ask): void {
  ask = fn;
}

const NO_TTY = "no terminal to ask on; rerun with --yes";

/** playwright-core's own CLI, beside whichever copy this geumul runs with. */
function playwrightCli(): string {
  const pkg = createRequire(import.meta.url).resolve("playwright-core/package.json");
  return path.join(path.dirname(pkg), "cli.js");
}

async function browserStep(yes: boolean, io: Io): Promise<Step> {
  const launches = async () => {
    try {
      const { browser, which } = await launchChromium();
      const v = browser.version();
      await browser.close();
      return `${which} ${v}`;
    } catch (e) {
      return new Error((e as Error).message.split("\n")[0]);
    }
  };
  const before = await launches();
  if (typeof before === "string") return { step: "browser", status: "ok", detail: `${before} starts` };
  const answer = yes || (await ask("geumul renders with Playwright's headless Chromium (about 100 MB, into its shared cache). Download it?"));
  if (answer === null) return { step: "browser", status: "skipped", detail: `none starts; ${NO_TTY}` };
  if (!answer) return { step: "browser", status: "skipped", detail: "none starts; `geumul install` again when you want it" };
  const cli = playwrightCli();
  const r = spawnSync(process.execPath, [cli, "install", "chromium-headless-shell"], { stdio: ["ignore", 2, 2] });
  if (r.status !== 0) return { step: "browser", status: "failed", detail: `the download failed (exit ${r.status ?? r.signal})` };
  const after = await launches();
  if (typeof after === "string") return { step: "browser", status: "done", detail: `${after} starts` };
  const deps = process.platform === "linux" ? `; it needs system libraries: sudo ${process.execPath} ${cli} install-deps chromium-headless-shell` : "";
  io.err(`[geumul] note: ${after.message}`);
  return { step: "browser", status: "failed", detail: `downloaded, but it doesn't start${deps}` };
}

async function blenderStep(want: boolean, yes: boolean): Promise<Step> {
  const { chosen, setting } = chooseBlender();
  if (chosen) {
    if (chosen.from === "settings") return { step: "Blender", status: "ok", detail: `${chosen.version} at ${chosen.path} (tools.blender)` };
    setValue(userConfigPath(), "tools.blender", chosen.path);
    return { step: "Blender", status: setting === chosen.path ? "ok" : "done", detail: `${chosen.version} at ${chosen.path}, found (${chosen.from}); recorded as tools.blender` };
  }
  if (!canDownloadBlender()) {
    return { step: "Blender", status: "skipped", detail: `not found; it's optional. Install it from ${BLENDER_PAGE}, then \`geumul config set tools.blender <path to its binary>\`` };
  }
  if (!want) {
    return { step: "Blender", status: "skipped", detail: `not found; it's optional. \`geumul install --blender\` downloads Blender ${BLENDER_LTS.version} LTS (${BLENDER_LTS.mb} MB) into ${toolsDir()}` };
  }
  const answer = yes || (await ask(`Download Blender ${BLENDER_LTS.version} LTS (${BLENDER_LTS.mb} MB, GPL, from download.blender.org) into ${toolsDir()}?`));
  if (answer === null) return { step: "Blender", status: "skipped", detail: `not found; ${NO_TTY}` };
  if (!answer) return { step: "Blender", status: "skipped", detail: "not found; not now" };
  const bin = await downloadBlender();
  setValue(userConfigPath(), "tools.blender", bin);
  return { step: "Blender", status: "done", detail: `${BLENDER_LTS.version} at ${bin}; recorded as tools.blender` };
}

function settingsStep(): Step {
  const file = userConfigPath();
  const had = existsSync(file);
  const info = readInstall();
  if (!info) {
    const me = thisInstall();
    writeInstall({ method: me.method === "tarball" ? "standalone" : me.method, version: VERSION, channel: "stable" });
  }
  const c = loadConfig();
  const name = c.get("user.name");
  if (!name.source.startsWith("user")) {
    if (typeof name.value === "string" && name.value !== "someone") setValue(file, "user.name", name.value);
  }
  if (!existsSync(file)) writeFileSync(file, "");
  return { step: "settings", status: had && info ? "ok" : "done", detail: `${file}${typeof name.value === "string" ? `, user.name = ${name.value}` : ""}` };
}

function projectStep(cwd: string): Step {
  const root = projectRoot(cwd);
  if (!root) return { step: "project", status: "skipped", detail: `${cwd} isn't in a git repository` };
  const entry = registerProject(cwd);
  return { step: "project", status: entry ? "ok" : "skipped", detail: entry ? `${root} is in the project list as ${entry.slug}` : `${root} couldn't be added` };
}

async function skillStep(skip: boolean, yes: boolean): Promise<Step[]> {
  if (skip) return [{ step: "skill", status: "skipped", detail: "--no-skill" }];
  const source = skillSource();
  if (!existsSync(path.join(source, "SKILL.md"))) return [{ step: "skill", status: "failed", detail: `${source}/SKILL.md isn't there` }];
  const pending = skillLinks(source).filter((l) => !l.linked);
  if (pending.length && !yes) {
    const answer = await ask(`Link geumul's agent skill into ${pending.map((l) => l.link).join(", ")}?`);
    if (!answer) return [{ step: "skill", status: "skipped", detail: answer === null ? NO_TTY : "not now" }];
  }
  const results = linkSkill(source);
  if (!results.length) return [{ step: "skill", status: "skipped", detail: `no agent skill folders here (~/.claude); ${OTHER_AGENTS_HINT.replace("<skill>", path.join(source, "SKILL.md"))}` }];
  return results.map((r) => ({ step: "skill", status: r.status, detail: `${r.agent}: ${r.detail}` }));
}

export async function install(argv: string[], io: Io, cwd: string): Promise<ExitCode> {
  const t0 = performance.now();
  const { args, flags } = parseArgs(argv, { valued: [], bare: ["json", "yes", "blender", "no-browser", "no-skill", "no-doctor"] });
  if (args.length) throw new UsageError(`install takes no arguments, got "${args[0]}"`);
  const yes = flags.has("yes");
  const json = flags.has("json");
  const steps: Step[] = [];
  const run = async (name: string, fn: () => Step | Step[] | Promise<Step | Step[]>) => {
    let got: Step | Step[];
    try {
      got = await fn();
    } catch (e) {
      got = { step: name, status: "failed", detail: (e as Error).message };
    }
    for (const s of [got].flat()) {
      steps.push(s);
      if (!json) io.out(`${s.status.padEnd(7)}  ${s.step.padEnd(8)}  ${s.detail}`);
    }
  };
  await run("settings", settingsStep);
  await run("browser", () => (flags.has("no-browser") ? { step: "browser", status: "skipped", detail: "--no-browser" } : browserStep(yes, io)));
  await run("Blender", () => blenderStep(flags.has("blender"), yes));
  await run("project", () => projectStep(cwd));
  await run("skill", () => skillStep(flags.has("no-skill"), yes));

  let checks: Check[] = [];
  if (!flags.has("no-doctor")) {
    checks = await doctorChecks(cwd);
    if (!json) {
      io.out("");
      printChecks(io, checks);
    }
  }
  const failed = steps.filter((s) => s.status === "failed").length + checks.filter((c) => !c.ok).length;
  if (json) io.out(JSON.stringify({ ok: failed === 0, steps, checks }));
  const done = steps.filter((s) => s.status === "done").length;
  timing(io, "install", performance.now() - t0, `${done} done`, failed ? `${failed} failed` : "all ok");
  return failed ? EXIT.check : EXIT.ok;
}

/** The PATH lines install.sh adds: each ends with this marker. */
export const RC_MARKER = "# geumul";
const RC_FILES = [".bashrc", ".zshrc", ".bash_profile", ".profile", ".config/fish/config.fish"];

/** Removes install.sh's PATH lines from the shell's startup files; returns the files changed. */
function removeRcLines(user: string): string[] {
  const changed: string[] = [];
  for (const f of RC_FILES) {
    const file = path.join(user, f);
    let text: string;
    try {
      text = readFileSync(file, "utf8");
    } catch {
      continue;
    }
    const lines = text.split("\n");
    const kept = lines.filter((l) => !l.trimEnd().endsWith(RC_MARKER));
    if (kept.length !== lines.length) {
      writeFileSync(file, kept.join("\n"));
      changed.push(file);
    }
  }
  return changed;
}

export async function uninstall(argv: string[], io: Io): Promise<ExitCode> {
  const t0 = performance.now();
  const { args, flags } = parseArgs(argv, { valued: [], bare: ["json", "yes", "purge"] });
  if (args.length) throw new UsageError(`uninstall takes no arguments, got "${args[0]}"`);
  const purge = flags.has("purge");
  const info = readInstall();
  const user = homedir();
  if (!flags.has("yes")) {
    const answer = await ask(`Remove geumul from ${home()}${purge ? ", settings and project list included" : ""}? Projects' .geumul folders stay.`);
    if (answer === null) throw new UsageError(`uninstall asks first; ${NO_TTY}`);
    if (!answer) {
      io.out(flags.has("json") ? JSON.stringify({ removed: [], kept: [] }) : "");
      timing(io, "uninstall", performance.now() - t0, "nothing removed");
      return EXIT.ok;
    }
  }
  const removed: string[] = [];
  const kept: string[] = [];

  // The server first, so nothing is running out of the folders about to go.
  const port = portFrom(new Map());
  if (await findRunningServer(port, 500)) {
    await fetch(`http://${HOST}:${port}/api/stop`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }).catch(() => {});
    removed.push(`the server on port ${port} (stopped)`);
  }
  const source = skillSource();
  removed.push(...unlinkSkill(source));
  if (info?.method === "standalone" || existsSync(versionsDir())) {
    for (const p of [shimPath(), currentLink(), versionsDir(), installJsonPath(), path.join(home(), "update-check.json")]) {
      if (existsSync(p) || isLink(p)) {
        rmSync(p, { recursive: true, force: true }); // a link goes, not what it points at
        removed.push(p);
      }
    }
    try {
      if (!readdirSync(binDir()).length) rmSync(binDir(), { recursive: true });
    } catch {
      // no bin/
    }
    removed.push(...removeRcLines(user).map((f) => `the PATH line in ${f}`));
  } else if (info?.method === "dev") {
    rmSync(installJsonPath(), { force: true });
    removed.push(installJsonPath());
    kept.push(`this git checkout (${thisInstall().root}): it is yours to delete`);
  }
  // Blender, only if geumul downloaded it (into tools/); the settings' pointer to it goes too.
  if (existsSync(toolsDir())) {
    const setting = loadConfig().get("tools.blender");
    if (typeof setting.value === "string" && setting.value.startsWith(toolsDir() + path.sep) && setting.source.startsWith("user") && !purge) {
      dropSetting("tools.blender");
    }
    rmSync(toolsDir(), { recursive: true, force: true });
    removed.push(toolsDir());
  }
  if (purge) {
    rmSync(home(), { recursive: true, force: true });
    removed.push(`${home()} (settings and project list)`);
  } else {
    kept.push(`${home()}: config.toml and projects.json (--purge removes them)`);
  }
  kept.push("every project's .geumul/ folder: its assets and their versions");
  kept.push("Playwright's browser cache (shared with other tools): npx playwright-core uninstall removes it");

  if (flags.has("json")) io.out(JSON.stringify({ removed, kept }));
  else {
    for (const r of removed) io.out(`removed  ${r}`);
    for (const k of kept) io.out(`kept     ${k}`);
  }
  timing(io, "uninstall", performance.now() - t0, `${removed.length} removed`);
  return EXIT.ok;
}

/** Drops one key from the user's config.toml. */
function dropSetting(key: string): void {
  if (!KEYS[key]) return;
  const file = userConfigPath();
  const [section, name] = key.split(".");
  const lines = readFileSync(file, "utf8").split("\n");
  let inSection = false;
  const kept = lines.filter((l) => {
    const h = /^\s*\[([^\]]+)\]\s*$/.exec(l);
    if (h) inSection = h[1].trim() === section;
    return !(inSection && new RegExp(`^\\s*${name}\\s*=`).test(l));
  });
  writeFileSync(file, kept.join("\n"));
}
