// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Julia Valenti

// A scene's versions on dev:mock, from its change log (scene/versions.ts reads them as
// the server does): the scene as it was after one, restoring one, and Activity's Undo
// of one. Each takes the log's own from-values back, line by line, so it needs no copy
// of the scene at each version.

import type { LogEntry } from "../scene/changes.ts";
import { applySceneEdits, type Edit } from "../scene/edit.ts";
import { parsePath } from "../scene/paths.ts";
import { saves, sceneVersions } from "../scene/versions.ts";
import { MockError, type MockScene } from "./store.ts";

/** The lines of each version after `v`, oldest first. */
function after(log: LogEntry[], v: number): LogEntry[] {
  const rows = sceneVersions(log);
  return saves(log).flatMap((group, i) => (rows[i].v > v ? group : []));
}

/** Sets each line's path back to its `from`, newest line first: the scene before those lines. */
function undoing(lines: LogEntry[]): Edit[] {
  return [...lines].reverse().map((e) => (e.from === undefined ? { path: parsePath(e.path), value: null, remove: true } : { path: parsePath(e.path), value: e.from }));
}

const newestOf = (s: MockScene) => sceneVersions(s.log).at(-1)?.v ?? 0;

/** The scene's text as it was after version `v`. */
export function textAt(s: MockScene, v: number): string {
  const newest = newestOf(s);
  if (!Number.isInteger(v) || v < 1 || v > newest) throw new MockError(404, `${s.name} has no v${v}: it has v1 to v${newest}`);
  return applySceneEdits(s.text, undoing(after(s.log, v)));
}

/** The edits that put the scene back as it was after `v`. */
export function restoreEdits(s: MockScene, v: number): Edit[] {
  textAt(s, v);
  return undoing(after(s.log, v));
}

/**
 * The edits that take version `v` back, by itself. Refused, saying what, when a later
 * version changed one of the same values: undoing it would undo that too.
 */
export function undoEdits(s: MockScene, v: number): Edit[] {
  const rows = sceneVersions(s.log);
  const i = rows.findIndex((r) => r.v === v);
  if (i < 0) throw new MockError(404, `${s.name} has no v${v}`);
  const groups = saves(s.log);
  const mine = groups[i].filter((e) => e.path !== undefined);
  const touched = new Set(mine.map((e) => e.path));
  for (let j = i + 1; j < groups.length; j++) {
    const clash = groups[j].find((e) => touched.has(e.path));
    if (clash) throw new MockError(409, `${clash.path} changed since, in v${rows[j].v}. Nothing was undone.`);
  }
  return undoing(mine);
}
