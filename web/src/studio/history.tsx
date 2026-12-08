// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Julia Valenti

// A scene's versions in the studio (0.1.4): the History tab beside Properties, the
// same list as a model's versions, and the bar over the viewport while an older
// version is open, read-only, with Restore to here.

import { useEffect, useState } from "react";
import { RotateCcw } from "lucide-react";
import { VersionRow, VersionTag } from "@/components/version-row";
import { fetchSceneVersions } from "@/lib/api";
import type { SceneVersion } from "@/scene/versions";

/** A scene's versions, oldest first, read again whenever `changed` does (each push of the scene). */
export function useSceneVersions(project: string, scene: string, changed: unknown): { versions?: SceneVersion[]; error?: string } {
  const [got, setGot] = useState<{ key: string; versions?: SceneVersion[]; error?: string }>();
  const key = `${project}/${scene}`;
  useEffect(() => {
    let live = true;
    fetchSceneVersions(project, scene).then(
      (versions) => live && setGot({ key, versions }),
      (e: unknown) => live && setGot({ key, error: e instanceof Error ? e.message : String(e) }),
    );
    return () => {
      live = false;
    };
  }, [project, scene, key, changed]);
  return got?.key === key ? got : {};
}

/** Who made a version, as the list says it. */
function whoOf(ver: SceneVersion): { agent: boolean | null; who: string } {
  if (ver.original) return { agent: null, who: "Original file" };
  if (ver.from === "disk") return { agent: null, who: "Changed outside Geumul" };
  if (ver.by?.startsWith("agent:")) return { agent: true, who: `@${ver.by.slice(6)}` };
  if (ver.by === "agent") return { agent: true, who: "an agent" };
  if (ver.by === null) return { agent: null, who: "someone" };
  return { agent: false, who: "you" };
}

export function SceneHistory({ versions, error, open, onOpen }: {
  versions?: SceneVersion[];
  error?: string;
  /** The version open; undefined for the newest. */
  open?: number;
  /** Opens a version; undefined goes back to the newest. */
  onOpen: (v: number | undefined) => void;
}) {
  if (error) return <p role="alert" className="px-3 py-2 text-micro text-red">{error}</p>;
  if (!versions) return <p className="px-3 py-2 text-micro text-faint">Reading the history…</p>;
  if (!versions.length) return <p className="px-3 py-2 text-micro text-faint">No versions yet. Each save makes one.</p>;
  const newest = versions[versions.length - 1].v;
  const list = [...versions].reverse();
  return (
    <div className="min-h-0 flex-1 overflow-y-auto py-2">
      <p className="px-3 pb-2 text-micro text-faint">
        Newest first. <kbd className="font-mono">[</kbd> <kbd className="font-mono">]</kbd> step through them.
      </p>
      <ol aria-label="Versions">
        {list.map((ver, i) => {
          const { agent, who } = whoOf(ver);
          return (
            <VersionRow key={ver.v} v={ver.v} agent={agent} who={who} at={ver.at ? Date.parse(ver.at) : NaN} note={ver.original ? "The file before its first change in Geumul" : ver.note}
              current={(open ?? newest) === ver.v} rail={i < list.length - 1}
              onSelect={() => onOpen(ver.v === newest ? undefined : ver.v)}
              tag={ver.undoes ? <VersionTag>undoes {ver.undoes}</VersionTag> : ver.from && ver.from !== "disk" ? <VersionTag>from {ver.from}</VersionTag> : undefined}
              meta={ver.original && !ver.thread ? undefined : (
                <>
                  {!ver.original && <span className="tabular-nums">{ver.made ? "made the scene" : ver.changes === 1 ? "1 change" : `${ver.changes} changes`}</span>}
                  {ver.thread && <span className="truncate">in #{ver.thread.room}</span>}
                </>
              )} />
          );
        })}
      </ol>
    </div>
  );
}

/** Over the viewport while an older version is open: which, Restore to here, and the way back. */
export function OldVersionBar({ v, count, restoring, error, onRestore, onNewest }: {
  v: number;
  count: number;
  restoring: boolean;
  error?: string;
  onRestore: () => void;
  onNewest: () => void;
}) {
  return (
    // a pill at the top, as the shot camera bar is: clear of the viewport's rail
    <div role="region" aria-label="An older version" className="pointer-events-auto absolute top-2 left-1/2 z-10 flex max-w-[calc(100%-7rem)] -translate-x-1/2 items-center whitespace-nowrap gap-2 rounded-lg border border-border bg-bg/90 py-1 pr-1 pl-2.5 text-label shadow-md backdrop-blur">
      <span className="font-mono font-semibold whitespace-nowrap">v{v} of {count}</span>
      {error && <span role="alert" className="min-w-0 truncate text-micro text-red">{error}</span>}
      <span className="flex items-center gap-1.5">
        <button type="button" onClick={onRestore} disabled={restoring}
          className="inline-flex h-7 items-center gap-1.5 rounded-md bg-accent px-2.5 text-micro font-medium text-accent-foreground hover:opacity-90 disabled:opacity-50">
          <RotateCcw className="size-3.5" />
          Restore to here
        </button>
        <button type="button" onClick={onNewest} className="inline-flex h-7 items-center rounded-md border border-border px-2.5 text-micro text-muted-foreground hover:bg-hairline hover:text-text">
          Back to the newest
        </button>
      </span>
    </div>
  );
}
