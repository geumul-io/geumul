// Scene files on disk: finding them in a project, the files they name, writing
// edits back atomically, and the change log beside them in .geumul/studio/.

import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { scenesLock, withLockSync } from "../lock.ts";
import { diffScenes, type Change, type LogEntry, type Who } from "./changes.ts";
import { applySceneEdits, type Edit } from "./edit.ts";
import type { Problem } from "./types.ts";
import { readScene, type ReadResult } from "./validate.ts";

export const SCENE_SUFFIX = ".scene.json";
const SKIP_DIRS = new Set(["node_modules", "dist", "build", "target", "vendor"]);
const MAX_DEPTH = 6;

export interface SceneRef {
  /** The name in URLs and on the command line: the file name without .scene.json. */
  name: string;
  /** Absolute. */
  file: string;
  /** From the project root, with forward slashes. */
  rel: string;
}

/** Every *.scene.json in the project, skipping hidden folders and dependencies. */
export function findScenes(root: string): SceneRef[] {
  const found: { file: string; rel: string }[] = [];
  const walk = (dir: string, depth: number) => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (e.name.startsWith(".")) continue;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (depth < MAX_DEPTH && !SKIP_DIRS.has(e.name)) walk(full, depth + 1);
      } else if (e.isFile() && e.name.endsWith(SCENE_SUFFIX)) {
        found.push({ file: full, rel: path.relative(root, full).split(path.sep).join("/") });
      }
    }
  };
  walk(root, 0);
  // Two scenes with the same file name are told apart by their folder.
  const counts = new Map<string, number>();
  for (const f of found) counts.set(baseName(f.file), (counts.get(baseName(f.file)) ?? 0) + 1);
  return found.map((f) => ({
    ...f,
    name: counts.get(baseName(f.file))! > 1 ? f.rel.slice(0, -SCENE_SUFFIX.length).replaceAll("/", "~") : baseName(f.file),
  }));
}

const baseName = (file: string) => path.basename(file).slice(0, -SCENE_SUFFIX.length);

/** A scene by its name, or by a path to its file (as the CLI may be given either). */
export function resolveScene(root: string, nameOrPath: string, cwd = process.cwd()): SceneRef | undefined {
  if (nameOrPath.endsWith(SCENE_SUFFIX)) {
    const file = path.resolve(cwd, nameOrPath);
    const match = findScenes(root).find((s) => s.file === file);
    if (match) return match;
    if (existsSync(file)) return { name: baseName(file), file, rel: path.relative(root, file).split(path.sep).join("/") };
    return undefined;
  }
  return findScenes(root).find((s) => s.name === nameOrPath);
}

/**
 * Where a file a scene names lives. Paths starting with ./ or ../ are from the
 * scene file's folder; any other is from the project root. Undefined if it
 * would leave the project.
 */
export function resolveRef(root: string, sceneFile: string, ref: string): string | undefined {
  const base = ref.startsWith("./") || ref.startsWith("../") ? path.dirname(sceneFile) : root;
  const full = path.resolve(base, ref);
  return inside(root, full) ? full : undefined;
}

export function inside(root: string, file: string): boolean {
  const rel = path.relative(root, file);
  if (rel.startsWith("..") || path.isAbsolute(rel)) return false;
  // Follow links: a link inside the project to a file outside it doesn't count.
  try {
    const real = realpathSync(file);
    const realRel = path.relative(realpathSync(root), real);
    return !realRel.startsWith("..") && !path.isAbsolute(realRel);
  } catch {
    return true; // doesn't exist yet; the plain check above holds
  }
}

/** The files a scene names, as written: sources, textures, the HDRI. */
export function sceneFiles(raw: unknown): string[] {
  const out = new Set<string>();
  const obj = (v: unknown) => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
  const r = obj(raw);
  for (const o of Object.values(obj(r.objects))) if (typeof obj(o).source === "string") out.add(obj(o).source as string);
  for (const m of Object.values(obj(r.materials))) if (typeof obj(m).baseColorTexture === "string") out.add(obj(m).baseColorTexture as string);
  const hdri = obj(r.environment).hdri;
  if (typeof hdri === "string" && hdri !== "studio" && hdri !== "none") out.add(hdri);
  return [...out];
}

export interface LoadedScene extends ReadResult {
  ref: SceneRef;
  text: string;
  /** Each file the scene names, resolved, with its modification time (0 if missing). */
  files: { ref: string; file: string; mtime: number }[];
}

export function loadScene(root: string, ref: SceneRef): LoadedScene {
  const text = readFileSync(ref.file, "utf8");
  const result = readScene(text, { exists: (f) => existsFile(resolveRef(root, ref.file, f)) });
  const files = sceneFiles(result.raw).flatMap((r) => {
    const file = resolveRef(root, ref.file, r);
    return file ? [{ ref: r, file, mtime: mtimeOf(file) }] : [];
  });
  return { ...result, ref, text, files };
}

