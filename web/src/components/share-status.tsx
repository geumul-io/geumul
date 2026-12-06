// The shared door, as the status bar says it: while `geumul share` has it open,
// "Shared with 2" with a "Stop sharing" button that shuts it. Opening it is the CLI's alone.

import { useCallback, useEffect, useState } from "react";

import { Tooltip } from "@/components/ui/tooltip";
import { useServerStatus } from "@/lib/live";

/** GET /api/share. */
export interface ShareState {
  open: boolean;
  /** Where agents reach it: http://10.8.0.5:5180. Null while shut. */
  url: string | null;
  /** The shared projects' slugs, or "*" for every one. */
  projects: string[] | "*";
  /** The keys' names: each is who the change log says made a change. */
  keys: string[];
  /** The keys can't be used (share.json readable by others), so nobody comes in. */
  problem?: string;
}

/** How often the bar asks, so a `geumul share` run in a terminal shows up. */
const POLL_MS = 5000;

async function fetchShare(): Promise<ShareState | null> {
  const r = await fetch("/api/share", { cache: "no-store" });
  return r.ok ? ((await r.json()) as ShareState) : null;
}

export function useShare(): { state: ShareState | null; stop: () => Promise<void> } {
  const live = useServerStatus() === "live";
  const [state, setState] = useState<ShareState | null>(null);

  useEffect(() => {
    if (!live) return;
    let current = true;
    const ask = () =>
      fetchShare().then(
        (got) => current && setState(got),
        () => current && setState(null),
      );
    void ask();
    const timer = setInterval(() => void ask(), POLL_MS);
    window.addEventListener("focus", ask);
    return () => {
      current = false;
      clearInterval(timer);
      window.removeEventListener("focus", ask);
    };
  }, [live]);

  const stop = useCallback(async () => {
    try {
      const r = await fetch("/api/share/stop", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
      if (r.ok) setState((await r.json()) as ShareState);
    } catch {
      // the server's gone, and the door with it
    }
  }, []);

  return { state: live ? state : null, stop };
}

/** "lead", "lead and coder", "lead, coder and design". */
const names = (keys: string[]) => (keys.length < 2 ? keys.join("") : `${keys.slice(0, -1).join(", ")} and ${keys[keys.length - 1]}`);

/** In the status bar while the door is open; nothing while it's shut. */
export function ShareMarker() {
  const { state, stop } = useShare();
  const [stopping, setStopping] = useState(false);
  if (!state?.open) return null;
  const what = state.projects === "*" ? "every project" : state.projects.join(", ");
  const help =
    state.problem ??
    (state.keys.length
      ? `${names(state.keys)} can open and change ${what} at ${state.url}. Their changes show their names.`
      : `Nobody can open ${what} yet: geumul share --key <name> lets someone in.`);
  return (
    <span className="flex items-center gap-1.5 border-r border-border pr-3" data-share={state.problem ? "problem" : "open"}>
      <Tooltip content={help} side="top" align="start">
        <span tabIndex={0} className="flex items-center gap-1.5 text-text outline-none focus-visible:underline">
          {/* the theme's yellow is deepened for text: brightened back to amber for a dot */}
          <span aria-hidden className={state.problem ? "size-2 rounded-full bg-red" : "size-2 rounded-full bg-yellow brightness-150 dark:brightness-100"} />
          {state.keys.length ? `Shared with ${state.keys.length}` : "Shared, nobody yet"}
        </span>
      </Tooltip>
      <Tooltip content="Stop sharing" side="top">
        <button
          type="button"
          aria-label="Stop sharing"
          disabled={stopping}
          onClick={() => {
            setStopping(true);
            void stop().finally(() => setStopping(false));
          }}
          className="rounded px-1.5 text-muted-foreground transition-colors outline-none hover:bg-hairline hover:text-text focus-visible:ring-2 focus-visible:ring-accent/40 disabled:opacity-40"
        >
          Stop
        </button>
      </Tooltip>
    </span>
  );
}
