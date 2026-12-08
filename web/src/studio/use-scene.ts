// The studio's scene: what the server pushes for it, plus Julia's edits in
// flight. While she drags a slider the value is previewed here, by running the
// same reader the CLI uses over the file with her value in it; when she lets
// go it's written to the file, and the server's next push takes over. Each
// write is a step Julia can undo and redo (undo.ts).

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { LogEntry } from "@/scene/changes.ts";
import type { ScenePush } from "@/scene/live.ts";
import { formatPath, setAt, type Path } from "@/scene/paths.ts";
import { checkScene } from "@/scene/validate.ts";
import type { Scene } from "@/scene/types.ts";
import { setSceneValues } from "@/lib/api";
import { useLive } from "@/lib/live";
import { History, slotAt, type WriteEdit } from "@/studio/undo";

export interface SceneState {
  push?: ScenePush;
  /** The scene to draw: the last push, with any edit in flight applied. */
  data?: Scene;
  /** Set when the server says there's no such scene. */
  missing?: string;
  log: LogEntry[];
  /** Why the last write didn't happen, until the next one. */
  writeError?: string;
  /** What a write said once: a JSON scene's first change made it USD, and where its JSON went. */
  converted?: string;
  /** Shows a value at once, without writing it (while a slider moves). */
  preview: (path: Path, value: unknown) => void;
  /** Writes a value to the scene file, as Julia's. */
  commit: (path: Path, value: unknown) => Promise<void>;
  /** Takes a key out of the scene file, as Julia's (a shot's track when its last key goes). */
  remove: (path: Path) => Promise<void>;
  /** Puts back the last value Julia wrote, or says why it can't. */
  undo: () => void;
  /** Writes again the value the last undo took back. */
  redo: () => void;
  canUndo: boolean;
  canRedo: boolean;
  /** What the last undo or redo did, or why it didn't, until the next write. */
  undoNote?: string;
  /** Tells the server where Julia's camera is, for `geumul render --camera studio`. */
  reportCamera: (camera: { position: [number, number, number]; target: [number, number, number]; fov: number }) => void;
}

const LOG_KEEP = 200;

