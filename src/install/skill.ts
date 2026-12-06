// Linking geumul's agent skill where agents look for skills. A link, not a
// copy, and to `current`, so every update brings the skill along with it.
//
// One row per agent. A row is only used when its agent is here (its folder
// exists). The rules, for every row: the link is made inside the user's home
// and nowhere else; an existing link is replaced (it is ours, or stale); a
// real file or folder there is the user's, and is never touched.

import { existsSync, lstatSync, mkdirSync, readlinkSync, realpathSync, renameSync, rmSync, symlinkSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

export interface SkillTarget {
  agent: string;
  /** The agent's own folder: if it isn't there, the agent isn't either. */
  agentDir: (home: string) => string;
  /** Where geumul's skill folder goes. */
  link: (home: string) => string;
}

export const SKILL_TARGETS: SkillTarget[] = [
  {
    agent: "Claude Code",
    agentDir: (h) => path.join(h, ".claude"),
    link: (h) => path.join(h, ".claude", "skills", "geumul"),
  },
];

/** What to tell agents that read instructions from a file rather than a skills folder. */
export const OTHER_AGENTS_HINT = "other agents (Codex, Cursor…): add a line to AGENTS.md or the rules file: `Use geumul for 3D work; read <skill> first.`";

export type LinkResult = { agent: string; link: string; status: "done" | "ok" | "skipped"; detail: string };

function inside(child: string, parent: string): boolean {
  const rel = path.relative(parent, child);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

/** The real path of the deepest folder of `p` that exists, so a link can't lead out of home. */
function realParent(p: string): string {
  let dir = path.dirname(p);
  while (!existsSync(dir)) dir = path.dirname(dir);
  return realpathSync(dir);
}

/** Where each agent's link is, and whether it points at `source`. */
export function skillLinks(source: string, home = homedir()): { agent: string; link: string; present: boolean; linked: boolean; points?: string }[] {
  return SKILL_TARGETS.filter((t) => existsSync(t.agentDir(home))).map((t) => {
    const link = t.link(home);
    let points: string | undefined;
    try {
      points = lstatSync(link).isSymbolicLink() ? readlinkSync(link) : undefined;
    } catch {
      return { agent: t.agent, link, present: false, linked: false };
    }
    return { agent: t.agent, link, present: true, linked: points === source, points };
  });
}

/** Links the skill for each agent that is here. `source` is the skill folder (through `current`). */
export function linkSkill(source: string, home = homedir()): LinkResult[] {
  const realHome = realpathSync(home);
  const results: LinkResult[] = [];
  for (const t of SKILL_TARGETS) {
    if (!existsSync(t.agentDir(home))) continue;
    const link = t.link(home);
    if (!inside(path.resolve(link), home) || !inside(realParent(link), realHome)) {
      results.push({ agent: t.agent, link, status: "skipped", detail: `${link} leads outside ${home}; not linked` });
      continue;
    }
    let existing: "none" | "link" | "real" = "none";
    try {
      existing = lstatSync(link).isSymbolicLink() ? "link" : "real";
    } catch {
      // nothing there
    }
    if (existing === "real") {
      results.push({ agent: t.agent, link, status: "skipped", detail: `${link} is a real folder, not a link; left as it is` });
      continue;
    }
    if (existing === "link" && readlinkSync(link) === source) {
      results.push({ agent: t.agent, link, status: "ok", detail: `${link} → ${source}` });
      continue;
    }
    mkdirSync(path.dirname(link), { recursive: true });
    const tmp = `${link}.${process.pid}.tmp`;
    rmSync(tmp, { force: true });
    symlinkSync(source, tmp);
    renameSync(tmp, link);
    results.push({ agent: t.agent, link, status: "done", detail: `${link} → ${source}` });
  }
  return results;
}

/** Removes the links that point at `source` (and only those). */
export function unlinkSkill(source: string, home = homedir()): string[] {
  const removed: string[] = [];
  for (const l of skillLinks(source, home)) {
    if (l.linked) {
      rmSync(l.link, { force: true });
      removed.push(l.link);
    }
  }
  return removed;
}
