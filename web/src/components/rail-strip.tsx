// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Mycelium Contributors
//
// From Mycelium's components/room-inspector.tsx, its collapsed rail: "a slim
// strip of the tab icons; clicking one expands to it". Changed for geumul: one
// strip holds several columns' icons (the studio's Properties, History and the
// threads share the right one), an open column's icon is lit, and the button at
// the top shows every column on its side. Words are "Show"/"Hide", as geumul's
// panels say (room memory copy/settled-words).

import { PanelLeftClose, PanelLeftOpen, PanelRightClose, PanelRightOpen, type LucideIcon } from "lucide-react";
import { Tooltip } from "@/components/ui/tooltip";
import { iconButtonClass } from "@/components/ui/icon-button";
import { cn } from "@/lib/utils";

export interface StripItem {
  id: string;
  label: string;
  icon: LucideIcon;
  open: boolean;
  /** What's going on in the column: a working dot on its icon, and this in its tooltip. */
  busy?: string;
  onClick: () => void;
}

const button = "relative flex size-6 items-center justify-center rounded transition-colors hover:bg-hairline hover:text-text";

/** A column folded to its icons: the strip's width is the sidebar's folded strip's (w-12). */
export function RailStrip({ side, label, items, onShowAll }: { side: "left" | "right"; label: string; items: StripItem[]; onShowAll: () => void }) {
  const Open = side === "left" ? PanelLeftOpen : PanelRightOpen;
  const tip = side === "left" ? "right" : "left";
  return (
    <aside
      aria-label={label}
      data-rail-strip={side}
      className={cn(
        "flex w-12 flex-none flex-col items-center gap-0.5 overflow-hidden border-border bg-surface/40 pt-1",
        side === "left" ? "border-r" : "border-l",
      )}
    >
      <Tooltip content={`Show ${label.toLowerCase()} (\\)`} side={tip}>
        <button type="button" onClick={onShowAll} aria-label={`Show ${label.toLowerCase()}`} className={cn(button, "text-muted-foreground")}>
          <Open className="size-3.5" />
        </button>
      </Tooltip>
      <div className="my-1 h-px w-4 bg-border" />
      {items.map(({ id, label: name, icon: Icon, open, busy, onClick }) => (
        <Tooltip key={id} content={`${open ? "Hide" : "Show"} ${name.toLowerCase()}${busy ? `: ${busy}` : ""}`} side={tip}>
          <button
            type="button"
            onClick={onClick}
            aria-label={name}
            aria-pressed={open}
            className={cn(button, open ? "bg-hairline text-text" : "text-muted-foreground")}
          >
            <Icon className="size-3.5" />
            {busy && (
              // geumul's working dot (components/composer-hints.tsx, Mycelium's), on the icon's corner
              <span data-testid="strip-working" aria-hidden className="absolute -top-0.5 -right-0.5 inline-flex size-2 items-center justify-center">
                <span className="absolute size-2 rounded-full bg-yellow/40 motion-safe:animate-ping" />
                <span className="size-1.5 rounded-full bg-yellow" />
              </span>
            )}
          </button>
        </Tooltip>
      ))}
    </aside>
  );
}

/** The button at the top of an open column that folds it to its strip, as Mycelium's inspector has beside its first section. */
export function HideColumnButton({ side, label, onClick }: { side: "left" | "right"; label: string; onClick: () => void }) {
  const Close = side === "left" ? PanelLeftClose : PanelRightClose;
  return (
    <Tooltip content={`Hide ${label.toLowerCase()}`} side="bottom">
      <button type="button" onClick={onClick} aria-label={`Hide ${label.toLowerCase()}`} className={iconButtonClass("sm")}>
        <Close />
      </button>
    </Tooltip>
  );
}
