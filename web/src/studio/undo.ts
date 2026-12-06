// Undo and redo in the studio (lead, 1cd36e60): every value Julia writes is a
// step, one per release of a slider or a field. A step knows the value before
// and after, including "not in the file", which undo takes out again rather
// than writing a default. Undo puts back only what she changed: if the file
// no longer holds her value (an agent changed it since), it refuses and says
// so, and that step is dropped, so the next undo goes on to the one before.
// The eyes don't count: they're the view's, not the file's.

import { formatPath, type Path } from "@/scene/paths.ts";

/** A value at a path, or that the file has nothing there. */
export type Slot = { has: false } | { has: true; value: unknown };

export interface Step {
  path: Path;
  before: Slot;
  after: Slot;
}

/** What to send the server for a slot: the value, or take the key out. */
export interface WriteEdit {
  path: string;
  value?: unknown;
  remove?: true;
}

export function slotAt(root: unknown, path: Path): Slot {
  let node = root;
  for (const seg of path) {
    if (node === null || typeof node !== "object" || !(seg in (node as object))) return { has: false };
    node = (node as Record<string | number, unknown>)[seg];
  }
  return { has: true, value: node };
}

export function sameSlot(a: Slot, b: Slot): boolean {
  if (!a.has || !b.has) return a.has === b.has;
  return JSON.stringify(a.value) === JSON.stringify(b.value);
}

function editFor(path: Path, slot: Slot): WriteEdit {
  return slot.has ? { path: formatPath(path), value: slot.value } : { path: formatPath(path), remove: true };
}

function shown(slot: Slot): string {
  return slot.has ? JSON.stringify(slot.value) : "nothing";
}

/**
 * Going back (or forward again) over `step`, against the file as it is now:
 * the edit that does it, or why not.
 */
export function replay(step: Step, raw: unknown, direction: "undo" | "redo"): { edit: WriteEdit } | { refused: string } {
  const [expect, to] = direction === "undo" ? [step.after, step.before] : [step.before, step.after];
  const now = slotAt(raw, step.path);
  if (!sameSlot(now, expect)) {
    const what = direction === "undo" ? "Can't undo" : "Can't redo";
    return { refused: `${what} ${formatPath(step.path)}: it was changed since (it's ${shown(now)} now, not ${shown(expect)}). Skipped that step.` };
  }
  return { edit: editFor(step.path, to) };
}

/** The undo and redo stacks of one scene. */
export class History {
  private done: Step[] = [];
  private undone: Step[] = [];
  /** Steps kept, at most; the oldest go first. */
  static readonly KEEP = 200;

  get canUndo(): boolean {
    return this.done.length > 0;
  }

  get canRedo(): boolean {
    return this.undone.length > 0;
  }

  /** Julia wrote a value: a new step, and nothing left to redo. A write that changes nothing isn't a step. */
  record(step: Step): Step | undefined {
    if (sameSlot(step.before, step.after)) return undefined;
    this.done.push(step);
    if (this.done.length > History.KEEP) this.done.shift();
    this.undone = [];
    return step;
  }

  /** A write that failed takes its step back out. */
  forget(step: Step): void {
    this.done = this.done.filter((s) => s !== step);
  }

  /** The next undo against the file as it is: the edit to send, or why not (and the step is dropped). */
  undo(raw: unknown): { edit: WriteEdit; step: Step } | { refused: string } | undefined {
    const step = this.done.pop();
    if (!step) return undefined;
    const r = replay(step, raw, "undo");
    if ("refused" in r) return r;
    this.undone.push(step);
    return { edit: r.edit, step };
  }

  redo(raw: unknown): { edit: WriteEdit; step: Step } | { refused: string } | undefined {
    const step = this.undone.pop();
    if (!step) return undefined;
    const r = replay(step, raw, "redo");
    if ("refused" in r) return r;
    this.done.push(step);
    return { edit: r.edit, step };
  }

  /** An undo or redo whose write failed goes back where it was. */
  unreplay(step: Step, direction: "undo" | "redo"): void {
    const [from, to] = direction === "undo" ? [this.undone, this.done] : [this.done, this.undone];
    const i = from.lastIndexOf(step);
    if (i >= 0) from.splice(i, 1);
    to.push(step);
  }
}
