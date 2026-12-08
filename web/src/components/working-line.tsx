// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Mycelium Contributors
//
// From Mycelium's components/responding-mark.tsx (SporeMark, Shimmer),
// components/agent-opener.tsx (RespondingNames) and components/event-stream.tsx
// (RespondingRow, RespondingLine). Changed for geumul: it sits over the thread
// panel's composer, so "here" is the thread the panel shows (the channel
// too), and a turn elsewhere names its task, or the room's channel, and opens
// it in the panel; a handle is plain text, as Mycelium draws one it can't open.

import { useEffect, useRef, type ReactNode } from "react";
import { MessageSquare } from "lucide-react";
import { splitActivity, type Responding } from "@/lib/working";

/** A spore's life, one glyph a frame: a dot that swells to a ring, bursts into
 *  a star, and settles back to a dot. */
export const SPORE_FRAMES = ["·", "∙", "•", "∘", "○", "◌", "◍", "✺", "✹", "✸", "✷", "✶", "✦", "∗"] as const;

/** What a spore shows when motion is reduced. */
export const SPORE_STILL = "•";

const FRAME_MS = 110;

// Every spore on screen steps from one timer, which runs only while one is
// mounted, and writes its glyph straight to the element: several agents
// responding at once costs one interval and no React renders.
const spores = new Set<{ el: HTMLElement; offset: number }>();
let timer: ReturnType<typeof setInterval> | null = null;
let step = 0;

function tick() {
  step += 1;
  for (const s of spores) s.el.textContent = SPORE_FRAMES[(step + s.offset) % SPORE_FRAMES.length];
}

function reducedMotion(): boolean {
  return typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;
}

/** The mark before "… is working": a teal spore that grows and bursts while
 *  an agent works. Still, as a dot, when motion is reduced. `offset` staggers
 *  two rows so they don't beat in step. */
export function SporeMark({ offset = 0 }: { offset?: number }) {
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el || reducedMotion()) return;
    const entry = { el, offset };
    spores.add(entry);
    el.textContent = SPORE_FRAMES[(step + offset) % SPORE_FRAMES.length];
    if (!timer) timer = setInterval(tick, FRAME_MS);
    return () => {
      spores.delete(entry);
      if (spores.size === 0 && timer) {
        clearInterval(timer);
        timer = null;
      }
    };
  }, [offset]);
  return (
    <span
      ref={ref}
      aria-hidden
      data-testid="spore-mark"
      // Lifted a pixel so the glyphs sit on the middle of the words' lowercase
      // letters rather than just below it.
      className="inline-block w-3.5 flex-shrink-0 -translate-y-px text-center font-mono text-[13px] leading-none"
      style={{ color: "var(--accent)" }}
    >
      {SPORE_STILL}
    </span>
  );
}

/** Words with a soft light sweeping across them, for a line about work in
 *  progress. Plain text when motion is reduced (`.responding-shimmer`). */
export function Shimmer({ children, className }: { children: ReactNode; className?: string }) {
  return <span className={`responding-shimmer ${className ?? ""}`}>{children}</span>;
}

/** Who is responding, "@x" / "@x and @y" / "@x, @y and 2 others". */
export function RespondingNames({ group }: { group: Responding[] }) {
  const named = group.length > 2 ? group.slice(0, 2) : group;
  const more = group.length - named.length;
  return (
    <>
      {named.map((r, i) => (
        <span key={r.handle}>
          {i > 0 && (more > 0 ? ", " : " and ")}@{r.handle}
        </span>
      ))}
      {more > 0 && ` and ${more} ${more === 1 ? "other" : "others"}`}
    </>
  );
}

/** One line of "who is responding": the system-notice scale the thread already
 *  speaks in, with a spore growing for a turn in flight. `offset` staggers the
 *  spores of several rows. */
function RespondingRow({ children, offset = 0 }: { children: ReactNode; offset?: number }) {
  return (
    <div className="flex items-center gap-2 py-0.5 text-micro text-muted-foreground">
      <SporeMark offset={offset} />
      <span className="flex min-w-0 items-center gap-1.5 truncate">{children}</span>
    </div>
  );
}

/** "@design is working…" over the composer, gone the moment the turn ends. A
 *  turn going into another thread says where instead, and opens it: "@design
 *  is working in <task>". `thread` is the one shown, null for the channel. */
export function WorkingLine({
  entries,
  room,
  thread,
  onOpenThread,
}: {
  entries: Responding[];
  room: string;
  thread: string | null;
  onOpenThread?: (thread: string | null) => void;
}) {
  const verb = (group: Responding[]) => (group.length === 1 ? "is" : "are");
  const { here, elsewhere } = splitActivity(entries, (t) => t === thread);
  if (!here.length && !elsewhere.size) return null;
  return (
    <div role="status" aria-live="polite" data-testid="working-line" className="relative flex flex-shrink-0 flex-col px-3 py-1 motion-safe:animate-in motion-safe:fade-in-0">
      {here.length > 0 && (
        <RespondingRow>
          <Shimmer className="truncate">
            <RespondingNames group={here} /> {verb(here)} working…
          </Shimmer>
        </RespondingRow>
      )}
      {[...elsewhere.entries()].map(([key, group], i) => {
        const title = key === "" ? `#${room}` : (group.find((r) => r.title)?.title ?? key);
        return (
          <RespondingRow key={key} offset={(i + 1) * 4}>
            <Shimmer className="truncate">
              <RespondingNames group={group} /> {verb(group)} working in
            </Shimmer>
            <button
              type="button"
              onClick={() => onOpenThread?.(key === "" ? null : key)}
              disabled={!onOpenThread}
              title={title}
              aria-label={`Open ${title}`}
              className="inline-flex max-w-[18rem] items-center gap-1 truncate rounded px-1 text-accent transition-colors enabled:hover:bg-accent-soft enabled:hover:underline disabled:cursor-default"
            >
              <MessageSquare className="size-3 shrink-0" strokeWidth={1.9} />
              <span className="truncate">{title}</span>
            </button>
          </RespondingRow>
        );
      })}
    </div>
  );
}
