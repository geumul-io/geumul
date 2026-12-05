// Live scenes: the server side of the studio. For each scene a page has open,
// the hub watches the scene file and every file it names, and pushes the scene
// again when any of them changes. A file that doesn't parse keeps the last good
// scene on the page, with the error beside it.
//
// It watches folders, not files: an editor that saves by writing a temporary
// file and renaming it over the old one replaces the file a watch was on.

import { watch, type FSWatcher } from "node:fs";
import path from "node:path";
import { diffScenes, type Change, type LogEntry, type Who } from "../scene/changes.ts";
import type { Edit } from "../scene/edit.ts";
import { appendLog, loadScene, problemLine, readLog, resolveScene, unlogged, writeScene, type LoadedScene, type SceneRef } from "../scene/files.ts";
import type { Problem, Scene } from "../scene/types.ts";
import { readRegistry } from "../registry.ts";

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

export type HubMessage = ScenePush | LogPush;
type Listener = (message: HubMessage) => void;

const LOG_TAIL = 50;

interface Live {
  key: string;
  slug: string;
  root: string;
  ref: SceneRef;
  listeners: Set<Listener>;
  watchers: Map<string, FSWatcher>;
  /** Base names per watched folder that matter. */
  names: Map<string, Set<string>>;
  last?: { raw: unknown; data: Scene; loaded: LoadedScene };
  push?: ScenePush;
  version: number;
  timer?: ReturnType<typeof setTimeout>;
}

export class SceneNotFound extends Error {}

export class SceneHub {
  private live = new Map<string, Live>();
  private debounceMs: number;

  constructor({ debounceMs = 8 }: { debounceMs?: number } = {}) {
    this.debounceMs = debounceMs;
  }

  /** The project's folder, from its slug in the registry. */
  private project(slug: string): string {
    const p = readRegistry().find((x) => x.slug === slug);
    if (!p) throw new SceneNotFound(`no project "${slug}"`);
    return p.path;
  }

  private open(slug: string, name: string): Live {
    const key = `${slug}/${name}`;
    const existing = this.live.get(key);
    if (existing) return existing;
    const root = this.project(slug);
    const ref = resolveScene(root, name);
    if (!ref) throw new SceneNotFound(`no scene "${name}" in ${slug}`);
    const entry: Live = { key, slug, root, ref, listeners: new Set(), watchers: new Map(), names: new Map(), version: 0 };
    this.live.set(key, entry);
    this.reload(entry, { log: false });
    return entry;
  }

  /** The scene as a page would get it now. Throws SceneNotFound. */
  snapshot(slug: string, name: string): ScenePush {
    const entry = this.open(slug, name);
    const push = entry.push!;
    if (!entry.listeners.size) this.close(entry); // nobody is watching: don't keep watches open
    return push;
  }

  /** Calls `listener` with the scene now, and again on every change, until the returned function is called. */
  subscribe(slug: string, name: string, listener: Listener): () => void {
    const entry = this.open(slug, name);
    entry.listeners.add(listener);
    listener(entry.push!);
    return () => {
      entry.listeners.delete(listener);
      if (!entry.listeners.size) this.close(entry);
    };
  }

  /** Writes edits through the scene writer, as `who`, and pushes the result at once. */
  write(slug: string, name: string, edits: Edit[], who: Who): { changes: Change[]; warnings: string[] } {
    const entry = this.open(slug, name);
    try {
      const result = writeScene(entry.root, entry.ref, edits, who);
      // Push now rather than wait for the watcher, which then finds nothing new.
      this.reload(entry, { log: false });
      this.emit(entry, entry.push!);
      if (result.changes.length) this.emit(entry, { type: "log", project: slug, scene: name, entries: readLog(entry.root, entry.ref).slice(-result.changes.length) });
      return result;
    } finally {
      if (!entry.listeners.size) this.close(entry);
    }
  }

  close(entry?: Live) {
    const entries = entry ? [entry] : [...this.live.values()];
    for (const e of entries) {
      clearTimeout(e.timer);
      for (const w of e.watchers.values()) w.close();
      this.live.delete(e.key);
    }
  }

  private emit(entry: Live, message: HubMessage) {
    for (const listener of entry.listeners) {
      try {
        listener(message);
      } catch {
        // one broken page doesn't stop the others
      }
    }
  }

