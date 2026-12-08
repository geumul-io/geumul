// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Julia Valenti

// One version in a history list, a model's (the viewer's Versions) or a scene's (the
// studio's History): a dot on the rail, the version, who made it and when, its note,
// and a last line for what each list adds (a model's hash and size, a scene's changes).

import type { ReactNode } from "react";
import { Bot, User } from "lucide-react";
import { ago } from "@/lib/asset-model";
import { cn } from "@/lib/utils";

export function VersionRow({ v, agent, who, at, note, current = false, marked = false, tag, meta, rail, onSelect }: {
  v: number;
  /** Made by an agent (a robot), or by the person; null for neither (an edit seen afterwards). */
  agent: boolean | null;
  /** "@design", or "you". */
  who: string;
  /** Epoch ms. */
  at: number;
  note?: string;
  /** The version shown. */
  current?: boolean;
  /** A second version picked (the other side of a compare). */
  marked?: boolean;
  /** A word after who made it: "left", "from v4". */
  tag?: ReactNode;
  /** The last line. */
  meta?: ReactNode;
  /** Draw the rail down to the next row. */
  rail: boolean;
  onSelect: () => void;
}) {
  return (
    <li className="group relative">
      {rail && <span aria-hidden className="absolute top-5 bottom-0 left-[19px] w-px bg-border" />}
      <div
        role="button"
        tabIndex={0}
        aria-current={current || undefined}
        onClick={onSelect}
        onKeyDown={(e) => e.key === "Enter" && onSelect()}
        className={cn("relative mx-1 flex cursor-pointer gap-2.5 rounded-md py-1.5 pr-2 pl-2.5", current ? "bg-accent-soft" : marked ? "bg-muted" : "hover:bg-hairline")}
      >
        <span className={cn("relative mt-1 size-2.5 flex-shrink-0 rounded-full border-2", current ? "border-accent bg-accent" : marked ? "border-text bg-bg" : "border-border2 bg-bg")} />
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-1.5 text-label">
            <span className="font-mono font-semibold">v{v}</span>
            {agent === true ? <Bot className="size-3 text-muted-foreground" /> : agent === false ? <User className="size-3 text-muted-foreground" /> : null}
            <span className="truncate text-muted-foreground">{who}</span>
            {tag}
            {Number.isFinite(at) && <span className="ml-auto flex-shrink-0 text-micro text-faint">{ago(at)}</span>}
          </span>
          {note && <span className="block text-micro text-muted-foreground">{note}</span>}
          {meta && <span className="mt-0.5 flex items-center gap-2 text-[11px] text-faint">{meta}</span>}
        </span>
      </div>
    </li>
  );
}

/** A small word beside who made a version. */
export function VersionTag({ children }: { children: ReactNode }) {
  return <span className="rounded bg-bg px-1 text-[11px] text-muted-foreground">{children}</span>;
}
