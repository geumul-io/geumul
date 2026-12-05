// The project registry: which folders on this machine use geumul.
//
// One geumul server runs per user, so it needs to know every project. A
// project is a git repository's top level; it registers itself the first time
// any geumul command runs inside it. The registry lives in
// ~/.geumul/projects.json (GEUMUL_HOME moves it); each project's own data stays
// in its repo's .geumul/ folder.

import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { findScenes } from "./scene/files.ts";
import path from "node:path";

export interface ProjectEntry {
  /** The name in URLs: the folder's name, with -2, -3 … added on a clash. */
  slug: string;
  /** The folder's name, as people read it. */
  name: string;
  /** Absolute path of the project's top level. */
  path: string;
  addedAt: string;
}

export interface Project extends ProjectEntry {
  /** The folder is gone (moved or deleted). Shown greyed, with Forget. */
  missing: boolean;
  /** Scene names. Empty until scene loading arrives. */
  scenes: string[];
}

interface RegistryFile {
  version: 1;
  projects: ProjectEntry[];
}

export function geumulHome(): string {
  return process.env.GEUMUL_HOME ?? path.join(homedir(), ".geumul");
}

export function registryPath(): string {
  return path.join(geumulHome(), "projects.json");
}

/** The git top level containing `dir`, or null outside a repository. */
export function projectRoot(dir: string): string | null {
  let current = path.resolve(dir);
  for (;;) {
    if (existsSync(path.join(current, ".git"))) return current;
    const parent = path.dirname(current);
    if (parent === current) return null;
    current = parent;
  }
}

export function readRegistry(): ProjectEntry[] {
  let raw: string;
  try {
    raw = readFileSync(registryPath(), "utf8");
  } catch {
    return [];
  }
  try {
    const parsed = JSON.parse(raw) as Partial<RegistryFile>;
    if (!Array.isArray(parsed.projects)) return [];
    return parsed.projects.filter(
      (p): p is ProjectEntry =>
        !!p && typeof p.slug === "string" && typeof p.path === "string" && typeof p.name === "string",
    );
  } catch {
    throw new Error(`${registryPath()} isn't valid JSON; fix or delete it`);
  }
}

function writeRegistry(projects: ProjectEntry[]): void {
  const file = registryPath();
  mkdirSync(path.dirname(file), { recursive: true });
  // Write aside, then rename: a reader never sees half a file.
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify({ version: 1, projects } satisfies RegistryFile, null, 2) + "\n");
  renameSync(tmp, file);
}

export function slugify(name: string): string {
  return (
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || "project"
  );
}

/**
 * Registers the project containing `dir`, if it is in a git repository and not
 * registered yet. Returns its entry, or null outside a repository.
 */
export function registerProject(dir: string, now = new Date()): ProjectEntry | null {
  const root = projectRoot(dir);
  if (!root) return null;
  const projects = readRegistry();
  const known = projects.find((p) => p.path === root);
  if (known) return known;
  const name = path.basename(root);
  const base = slugify(name);
  const taken = new Set(projects.map((p) => p.slug));
  let slug = base;
  for (let n = 2; taken.has(slug); n++) slug = `${base}-${n}`;
  const entry: ProjectEntry = { slug, name, path: root, addedAt: now.toISOString() };
  writeRegistry([...projects, entry]);
  return entry;
}

/** Removes a project from the registry; its folder is not touched. */
export function forgetProject(slug: string): boolean {
  const projects = readRegistry();
  const rest = projects.filter((p) => p.slug !== slug);
  if (rest.length === projects.length) return false;
  writeRegistry(rest);
  return true;
}

export function listProjects(): Project[] {
  return readRegistry().map((p) => {
    const missing = !isDir(p.path);
    return { ...p, missing, scenes: missing ? [] : findScenes(p.path).map((s) => s.name) };
  });
}

function isDir(p: string): boolean {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
}
