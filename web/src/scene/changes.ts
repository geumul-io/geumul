// Changes between two versions of a scene file, and how a change reads in
// words. A change is one leaf: a number, a string, a flag, or a whole list (an
// `at` of three numbers is one change, not three). Values are as the file
// wrote them ("44cm" stays "44cm").

import { formatPath, type Path } from "./paths.ts";

/**
 * Who made a change: an agent with no name, an agent by name, here or over a
 * link (`agent:lead`), or a person by name (their user.name, as asset writes
 * say them; logs from before say "julia").
 */
export type Who = "agent" | `agent:${string}` | (string & {});

/** An agent's change, not a person's. */
export const isAgentWho = (who: Who) => who === "agent" || who.startsWith("agent:");

export interface Change {
  path: string;
  from: unknown;
  to: unknown;
}

export interface LogEntry extends Change {
  who: Who;
  /** ISO 8601. */
  at: string;
  /** The Mycelium thread the change was made in, when the agent said (`geumul set --thread`). */
  thread?: { room: string; task?: string };
  /** The version (save) the line is part of; absent on lines from before versions. */
  v?: number;
  /** The version's note. */
  note?: string;
  /** For a restore: the version it put back ("v3"). */
  restored?: string;
  /** The version whose own changes this save took back ("v3"): Activity's Undo. */
  undoes?: string;
  /** "disk": an edit made outside Geumul, seen afterwards. */
  via?: string;
}

const isObj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);

export function diffScenes(before: unknown, after: unknown, path: Path = []): Change[] {
  if (isObj(before) && isObj(after)) {
    const out: Change[] = [];
    for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
      out.push(...diffScenes(before[key], after[key], [...path, key]));
    }
    return out;
  }
  if (sameValue(before, after)) return [];
  return [{ path: formatPath(path), from: before, to: after }];
}

function sameValue(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** A value as a log line shows it: short, and "—" for nothing. */
export function showValue(v: unknown): string {
  if (v === undefined) return "—";
  if (typeof v === "string") return v;
  if (Array.isArray(v) && v.every((x) => typeof x !== "object" || x === null)) return `[${v.map(showValue).join(", ")}]`;
  if (typeof v === "number") return String(Number(v.toPrecision(6)));
  const text = JSON.stringify(v);
  return text.length > 48 ? `${text.slice(0, 45)}…` : text;
}

/** "lights.key.intensity 3 → 5", "added objects.cube", "removed lights.fill". */
export function describeChange(c: Change): string {
  if (c.from === undefined) return isObj(c.to) ? `added ${c.path}` : `${c.path} set to ${showValue(c.to)}`;
  if (c.to === undefined) return `removed ${c.path}`;
  return `${c.path} ${showValue(c.from)} → ${showValue(c.to)}`;
}

/** Who as a person reads it: a person by name ("julia", from before, as Julia), the agent, or an agent by its name (`agent:lead` is lead). */
export const whoName = (who: Who) =>
  who === "julia" ? "Julia" : !isAgentWho(who) ? who || "someone" : who.length > 6 ? who.slice(6) : "agent";
