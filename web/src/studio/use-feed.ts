// A scene's feed in the studio (#111): the live pose from `geumul feed`, or a
// recorded run replayed with a scrubber. Either way the viewport gets a Pose
// to lay over the scene's own positions (SceneView.setPose); the file never
// changes. The server's side is geumul-cli's server/feeds.py.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { fetchRun, fetchRuns, type RunSummary } from "@/lib/api.ts";
import { useLive } from "@/lib/live.tsx";
import { poseAt, poseOf, tracks, type FeedFrame, type Pose, type Tracks } from "@/scene/feed.ts";
import type { PosePush } from "@/scene/live.ts";

export interface FeedState {
  /** What the viewport lays over the scene, or null for the scene as its file has it. */
  pose: Pose | null;
  runs: RunSummary[];
  /** "live", or the id of the run being replayed. */
  showing: string;
  show: (what: string) => void;
  /** The live feed's run and t, while one is coming in. */
  live?: { run: string; t: number };
  /** The run being replayed: its span, the time shown, and whether it plays. */
  replay?: { span: [number, number]; t: number; playing: boolean; loading: boolean; error?: string };
  scrub: (t: number) => void;
  toggle: () => void;
}

export function useFeed(project: string, scene: string, units: string | undefined): FeedState {
  const { subscribe } = useLive();
  const [runs, setRuns] = useState<RunSummary[]>([]);
  const [showing, setShowing] = useState("live");
  const [live, setLive] = useState<PosePush>();
  const [run, setRun] = useState<{ id: string; tracks?: Tracks; error?: string }>();
  const [t, setTState] = useState(0);
  const tRef = useRef(0);
  const setT = useCallback((v: number) => {
    tRef.current = v;
    setTState(v);
  }, []);
  const [playing, setPlaying] = useState(false);

  const refresh = useCallback(() => {
    void fetchRuns(project, scene).then(setRuns, () => setRuns([]));
  }, [project, scene]);

  useEffect(() => {
    setShowing("live");
    setLive(undefined);
    refresh();
  }, [refresh]);

  // The live socket: the newest pose while a feed comes in; its end puts the scene back.
  const knownRun = useRef<string | undefined>(undefined);
  useEffect(
    () =>
      subscribe((m) => {
        if (m.project !== project || m.scene !== scene) return;
        if (m.type === "pose") {
          const p = m as unknown as PosePush;
          setLive(p);
          if (knownRun.current !== p.run) {
            knownRun.current = p.run;
            refresh();
          }
        } else if (m.type === "run-end") {
          setLive((l) => (l && l.run === m.run ? undefined : l));
          knownRun.current = undefined;
          refresh();
        }
      }),
    [subscribe, project, scene, refresh],
  );

  // A run picked for replay: its frames, read once.
  const units_ = units ?? "m";
  useEffect(() => {
    if (showing === "live") {
      setRun(undefined);
      setPlaying(false);
      return;
    }
    let gone = false;
    setRun({ id: showing });
    setPlaying(false);
    fetchRun(project, scene, showing).then(
      (frames: FeedFrame[]) => {
        if (gone) return;
        const tr = tracks(frames, units_);
        setRun({ id: showing, tracks: tr });
        setT(tr.span[0]);
      },
      (e: Error) => !gone && setRun({ id: showing, error: e.message }),
    );
    return () => void (gone = true);
  }, [project, scene, showing, units_, setT]);

  // Playing: t follows the clock, in the feed's own seconds, and stops at the end.
  const span = run?.tracks?.span;
  useEffect(() => {
    if (!playing || !span) return;
    let last = performance.now();
    let frame = requestAnimationFrame(function step(now) {
      const next = Math.min(tRef.current + (now - last) / 1000, span[1]);
      last = now;
      setT(next);
      if (next >= span[1]) setPlaying(false);
      else frame = requestAnimationFrame(step);
    });
    return () => cancelAnimationFrame(frame);
  }, [playing, span, setT]);

  const pose = useMemo(() => {
    if (showing === "live") return live ? poseOf(live, units_) : null;
    return run?.tracks ? poseAt(run.tracks, t) : null;
  }, [showing, live, run, t, units_]);

  const scrub = useCallback(
    (to: number) => {
      if (!span) return;
      setT(Math.min(span[1], Math.max(span[0], to)));
    },
    [span, setT],
  );
  const toggle = useCallback(() => {
    if (!span) return;
    // playing from the end starts again
    if (!playing && tRef.current >= span[1]) setT(span[0]);
    setPlaying(!playing);
  }, [span, playing, setT]);

  return {
    pose,
    runs,
    showing,
    show: setShowing,
    live: live && { run: live.run, t: live.t },
    replay: run && { span: span ?? [0, 0], t, playing, loading: !run.tracks && !run.error, error: run.error },
    scrub,
    toggle,
  };
}
