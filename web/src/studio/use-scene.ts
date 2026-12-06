// The studio's scene: what the server pushes for it, plus Julia's edits in
// flight. While she drags a slider the value is previewed here, by running the
// same reader the CLI uses over the file with her value in it; when she lets
// go it's written to the file, and the server's next push takes over.
//
// With a variant, the studio shows that variant (its overrides laid over the
// base) and Julia's edits land in it: a change to materials.wire.baseColor is
// written to variants.B.materials.wire.baseColor.

import { useCallback, useEffect, useMemo, useState } from "react";
import type { LogEntry } from "@scene/changes.ts";
import type { ScenePush } from "@scene/live.ts";
import { formatPath, setAt, type Path } from "@scene/paths.ts";
import { checkScene, variantScene } from "@scene/validate.ts";
import type { Scene } from "@scene/types.ts";
import { setSceneValues } from "@/lib/api";
import { useLive } from "@/lib/live";

export interface SceneState {
  push?: ScenePush;
  /** The scene to draw: the last push, with any edit in flight applied (and the variant laid over it). */
  data?: Scene;
  /** The file as JSON, as `data` reads it: with a variant, the variant merged over the base. */
  raw?: unknown;
  /** Set when the server says there's no such scene. */
  missing?: string;
  log: LogEntry[];
  /** Why the last write didn't happen, until the next one. */
  writeError?: string;
  /** Shows a value at once, without writing it (while a slider moves). */
  preview: (path: Path, value: unknown) => void;
  /** Writes a value to the scene file, as Julia's. */
  commit: (path: Path, value: unknown) => Promise<void>;
  /** Tells the server where Julia's camera is, for `geumul render --camera studio`. */
  reportCamera: (camera: { position: [number, number, number]; target: [number, number, number]; fov: number }) => void;
}

const LOG_KEEP = 200;

export function useScene(project: string, scene: string, variant?: string): SceneState {
  const { status, send, subscribe } = useLive();
  const [push, setPush] = useState<ScenePush>();
  const [missing, setMissing] = useState<string>();
  const [log, setLog] = useState<LogEntry[]>([]);
  const [overlay, setOverlay] = useState<Record<string, { path: Path; value: unknown; since: number }>>({});
  const [writeError, setWriteError] = useState<string>();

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
          setLog((l) => [...l, ...(m.entries as LogEntry[])].slice(-LOG_KEEP));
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

  // Where an edit goes in the file: the base, or the variant on show.
  const inFile = useCallback((path: Path): Path => (variant ? ["variants", variant, ...path] : path), [variant]);

  const preview = useCallback(
    (shown: Path, value: unknown) => {
      const path = inFile(shown);
      setOverlay((o) => ({ ...o, [formatPath(path)]: { path, value, since: Date.now() } }));
    },
    [inFile],
  );

  const commit = useCallback(
    async (shown: Path, value: unknown) => {
      const path = inFile(shown);
      setOverlay((o) => ({ ...o, [formatPath(path)]: { path, value, since: Date.now() } }));
      setWriteError(undefined);
      try {
        await setSceneValues(project, scene, [{ path: formatPath(path), value }]);
      } catch (e) {
        setWriteError((e as Error).message);
        setOverlay((o) => {
          const next = { ...o };
          delete next[formatPath(path)];
          return next;
        });
      }
    },
    [project, scene, inFile],
  );

  const { data, raw } = useMemo(() => {
    if (!push?.data) return { data: undefined, raw: push?.raw };
    let raw = push.raw;
    for (const e of Object.values(overlay)) raw = setAt(raw, e.path, e.value);
    if (variant) {
      // A value the reader refuses isn't shown; the field says why.
      const read = variantScene(raw, variant) ?? variantScene(push.raw, variant);
      return read?.scene ? { data: read.scene, raw: read.raw } : { data: push.data, raw: push.raw };
    }
    if (raw === push.raw) return { data: push.data, raw };
    const scene = checkScene(raw).scene;
    return scene ? { data: scene, raw } : { data: push.data, raw: push.raw };
  }, [push, overlay, variant]);

  const reportCamera = useCallback<SceneState["reportCamera"]>((camera) => void send({ type: "camera", project, scene, ...camera }), [send, project, scene]);

  return { push, data, raw, missing, log, writeError, preview, commit, reportCamera };
}

function valueAt(root: unknown, path: Path): unknown {
  let node = root;
  for (const seg of path) {
    if (node === null || typeof node !== "object") return undefined;
    node = (node as Record<string | number, unknown>)[seg];
  }
  return node;
}
