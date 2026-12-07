// The studio's timeline for a scene's feed (#111): Live, or a recorded run
// to play and scrub. Shown only when the scene has a run or a feed coming in.

import { Pause, Play } from "lucide-react";
import { Select } from "@/components/ui/select";
import type { RunSummary } from "@/lib/api.ts";
import type { FeedState } from "./use-feed.ts";

const secs = (t: number) => `${t.toFixed(1)} s`;

/** A run by when it started, in local time: "04:31:05", or "Dec 6, 04:31" on another day. */
export function runLabel(r: RunSummary, now = new Date()): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2})-(\d{2})-(\d{2})Z(?:-(\d+))?$/.exec(r.run);
  if (!m) return r.run;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]));
  const sameDay = d.toDateString() === now.toDateString();
  const time = d.toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false });
  const label = sameDay ? time : `${d.toLocaleDateString("en-US", { month: "short", day: "numeric" })}, ${time.slice(0, 5)}`;
  return m[7] ? `${label} (${m[7]})` : label;
}

export function FeedBar({ feed }: { feed: FeedState }) {
  const { runs, showing, live, replay } = feed;
  if (!runs.length && !live) return null;
  return (
    <div className="absolute bottom-3 left-1/2 z-10 flex w-[min(560px,calc(100%-24px))] -translate-x-1/2 items-center gap-2 rounded-lg border border-border bg-surface/95 px-2 py-1.5 text-label shadow-sm backdrop-blur">
      <Select aria-label="Run" value={showing} onChange={(e) => feed.show(e.target.value)} size="xs">
        <option value="live">Live</option>
        {runs.map((r) => (
          <option key={r.run} value={r.run}>
            {runLabel(r)}
            {r.recording ? " (recording)" : ""}
          </option>
        ))}
      </Select>
      {showing === "live" ? (
        live ? (
          <span className="flex items-center gap-1.5 font-mono text-label tabular-nums">
            <span className="size-2 rounded-full bg-red" aria-hidden />
            {secs(live.t)}
          </span>
        ) : (
          <span className="text-muted-foreground">No live feed</span>
        )
      ) : replay?.error ? (
        <span className="truncate text-red">{replay.error}</span>
      ) : (
        <>
          <button type="button" aria-label={replay?.playing ? "Pause" : "Play"} onClick={feed.toggle} disabled={!replay || replay.loading}
            className="btn-accent flex size-7 flex-shrink-0 items-center justify-center rounded-md disabled:opacity-50">
            {replay?.playing ? <Pause className="size-3.5" /> : <Play className="size-3.5" />}
          </button>
          <input type="range" aria-label="Time in the run" className="min-w-0 flex-1 accent-[var(--accent)]"
            min={replay?.span[0] ?? 0} max={replay?.span[1] ?? 0} step="any" value={replay?.t ?? 0}
            disabled={!replay || replay.loading} onChange={(e) => feed.scrub(Number(e.target.value))} />
          <span className="flex-shrink-0 font-mono text-label tabular-nums">
            {replay ? `${secs(replay.t)} / ${secs(replay.span[1])}` : ""}
          </span>
        </>
      )}
    </div>
  );
}