  private schedule(entry: Live) {
    clearTimeout(entry.timer);
    entry.timer = setTimeout(() => {
      if (this.live.get(entry.key) !== entry) return;
      const before = entry.push?.errors.join("\n");
      this.reload(entry, { log: true });
      // The echo of a write already pushed, or a save that changed nothing.
      if (!entry.push!.changed.length && entry.push!.errors.join("\n") === before) return;
      this.emit(entry, entry.push!);
    }, this.debounceMs);
  }

  /** Reads the scene again and builds the push. With `log`, a change no one logged is logged as the agent's. */
  private reload(entry: Live, { log }: { log: boolean }) {
    let loaded: LoadedScene | undefined;
    let readError: string | undefined;
    try {
      loaded = loadScene(entry.root, entry.ref);
    } catch (e) {
      readError = `${entry.ref.rel}: ${(e as NodeJS.ErrnoException).code === "ENOENT" ? "the file is gone" : (e as Error).message}`;
    }
    const errors = readError ? [readError] : loaded!.problems.filter((p) => p.level === "error").map((p) => problemLine(entry.ref, p));
    let changed: string[] = [];
    const filesChanged = (prev: LoadedScene | undefined, next: LoadedScene) =>
      next.files.filter((f) => prev?.files.find((p) => p.file === f.file)?.mtime !== f.mtime).map((f) => f.ref);

    if (loaded?.scene) {
      const diff = entry.last ? diffScenes(entry.last.raw, loaded.raw) : [];
      changed = [...diff.map((c) => c.path), ...(entry.last ? filesChanged(entry.last.loaded, loaded).map((r) => `file:${r}`) : [])];
      if (log && diff.length) {
        const now = new Date();
        const fresh = unlogged(entry.root, entry.ref, diff, now);
        if (fresh.length) {
          const entries = fresh.map((c) => ({ ...c, who: "agent" as const, at: now.toISOString() }));
          appendLog(entry.root, entry.ref, entries);
          this.emit(entry, { type: "log", project: entry.slug, scene: entry.ref.name, entries });
        }
      }
      entry.last = { raw: loaded.raw, data: loaded.scene, loaded };
    }
    const shown = entry.last;
    entry.version++;
    entry.push = {
      type: "scene",
      project: entry.slug,
      scene: entry.ref.name,
      file: entry.ref.rel,
      version: entry.version,
      data: shown?.data,
      raw: shown?.raw,
      warnings: shown ? shown.loaded.problems.filter((p) => p.level === "warn") : [],
      errors,
      files: Object.fromEntries(
        (shown?.loaded.files ?? []).map((f) => [
          f.ref,
          { url: fileUrl(entry.slug, path.relative(entry.root, f.file)), mtime: f.mtime },
        ]),
      ),
      changed,
      log: readLog(entry.root, entry.ref).slice(-LOG_TAIL),
    };
    this.rewatch(entry, loaded);
  }

  /** Watches the folder of the scene file and of every file it names. */
  private rewatch(entry: Live, loaded: LoadedScene | undefined) {
    const wanted = new Map<string, Set<string>>();
    const add = (file: string) => {
      const dir = path.dirname(file);
      if (!wanted.has(dir)) wanted.set(dir, new Set());
      wanted.get(dir)!.add(path.basename(file));
    };
    add(entry.ref.file);
    for (const f of (loaded ?? entry.last?.loaded)?.files ?? []) add(f.file);
    entry.names = wanted;
    for (const [dir, w] of entry.watchers) {
      if (!wanted.has(dir)) {
        w.close();
        entry.watchers.delete(dir);
      }
    }
    for (const dir of wanted.keys()) {
      if (entry.watchers.has(dir)) continue;
      try {
        const w = watch(dir, (_event, filename) => {
          if (filename && entry.names.get(dir)?.has(filename.toString())) this.schedule(entry);
        });
        w.on("error", () => {
          w.close();
          entry.watchers.delete(dir);
        });
        entry.watchers.set(dir, w);
      } catch {
        // The folder doesn't exist (yet): the file shows as missing, and the
        // scene file's own watch picks up a fix that points elsewhere.
      }
    }
  }
}

/** Where the page fetches a project file: a GLB, a texture, an HDRI. */
export function fileUrl(slug: string, rel: string): string {
  return `/api/projects/${encodeURIComponent(slug)}/files/${rel.split(path.sep).map(encodeURIComponent).join("/")}`;
}
