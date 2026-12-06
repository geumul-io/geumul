// A write lock between processes: a file created with O_EXCL that holds the
// holder's pid. Whoever writes a project's scenes or assets holds it for the
// length of the write, so two writers (the app server, a CLI that couldn't
// reach one, a second server from another worktree) never interleave.
//
// A lock whose pid is dead is stale and is taken over. The sync form is
// re-entrant (a write that calls another write is fine); the async form
// queues callers in this process, so one server's requests take turns.

import { closeSync, mkdirSync, openSync, readFileSync, unlinkSync, writeSync } from "node:fs";
import path from "node:path";

export class LockedError extends Error {}

const held = new Map<string, number>(); // file → depth, for re-entry
const WAIT_MS = 10_000;
const STEP_MS = 20;

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    // EPERM: it exists, but belongs to someone else.
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

function holder(file: string): number | null {
  try {
    const pid = Number(JSON.parse(readFileSync(file, "utf8")).pid);
    return Number.isInteger(pid) && pid > 0 ? pid : null;
  } catch {
    return null;
  }
}

/** Takes the lock once, or says why not: "held" by a live process, or "stale". */
function tryTake(file: string): "taken" | "held" | "stale" {
  try {
    const fd = openSync(file, "wx");
    try {
      writeSync(fd, JSON.stringify({ pid: process.pid, at: new Date().toISOString() }) + "\n");
    } finally {
      closeSync(fd);
    }
    return "taken";
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
  }
  const pid = holder(file);
  // A lock with no readable pid is being written right now; give it a moment.
  if (pid === null) return "held";
  return pid !== process.pid && !alive(pid) ? "stale" : "held";
}

function takeOver(file: string): void {
  try {
    unlinkSync(file);
  } catch {
    // someone else took it over first
  }
}

const sleepSync = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

function acquireSync(file: string, waitMs: number): void {
  mkdirSync(path.dirname(file), { recursive: true });
  const until = Date.now() + waitMs;
  for (;;) {
    const r = tryTake(file);
    if (r === "taken") return;
    if (r === "stale") {
      takeOver(file);
      continue;
    }
    if (Date.now() >= until) throw new LockedError(`${file} is held by process ${holder(file) ?? "?"}; another geumul is writing`);
    sleepSync(STEP_MS);
  }
}

function release(file: string): void {
  // Only our own lock: never one taken over from us as stale.
  if (holder(file) === process.pid) takeOver(file);
}

/** Runs `fn` holding the lock. Waits up to 10 s for another holder. */
export function withLockSync<T>(file: string, fn: () => T, waitMs = WAIT_MS): T {
  const depth = held.get(file) ?? 0;
  if (!depth) acquireSync(file, waitMs);
  held.set(file, depth + 1);
  try {
    return fn();
  } finally {
    if (depth) held.set(file, depth);
    else {
      held.delete(file);
      release(file);
    }
  }
}

const queues = new Map<string, Promise<unknown>>();

/**
 * The same, for work that awaits (streaming a file into an object). Not
 * re-entrant: calls in this process queue behind each other, then each takes
 * the file lock, waiting without blocking the event loop.
 */
export function withLock<T>(file: string, fn: () => Promise<T>, waitMs = WAIT_MS): Promise<T> {
  const before = queues.get(file) ?? Promise.resolve();
  const run = before.then(async () => {
    mkdirSync(path.dirname(file), { recursive: true });
    const until = Date.now() + waitMs;
    for (;;) {
      const r = tryTake(file);
      if (r === "taken") break;
      if (r === "stale") {
        takeOver(file);
        continue;
      }
      if (Date.now() >= until) throw new LockedError(`${file} is held by process ${holder(file) ?? "?"}; another geumul is writing`);
      await new Promise((res) => setTimeout(res, STEP_MS));
    }
    try {
      return await fn();
    } finally {
      release(file);
    }
  });
  const settled = run.catch(() => {});
  queues.set(file, settled);
  void settled.then(() => queues.get(file) === settled && queues.delete(file));
  return run;
}

export const scenesLock = (root: string) => path.join(root, ".geumul", "scenes.lock");
export const assetsLock = (root: string) => path.join(root, ".geumul", "assets.lock");
