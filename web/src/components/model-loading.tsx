// What a model shows while it loads, wherever one is shown: its name and how
// far along it is ("robot-spot.glb · 4.2 of 7.9 MB"), then "Preparing", and if
// it fails, why, with a way to try again. It sits over the model's picture.

import { RotateCw, TriangleAlert } from "lucide-react";
import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { progressText, type Progress } from "@/lib/fetch-progress";
import { cn } from "@/lib/utils";

export type LoadPhase =
  | { phase: "fetching"; progress: Progress }
  /** A scene's models, counted: "12 of 54 loaded". */
  | { phase: "counting"; done: number; total: number }
  | { phase: "preparing" }
  | { phase: "failed"; reason: string }
  | { phase: "ready" };

export function LoadingCard({ name, state, onRetry, detail, className }: {
  name: string;
  state: LoadPhase;
  onRetry?: () => void;
  /** More to say under the line: the studio's list of what failed. */
  detail?: ReactNode;
  className?: string;
}) {
  if (state.phase === "ready") return null;
  const failed = state.phase === "failed";
  const fraction =
    state.phase === "fetching" && state.progress.total ? Math.min(1, state.progress.loaded / state.progress.total)
    : state.phase === "counting" && state.total ? state.done / state.total
    : undefined;
  return (
    <div role={failed ? "alert" : "status"} aria-live="polite" data-model-loading={state.phase}
      className={cn("pointer-events-auto flex w-72 max-w-[calc(100%-2rem)] flex-col gap-2 rounded-lg border border-border bg-bg/90 px-3 py-2.5 shadow-md backdrop-blur", className)}>
      <div className="flex min-w-0 items-baseline gap-2 text-label">
        {failed && <TriangleAlert className="size-3.5 flex-shrink-0 self-center text-red" />}
        <span className="min-w-0 truncate font-medium text-text">{name}</span>
        <span className="ml-auto flex-shrink-0 font-mono text-micro text-muted-foreground tabular-nums">
          {state.phase === "fetching" ? progressText(state.progress) : state.phase === "counting" ? `${state.done.toLocaleString()} of ${state.total.toLocaleString()} loaded` : state.phase === "preparing" ? "Preparing…" : ""}
        </span>
      </div>
      {!failed && (
        <div className="h-1 overflow-hidden rounded-full bg-hairline" role="progressbar" aria-label={`Loading ${name}`}
          aria-valuemin={0} aria-valuemax={100} aria-valuenow={fraction === undefined ? undefined : Math.round(fraction * 100)}>
          <div className={cn("h-full rounded-full bg-accent", (fraction === undefined || state.phase === "preparing") && "loading-slide w-1/3")}
            style={fraction !== undefined && state.phase !== "preparing" ? { width: `${fraction * 100}%` } : undefined} />
        </div>
      )}
      {failed && (
        <>
          <p className="text-micro text-muted-foreground">{state.reason}</p>
          {onRetry && (
            <Button size="xs" variant="outline" onClick={onRetry} className="self-start">
              <RotateCw className="size-3" />Try again
            </Button>
          )}
        </>
      )}
      {detail}
    </div>
  );
}
