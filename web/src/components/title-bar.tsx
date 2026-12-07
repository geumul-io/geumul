// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Mycelium Contributors
//
// Changed for geumul: the left end is geumul's mark and name and goes Home; the crumb
// and the right side come from the page (shell slots). Mycelium's hub label,
// settings, notifications and account menu are gone. The search bar is Mycelium's
// (#1724), opening geumul's palette.

import { Link } from "react-router";
import { Search } from "lucide-react";
import { Wordmark } from "@/components/brand";
import { SlotTarget } from "@/components/shell-slots";
import { KbdChord } from "@/components/ui/kbd";

/**
 * Drawn like a text field in the middle of the title bar, so search is where
 * people look for it. It is a button: clicking it opens the palette (the same
 * as ⌘K), which is where typing happens. Hidden where the bar is too narrow to
 * hold it beside the breadcrumb.
 */
function SearchBar({ onOpen }: { onOpen: () => void }) {
  return (
    <button
      type="button"
      onClick={onOpen}
      aria-label="Search"
      className="absolute left-1/2 top-1/2 hidden h-6 w-[min(26rem,34vw)] -translate-x-1/2 -translate-y-1/2 items-center gap-2 rounded-md border border-border bg-bg px-2 text-left text-faint transition-colors hover:border-border2 hover:text-muted-foreground lg:flex"
    >
      <Search className="size-3.5 flex-shrink-0" />
      <span className="min-w-0 flex-1 truncate">Search</span>
      <KbdChord size="xs" tone="muted" action="palette.open" />
    </button>
  );
}

/**
 * The strip across the top of every screen, the way an editor draws one:
 * where you are on the left (geumul, then the page), and the page's own
 * controls on the right. Thin, the same on every page.
 */
export function TitleBar({ right, onSearch }: { right?: React.ReactNode; onSearch?: () => void }) {
  return (
    <header data-title-bar className="relative flex h-9 flex-shrink-0 items-center gap-1 border-b border-border bg-surface px-2 text-label">
      <Link
        to="/"
        className="relative flex min-w-0 items-center gap-2 rounded-md px-1.5 py-1 text-muted-foreground transition-colors hover:bg-hairline hover:text-text"
      >
        <Wordmark className="min-w-0" />
      </Link>
      <span aria-hidden className="text-faint">
        /
      </span>
      <SlotTarget name="crumb" className="flex min-w-0 items-center gap-1 text-text" />
      {onSearch && <SearchBar onOpen={onSearch} />}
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
