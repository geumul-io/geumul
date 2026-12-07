// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Mycelium Contributors
//
// From mycelium-frontend/src/components/settings/settings-ui.tsx. Changed for
// geumul: only the page frame, a section, a row and a switch.

import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/** A settings page: a title that stays put while the page scrolls, the one
 *  line saying where these settings are kept, and the page's own actions. */
export function SettingsPage({ title, scope, actions, children }: { title: ReactNode; scope: ReactNode; actions?: ReactNode; children: ReactNode }) {
  return (
    <div className="min-w-0 flex-1">
      <div className="sticky top-0 z-10 flex items-start gap-3 border-b border-border bg-bg/95 px-4 py-4 backdrop-blur sm:px-8">
        <div className="min-w-0">
          <h1 className="text-body font-medium text-text">{title}</h1>
          <p className="mt-0.5 text-micro text-muted-foreground">{scope}</p>
        </div>
        {actions && <div className="ml-auto flex flex-shrink-0 items-center gap-2">{actions}</div>}
      </div>
      <div className="max-w-3xl px-4 pb-16 sm:px-8">{children}</div>
    </div>
  );
}

export function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="mt-6">
      <h2 className="mb-1 text-micro font-semibold uppercase tracking-wide text-faint">{title}</h2>
      <div className="divide-y divide-border rounded-xl border border-border">{children}</div>
    </section>
  );
}

/** One setting; a row the person changed shows a dot. */
export function Row({ id, label, help, changed = false, children }: { id?: string; label: ReactNode; help?: ReactNode; changed?: boolean; children?: ReactNode }) {
  return (
    <div id={id} className={cn("scroll-mt-24 px-4 py-3")}>
      <div className="flex flex-wrap items-start gap-x-6 gap-y-2">
        <div className="min-w-0 flex-1 basis-64">
          <div className="flex items-center gap-2 text-label text-text">
            {changed && <span aria-label="Changed" className="size-1.5 flex-shrink-0 rounded-full bg-accent" />}
            {label}
          </div>
          {help && <p className="mt-0.5 text-micro leading-relaxed text-muted-foreground">{help}</p>}
        </div>
        {children && <div className="flex flex-shrink-0 items-center gap-2">{children}</div>}
      </div>
    </div>
  );
}

/** On or off, as a switch. */
export function Toggle({ checked, onChange, label, disabled }: { checked: boolean; onChange: (next: boolean) => void; label: string; disabled?: boolean }) {
  return (
    <button type="button" role="switch" aria-checked={checked} aria-label={label} disabled={disabled} onClick={() => onChange(!checked)}
      className={cn(
        "relative h-5 w-9 flex-shrink-0 rounded-full border transition-colors outline-none focus-visible:ring-2 focus-visible:ring-accent/40 disabled:opacity-40",
        checked ? "border-accent bg-accent" : "border-border2 bg-surface",
      )}>
      <span className={cn("absolute top-0.5 size-3.5 rounded-full transition-all", checked ? "left-[18px] bg-bg" : "left-0.5 bg-muted-foreground")} />
    </button>
  );
}
