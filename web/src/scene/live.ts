// What the server pushes to a page watching a scene, over /api/live: the
// studio's side of geumul-cli's server/hub.py, and the mock's.

import type { LogEntry } from "./changes.ts";
import type { FeedFrame } from "./feed.ts";
import type { Problem, Scene } from "./types.ts";

/** What the page gets: the scene to show, and what's wrong with the file now. */
export interface ScenePush {
  type: "scene";
  project: string;
  scene: string;
  /** The scene file, from the project root. */
  file: string;
  /** Goes up by one on every push. */
  version: number;
  /** The last scene that read cleanly; absent if there has never been one. */
  data?: Scene;
  /** The file as JSON for that scene, for the page's live preview of an edit. */
  raw?: unknown;
  /** Warnings on the scene shown. */
  warnings: Problem[];
  /** The file's errors right now, as the CLI prints them. Empty when it reads cleanly. */
  errors: string[];
  /** Each file the scene names: its URL on this server, and its modification time. */
  files: Record<string, { url: string; mtime: number }>;
  /** What changed since the last push, by path ("objects.net.at"). */
  changed: string[];
  /** The last entries of the change log. */
  log: LogEntry[];
}

export interface LogPush {
  type: "log";
  project: string;
  scene: string;
  entries: LogEntry[];
}

/** A feed's newest pose (geumul-cli's server/feeds.py): every object the run has placed, where it last put it. */
export interface PosePush {
  type: "pose";
  project: string;
  scene: string;
  run: string;
  t: number;
  objects: FeedFrame["objects"];
}

/** A feed's run stopped: the objects go back to their places in the file. */
export interface RunEndPush {
  type: "run-end";
  project: string;
  scene: string;
  run: string;
}

export type HubMessage = ScenePush | LogPush | PosePush | RunEndPush;
