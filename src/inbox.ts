// Julia's inbox: what agents have asked her, and her answers.
//
// Each ask is a file in the project, `.geumul/inbox/<id>.json`, so it lives
// beside the scene it's about. One scene holds at most one waiting item per
// mode: asking again marks the old one replaced, so a second round of variants
// doesn't stack up. Her answer is written into the item, which closes it, and
// `geumul feedback` reads it from there.
//
// Files are written whole and renamed into place, so a reader (the server, or
// `feedback --wait` polling) never sees half an item.

import { randomBytes } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { readRegistry } from "./registry.ts";
import type { SceneRef } from "./scene/files.ts";

export type InboxMode = "pick";
export type InboxState = "waiting" | "answered" | "withdrawn" | "replaced";
export type Verdict = "picked" | "changes" | "rejected";

export interface Answer {
  /** picked: that variant as it is · changes: that variant, with the note's changes · rejected: none of them. */
  verdict: Verdict;
  variant?: string;
  note?: string;
  at: string;
}

export interface InboxItem {
  geumul: 1;
  id: string;
  /** The scene's name, and its file from the project root. */
  scene: string;
  file: string;
  mode: InboxMode;
  /** The line Julia reads. */
  ask: string;
  /** Who asked: an agent's name. */
  who: string;
  askedAt: string;
  /** 1 for the first ask of this scene and mode, 2 after one answer, … */
  round: number;
  /** The variants on offer when it was asked. */
  variants: string[];
  state: InboxState;
  answer?: Answer;
  closedAt?: string;
}

/** An item and the project it's in, as Home and `geumul inbox` list them. */
export interface ProjectItem extends InboxItem {
  project: string;
  root: string;
}

export class InboxError extends Error {}

export function inboxDir(root: string): string {
  return path.join(root, ".geumul", "inbox");
}

const ID = /^[0-9a-f]{8}$/;

