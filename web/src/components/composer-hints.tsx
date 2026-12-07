// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Mycelium Contributors
//
// From mycelium-frontend/src/components/composer-hints.tsx (mycelium-io/mycelium
// 93221371), for the thread panel's composer: the list of what the word being
// typed can be (its @mentions), the mention mode line, and the working dot.
// Changed for geumul: the Signature (for commands) is left out.

import type { MentionMode } from "@/lib/mentions";
import { cn } from "@/lib/utils";

/** A normalized popover row, so rendering is uniform across every source. */
export interface Candidate {
  /** Stable React key. */
  id: string;
  /** The full token written into the input on select, e.g. `@bob`, `[[decisions/db]]`, `from:avery`. */
  insert: string;
  /** Part of a word (a folder, a field name): inserted without the trailing space, so completing goes on. */
  open?: boolean;
  /** Monospace accent label (the token itself), or a person's name. */
  primary: string;
  /** The label is a person's name, set as text rather than as a token. */
  named?: boolean;
  /** Dim qualifier (adapter, "memory", "skill"). */
  secondary: string;
  /** Optional trailing description. */
  tertiary?: string;
  /** A member mid-turn, which a plain `@` reaches only when its turn ends. */
  working?: boolean;
  /** What to insert instead to interrupt it (`@!name`), offered beside the row. */
  interrupt?: string;
}

/**
 * One grid for every row, so the names share a column and what each does
 * starts at the same place whatever the name's length; the kind (command,
 * skill, the argument) sits quietly at the right edge, and only when the rows
 * differ in it — five rows all saying "command" is noise.
 */
export function CandidateList({
  candidates,
  highlight,
  onPick,
  onHover,
  label,
  dense = false,
  mode = null,
}: {
  candidates: Candidate[];
  highlight: number;
  onPick: (candidate: Candidate) => void;
  onHover: (index: number) => void;
  label?: string;
  /** Tighter rows, for a list scanned at a glance (emoji). */
  dense?: boolean;
  /** What the mention being typed does, when it isn't a plain `@`. */
  mode?: MentionMode | null;
}) {
  const mixedKinds = new Set(candidates.map((c) => c.secondary)).size > 1;
  return (
    <div
      aria-label={label}
      className="grid grid-cols-[auto_minmax(0,1fr)_auto] overflow-hidden rounded-xl border border-border bg-elevated p-1 shadow-xl"
    >
      {/* The composer says the mode aloud from a live region of its own,
          which exists before the mode turns on, as a live region must. */}
      {mode && (
        <div
          data-testid="mention-mode"
          className="col-span-full flex items-baseline gap-2 px-2.5 pt-1 pb-1.5 text-micro"
        >
          <span
            className={cn(
              "font-semibold uppercase tracking-wide",
              mode.tone === "warn" ? "text-yellow" : "text-muted-foreground",
            )}
          >
            {mode.label}
          </span>
          <span className="text-muted-foreground">{mode.about}</span>
        </div>
      )}
      {candidates.map((c, i) => (
        <button
          key={c.id}
          type="button"
          onMouseDown={(e) => {
            // mouseDown so the input keeps focus through the click
            e.preventDefault();
            onPick(c);
          }}
          onMouseEnter={() => onHover(i)}
          className={cn(
            "col-span-full grid grid-cols-subgrid items-baseline gap-x-3 rounded-lg px-2.5 text-left transition-colors",
            dense ? "py-0.5 leading-tight" : "py-1.5",
            i === highlight ? "bg-surface" : "hover:bg-surface/60",
          )}
        >
          <span
            className={cn(
              "max-w-56 truncate",
              dense ? "text-micro" : "text-label",
              c.named ? "text-text" : "font-mono text-accent",
            )}
          >
            {c.working && <WorkingDot />}
            {c.primary}
          </span>
          <span className={cn("min-w-0 truncate text-muted-foreground", dense ? "text-[11px]" : "text-micro")}>
            {c.working ? "Working" : c.tertiary}
          </span>
          <span className="flex max-w-40 items-baseline justify-end gap-2 truncate text-right text-micro text-muted-foreground/70">
            {mixedKinds && c.secondary}
            {c.interrupt && (
              <span
                role="button"
                tabIndex={-1}
                title={`Interrupt ${c.interrupt.replace("@!", "@")}`}
                onMouseDown={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  onPick({ ...c, insert: c.interrupt as string });
                }}
                className="rounded px-1 font-mono text-accent hover:bg-accent-soft"
              >
                @!
              </span>
            )}
          </span>
        </button>
      ))}
    </div>
  );
}

/** The members panel's working dot, beside a name. */
export function WorkingDot() {
  return (
    <span className="relative mr-1.5 inline-flex size-2 translate-y-[-1px] items-center justify-center align-middle" aria-label="working">
      <span className="absolute size-2 rounded-full bg-yellow/40 motion-safe:animate-ping" />
      <span className="size-1.5 rounded-full bg-yellow" />
    </span>
  );
}
