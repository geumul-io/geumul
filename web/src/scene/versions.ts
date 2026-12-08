// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Julia Valenti

// A scene's versions: its saves, from its change log. geumul-cli's scene/versions.py
// builds them for the server; this is the same reading, for dev:mock and tests.
// A version is the lines one save wrote: those with one `v`, or, from before versions,
// a run with the same `at`, `who` and `thread`.

import type { LogEntry } from "./changes.ts";

/** A scene's version, as `GET …/scenes/:scene/versions` lists it (a model version's words where they share them). */
export interface SceneVersion {
  v: number;
  /** ISO 8601; null on a line that didn't say. */
  at: string | null;
  /** A person by name ("julia" from before), "agent", or "agent:<handle>"; null on a line that didn't say. */
  by: string | null;
  /** "v3" for a restore, "disk" for an edit made outside Geumul. */
  from?: string;
  /** It took back that version's own changes (Activity's Undo). */
  undoes?: string;
  note?: string;
  thread?: { room: string; task?: string };
  /** How many values it changed. */
  changes: number;
  /** How many value changes the log had after it: what an older "change N" names. */
  through: number;
  /** It made the scene. */
  made?: boolean;
  /** The file before Geumul's first change: v1 of a scene Geumul didn't make. No time or signer. */
  original?: boolean;
}

const keyOf = (e: LogEntry) => (typeof e.v === "number" ? `v${e.v}` : JSON.stringify([e.at, e.who, e.thread ?? null]));

/** The log's lines, one list per save, oldest first. */
export function saves(log: LogEntry[]): LogEntry[][] {
  const out: LogEntry[][] = [];
  let last: string | undefined;
  for (const e of log) {
    const k = keyOf(e);
    if (out.length && k === last) out[out.length - 1].push(e);
    else out.push([e]);
    last = k;
  }
  return out;
}

/** Each version, oldest first. A log that doesn't start with the scene being made (or with
 *  its own v1) has the file before its first change as v1, as scene/versions.py has it. */
export function sceneVersions(log: LogEntry[]): SceneVersion[] {
  const rows: SceneVersion[] = [];
  const first = log[0] as (LogEntry & { op?: string }) | undefined;
  if (!first || (first.op !== "create" && first.v !== 1)) rows.push({ v: 1, at: null, by: null, changes: 0, through: 0, original: true });
  let through = 0;
  let n = rows.length;
  for (const group of saves(log)) {
    const first = group[0];
    n = typeof first.v === "number" ? first.v : n + 1;
    const changes = group.filter((e) => "path" in e && e.path !== undefined).length;
    const made = group.some((e) => (e as LogEntry & { op?: string }).op === "create");
    through += changes;
    const said = group.find((e) => e.restored || e.via);
    const note = group.find((e) => e.note)?.note;
    const undoes = group.find((e) => e.undoes)?.undoes;
    rows.push({
      v: n,
      at: first.at ?? null,
      by: first.who ?? null,
      ...(said ? { from: said.restored ?? said.via } : {}),
      ...(undoes ? { undoes } : {}),
      ...(note ? { note } : {}),
      ...(first.thread ? { thread: first.thread } : {}),
      changes,
      through,
      ...(made ? { made: true } : {}),
    });
  }
  return rows;
}

/** Each line's version number, as sceneVersions reads them (geumul-cli's scene/versions.numbered):
 *  lines from before versions get their save's own, not a guess. */
export function numbered(log: LogEntry[]): number[] {
  const rows = sceneVersions(log);
  const all = saves(log);
  const shift = rows.length - all.length; // an original v1 has no lines
  return all.flatMap((save, i) => save.map(() => rows[i + shift].v));
}