export function useScene(project: string, scene: string): SceneState {
  const { status, send, subscribe } = useLive();
  const [push, setPush] = useState<ScenePush>();
  const [missing, setMissing] = useState<string>();
  const [log, setLog] = useState<LogEntry[]>([]);
  const [overlay, setOverlay] = useState<Record<string, { path: Path; value: unknown; since: number; committed?: boolean }>>({});
  const [writeError, setWriteError] = useState<string>();
  const [converted, setConverted] = useState<string | undefined>();
  const [undoNote, setUndoNote] = useState<string>();
  // Each scene keeps its own history while the page is open.
  const [histories] = useState(() => new Map<string, History>());
  const history = useMemo(() => {
    const key = `${project}/${scene}`;
    if (!histories.has(key)) histories.set(key, new History());
    return histories.get(key)!;
  }, [histories, project, scene]);
  /** Bumped when a history changes, so canUndo and canRedo are read again. */
  const [, setHistoryTick] = useState(0);
  const touched = useCallback(() => setHistoryTick((n) => n + 1), []);
  /** The file as it will be once the writes on their way land: the last push, with committed values over it. */
  const written = useRef<unknown>(undefined);

  useEffect(
    () =>
      subscribe((m) => {
        if (m.project !== project || m.scene !== scene) return;
        if (m.type === "scene") {
          const p = m as unknown as ScenePush;
          setPush(p);
          setMissing(undefined);
          setLog(p.log);
          // An edit in flight is done once the file holds its value.
          setOverlay((o) => {
            const left = Object.fromEntries(Object.entries(o).filter(([, e]) => JSON.stringify(valueAt(p.raw, e.path)) !== JSON.stringify(e.value)));
            return Object.keys(left).length === Object.keys(o).length ? o : left;
          });
        } else if (m.type === "log") {
          // After Julia's write the push's own log already has these lines, then they come again: keep one of each.
          setLog((l) => {
            const have = new Set(l.map((e) => JSON.stringify(e)));
            const fresh = (m.entries as LogEntry[]).filter((e) => !have.has(JSON.stringify(e)));
            return fresh.length ? [...l, ...fresh].slice(-LOG_KEEP) : l;
          });
        } else if (m.type === "scene-missing") {
          setMissing(String(m.error));
        }
      }),
    [subscribe, project, scene],
  );

  // Watch on every (re)connect: the server forgets a page's watch when its socket drops.
  useEffect(() => {
    if (status !== "live") return;
    send({ type: "watch", project, scene });
    return () => void send({ type: "unwatch" });
  }, [status, send, project, scene]);

  useEffect(() => {
    let raw = push?.raw;
    for (const e of Object.values(overlay)) if (e.committed) raw = setAt(raw, e.path, e.value);
    written.current = raw;
  }, [push, overlay]);

  /** Sends edits; on failure says why, drops their overlay and returns false. */
  const send_ = useCallback(
    async (edits: WriteEdit[], paths: Path[]) => {
      try {
        const { note } = await setSceneValues(project, scene, edits);
        if (note) setConverted(note);
        return true;
      } catch (e) {
        setWriteError((e as Error).message);
        setOverlay((o) => {
          const next = { ...o };
          for (const p of paths) delete next[formatPath(p)];
          return next;
        });
        return false;
      }
    },
    [project, scene],
  );

  const preview = useCallback((path: Path, value: unknown) => {
    setOverlay((o) => ({ ...o, [formatPath(path)]: { path, value, since: Date.now() } }));
  }, []);

  const commit = useCallback(
    async (path: Path, value: unknown) => {
      const step = history.record({ path, before: slotAt(written.current, path), after: { has: true, value } });
      touched();
      // At once, so a second write before the push comes back starts from this one.
      written.current = setAt(written.current, path, value);
      setOverlay((o) => ({ ...o, [formatPath(path)]: { path, value, since: Date.now(), committed: true } }));
      setWriteError(undefined);
      setUndoNote(undefined);
      if (!(await send_([{ path: formatPath(path), value }], [path])) && step) {
        history.forget(step);
        touched();
      }
    },
    [history, send_, touched],
  );

  const remove = useCallback(
    async (path: Path) => {
      const step = history.record({ path, before: slotAt(written.current, path), after: { has: false } });
      if (!step) return;
      touched();
      setWriteError(undefined);
      setUndoNote(undefined);
      // it goes from the scene when the file comes back without it
      if (!(await send_([{ path: formatPath(path), remove: true }], [path]))) {
        history.forget(step);
        touched();
      }
    },
    [history, send_, touched],
  );

  const replay = useCallback(
    async (direction: "undo" | "redo") => {
      const r = direction === "undo" ? history.undo(written.current) : history.redo(written.current);
      touched();
      if (!r) return;
      setWriteError(undefined);
      if ("refused" in r) {
        setUndoNote(r.refused);
        return;
      }
      const { edit, step } = r;
      setUndoNote(`${direction === "undo" ? "Undid" : "Redid"} ${edit.path}.`);
      // A value shows at once; a key taken out shows when the file comes back.
      if (!edit.remove) setOverlay((o) => ({ ...o, [edit.path]: { path: step.path, value: edit.value, since: Date.now(), committed: true } }));
      if (!(await send_([edit], [step.path]))) {
        history.unreplay(step, direction);
        touched();
      }
    },
    [history, send_, touched],
  );
  const undo = useCallback(() => void replay("undo"), [replay]);
  const redo = useCallback(() => void replay("redo"), [replay]);

  const data = useMemo(() => {
    const edits = Object.values(overlay);
    if (!push?.data || !edits.length) return push?.data;
    let raw = push.raw;
    for (const e of edits) raw = setAt(raw, e.path, e.value);
    // A value the reader refuses isn't shown; the field says why.
    return checkScene(raw).scene ?? push.data;
  }, [push, overlay]);

  const reportCamera = useCallback<SceneState["reportCamera"]>((camera) => void send({ type: "camera", project, scene, ...camera }), [send, project, scene]);

  return {
    push,
    data,
    missing,
    log,
    writeError,
    converted,
    preview,
    commit,
    remove,
    undo,
    redo,
    canUndo: history.canUndo,
    canRedo: history.canRedo,
    undoNote,
    reportCamera,
  };
}

function valueAt(root: unknown, path: Path): unknown {
  let node = root;
  for (const seg of path) {
    if (node === null || typeof node !== "object") return undefined;
    node = (node as Record<string | number, unknown>)[seg];
  }
  return node;
}
