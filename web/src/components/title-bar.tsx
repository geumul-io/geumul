// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Mycelium Contributors
//
// Changed for geumul: the left end is geumul's name and goes Home; the crumb
// and the right side come from the page (shell slots). Mycelium's hub label,
// settings, notifications and account menu are gone.

import { Link } from "react-router";
import { Wordmark } from "@/components/brand";
import { SlotTarget } from "@/components/shell-slots";

/**
 * The strip across the top of every screen, the way an editor draws one:
 * where you are on the left (geumul, then the page), and the page's own
 * controls on the right. Thin, the same on every page.
 */
export function TitleBar({ right }: { right?: React.ReactNode }) {
  return (
    <header data-title-bar className="flex h-9 flex-shrink-0 items-center gap-1 border-b border-border bg-surface px-2 text-label">
      <Link
        to="/"
        className="relative flex min-w-0 items-center gap-2 rounded-md px-1.5 py-1 text-muted-foreground transition-colors hover:bg-hairline hover:text-text"
      >
        <Wordmark className="truncate font-medium" />
      </Link>
      <span aria-hidden className="text-faint">
        /
      </span>
      <SlotTarget name="crumb" className="flex min-w-0 items-center gap-1 text-text" />
      <div className="ml-auto flex flex-shrink-0 items-center gap-0.5">
        <SlotTarget name="headerRight" className="flex items-center gap-1" />
        {right}
      </div>
    </header>
  );
}

/** The crumb text for a page: its name, or `project › scene` in the studio. */
export function Crumb({ children }: { children: React.ReactNode }) {
  return <span className="flex min-w-0 items-center gap-1 truncate px-1.5">{children}</span>;
}