function write(root: string, item: InboxItem): void {
  const dir = inboxDir(root);
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${item.id}.json`);
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(item, null, 2) + "\n");
  renameSync(tmp, file);
}

/** Every item in the project, newest ask first. A file that doesn't read is skipped. */
export function readItems(root: string): InboxItem[] {
  let names: string[];
  try {
    names = readdirSync(inboxDir(root));
  } catch {
    return [];
  }
  const items: InboxItem[] = [];
  for (const name of names) {
    if (!name.endsWith(".json") || !ID.test(name.slice(0, -5))) continue;
    try {
      const item = JSON.parse(readFileSync(path.join(inboxDir(root), name), "utf8")) as InboxItem;
      if (item?.geumul === 1 && item.id === name.slice(0, -5)) items.push(item);
    } catch {
      // half-written by hand, or not ours
    }
  }
  return items.sort((a, b) => b.askedAt.localeCompare(a.askedAt) || b.id.localeCompare(a.id));
}

export function readItem(root: string, id: string): InboxItem | undefined {
  return ID.test(id) ? readItems(root).find((i) => i.id === id) : undefined;
}

/** The newest item for a scene and mode, whatever its state. */
export function latestFor(root: string, scene: string, mode: InboxMode = "pick"): InboxItem | undefined {
  return readItems(root).find((i) => i.scene === scene && i.mode === mode);
}

export function defaultAsk(variants: string[]): string {
  return variants.length ? `${variants.length} variants, waiting for your pick` : "waiting for your pick";
}

/**
 * Puts an ask in the inbox. A waiting ask for the same scene and mode is
 * marked replaced, and the new one carries the next round number.
 */
export function ask(
  root: string,
  ref: SceneRef,
  { mode, line, who, variants }: { mode: InboxMode; line?: string; who: string; variants: string[] },
  now = new Date(),
): { item: InboxItem; replaced?: InboxItem } {
  const mine = readItems(root).filter((i) => i.scene === ref.name && i.mode === mode);
  const waiting = mine.find((i) => i.state === "waiting");
  if (waiting) write(root, { ...waiting, state: "replaced", closedAt: now.toISOString() });
  const item: InboxItem = {
    geumul: 1,
    id: newId(root),
    scene: ref.name,
    file: ref.rel,
    mode,
    ask: line?.trim() || defaultAsk(variants),
    who,
    askedAt: now.toISOString(),
    round: mine.filter((i) => i.state === "answered").length + 1,
    variants,
    state: "waiting",
  };
  write(root, item);
  return { item, replaced: waiting };
}

function newId(root: string): string {
  const taken = new Set(readItems(root).map((i) => i.id));
  for (;;) {
    const id = randomBytes(4).toString("hex");
    if (!taken.has(id)) return id;
  }
}

/** Julia's answer, which closes the item. Throws InboxError for an answer that doesn't fit. */
export function answer(root: string, id: string, given: { verdict?: unknown; variant?: unknown; note?: unknown }, now = new Date()): InboxItem {
  const item = readItem(root, id);
  if (!item) throw new InboxError(`no inbox item ${id}`);
  if (item.state !== "waiting") throw new InboxError(`that ask is ${item.state === "answered" ? "already answered" : "no longer waiting"}`);
  const verdict = given.verdict;
  if (verdict !== "picked" && verdict !== "changes" && verdict !== "rejected") throw new InboxError("verdict must be picked, changes or rejected");
  const note = typeof given.note === "string" && given.note.trim() ? given.note.trim().slice(0, 2000) : undefined;
  let variant: string | undefined;
  if (verdict !== "rejected") {
    if (typeof given.variant !== "string" || !item.variants.includes(given.variant)) {
      throw new InboxError(`pick one of ${item.variants.join(", ") || "the variants"}`);
    }
    variant = given.variant;
  }
  if (verdict === "changes" && !note) throw new InboxError("say what to change");
  if (verdict === "rejected" && !note) throw new InboxError("say what to try instead");
  const closed: InboxItem = {
    ...item,
    state: "answered",
    answer: { verdict, ...(variant ? { variant } : {}), ...(note ? { note } : {}), at: now.toISOString() },
    closedAt: now.toISOString(),
  };
  write(root, closed);
  return closed;
}

/** Takes an ask back. */
export function withdraw(root: string, id: string, now = new Date()): InboxItem {
  const item = readItem(root, id);
  if (!item) throw new InboxError(`no inbox item ${id}`);
  if (item.state !== "waiting") throw new InboxError(`that ask is ${item.state === "answered" ? "already answered" : "no longer waiting"}`);
  const closed: InboxItem = { ...item, state: "withdrawn", closedAt: now.toISOString() };
  write(root, closed);
  return closed;
}

/** Every item in every registered project whose folder is there, newest ask first. */
export function allItems(): ProjectItem[] {
  const items: ProjectItem[] = [];
  for (const p of readRegistry()) {
    for (const item of readItems(p.path)) items.push({ ...item, project: p.slug, root: p.path });
  }
  return items.sort((a, b) => b.askedAt.localeCompare(a.askedAt));
}

const VERDICT_WORD: Record<Verdict, string> = { picked: "PICKED", changes: "PICKED WITH CHANGES", rejected: "REJECTED ALL" };

/**
 * Her answer in words, as `geumul feedback` prints it:
 *
 *   logo · round 1 · PICKED C · Julia · 2026-12-05 15:02
 *   "C, but in B's blue."
 *   not picked: A, B, D
 */
export function answerText(item: InboxItem): string[] {
  const a = item.answer;
  if (!a) return [];
  const when = stamp(new Date(a.at));
  const head = [item.scene, `round ${item.round}`, `${VERDICT_WORD[a.verdict]}${a.variant ? ` ${a.variant}` : ""}`, "Julia", when].join(" · ");
  const lines = [head];
  if (a.note) lines.push(`"${a.note}"`);
  const others = item.variants.filter((v) => v !== a.variant);
  if (a.verdict !== "rejected" && others.length) lines.push(`not picked: ${others.join(", ")}`);
  return lines;
}

/** 2026-12-05 15:02, in local time. */
export function stamp(d: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}