const existsFile = (file: string | undefined) => !!file && existsSync(file) && statSync(file).isFile();
const mtimeOf = (file: string) => {
  try {
    return statSync(file).mtimeMs;
  } catch {
    return 0;
  }
};

/** A problem as the CLI prints it: `scenes/logo.scene.json lights.key.intensity: must be a number`. */
export function problemLine(ref: SceneRef, p: Problem): string {
  return p.path ? `${ref.rel} ${p.path}: ${p.message}` : `${ref.rel}: ${p.message}`;
}

export class SceneError extends Error {
  readonly problems: Problem[];
  constructor(ref: SceneRef, problems: Problem[]) {
    super(problems.map((p) => problemLine(ref, p)).join("\n"));
    this.problems = problems;
  }
}

// ---- the change log ----

export const logFile = (root: string, ref: SceneRef) => path.join(root, ".geumul", "studio", `${ref.name}.log.jsonl`);

export function appendLog(root: string, ref: SceneRef, entries: LogEntry[]) {
  if (!entries.length) return;
  const file = logFile(root, ref);
  mkdirSync(path.dirname(file), { recursive: true });
  appendFileSync(file, entries.map((e) => JSON.stringify(e) + "\n").join(""));
}

export function readLog(root: string, ref: SceneRef): LogEntry[] {
  let text: string;
  try {
    text = readFileSync(logFile(root, ref), "utf8");
  } catch {
    return [];
  }
  return text.split("\n").flatMap((line) => {
    if (!line.trim()) return [];
    try {
      return [JSON.parse(line) as LogEntry];
    } catch {
      return []; // a torn last line from a crash: skip it
    }
  });
}

/**
 * The changes from a diff that the log doesn't hold yet. A `geumul set` logs
 * itself, then the server sees the file change and diffs it; this keeps the
 * second from logging the same change again.
 */
export function unlogged(root: string, ref: SceneRef, changes: Change[], now: Date, windowMs = 5000): Change[] {
  const recent = readLog(root, ref).filter((e) => now.getTime() - Date.parse(e.at) < windowMs);
  return changes.filter((c) => !recent.some((e) => e.path === c.path && JSON.stringify(e.to) === JSON.stringify(c.to)));
}

// ---- writing ----

export interface WriteResult {
  text: string;
  raw: unknown;
  changes: Change[];
  /** Julia's recent values this write overwrote, as warning lines. */
  warnings: string[];
}

/** How recent a change of Julia's an agent's write warns about overwriting. */
const OVERWRITE_WINDOW_MS = 60_000;

/**
 * Applies edits to the scene file, refusing any that would leave it with an
 * error. The write is atomic (a temporary file, then a rename) and is logged.
 */
/**
 * Writes edits into a scene file and logs them, holding the project's scenes
 * lock, so another process writing the same file waits its turn rather than
 * losing one edit to the other. The file is read inside the lock.
 */
export function writeScene(root: string, ref: SceneRef, edits: Edit[], who: Who, now = new Date()): WriteResult {
  return withLockSync(scenesLock(root), () => writeLocked(root, ref, edits, who, now));
}

function writeLocked(root: string, ref: SceneRef, edits: Edit[], who: Who, now: Date): WriteResult {
  const before = readFileSync(ref.file, "utf8");
  const text = applySceneEdits(before, edits);
  const after = readScene(text, { exists: (f) => existsFile(resolveRef(root, ref.file, f)) });
  const errors = after.problems.filter((p) => p.level === "error");
  if (errors.length) throw new SceneError(ref, errors);
  const changes = diffScenes(readScene(before).raw, after.raw);

  const warnings: string[] = [];
  if (who === "agent") {
    const log = readLog(root, ref);
    for (const c of changes) {
      const last = log.findLast((e) => e.path === c.path);
      const age = last ? now.getTime() - Date.parse(last.at) : Infinity;
      if (last?.who === "julia" && age < OVERWRITE_WINDOW_MS) {
        warnings.push(`overwrote Julia's ${c.path} (${short(c.from)} → ${short(c.to)}), set ${Math.round(age / 1000)}s ago`);
      }
    }
  }

  if (text !== before) {
    const tmp = `${ref.file}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`;
    try {
      writeFileSync(tmp, text);
      renameSync(tmp, ref.file);
    } catch (e) {
      rmSync(tmp, { force: true });
      throw e;
    }
    appendLog(root, ref, changes.map((c) => ({ ...c, who, at: now.toISOString() })));
  }
  return { text, raw: after.raw, changes, warnings };
}

const short = (v: unknown) => (typeof v === "string" ? v : JSON.stringify(v));
