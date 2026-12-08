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
  // the original (v1 of a scene Geumul didn't make) has no lines of its own
  const rows = sceneVersions(log).filter((r) => !r.original);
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
