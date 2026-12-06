// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Mycelium Contributors
//
// From mycelium-frontend/src/components/command-palette.tsx (mycelium-io/
// mycelium 3b7a7013). Changed for geumul: Escape closes it here, and ⌘K is
// the provider's alone (lib/palette.tsx), as there's no keymap; rows can
// carry a second line; and a `jump` row leads the list when the query holds a
// geumul: token, so pasting one from a Mycelium message opens what it names.

import { useEffect, useMemo, useRef, useState } from "react";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandShortcut,
} from "@/components/ui/command";
import { paletteFilter, paletteSections, type PaletteCommand } from "@/lib/commands";
import { Kbd } from "@/components/ui/kbd";

interface Props {
  open: boolean;
  /** Dismissal — Escape, the backdrop, or ⌘K again. Running a command closes
   *  the palette through `onRun` instead, so the two are told apart. */
  onClose: () => void;
  /** Everything runnable here and now: the keymap's bindings plus whatever the
   *  mounted components have registered. */
  commands: PaletteCommand[];
  recent: string[];
  onRun: (id: string) => void;
  /** What a query names outright (a geumul: token), run ahead of any match. */
  jump?: (query: string) => PaletteCommand | null;
}

/** ⌘K: every asset, scene, clip and tag, and every action, searchable, one
 *  keystroke away. Each row that has a key shows it, so using the palette
 *  teaches the shortcut that would have skipped it.
 *
 *  A single input, no modes. cmdk scores the text; the one thing read from it
 *  here is a geumul: token, which names one asset (and version) outright. */
export function CommandPalette({ open, onClose, commands, recent, onRun, jump }: Props) {
  const [query, setQuery] = useState("");
  const restoreTo = useRef<HTMLElement | null>(null);
  // A command that moves focus (the composer, a dialog) must keep it: restoring
  // only makes sense when the palette was dismissed without running anything.
  const ran = useRef(false);

  useEffect(() => {
    if (!open) return;
    // Capturing what to restore focus to reads document.activeElement, so the
    // rest of the on-open reset stays here with it.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setQuery("");
    ran.current = false;
    restoreTo.current = document.activeElement as HTMLElement | null;

    // Escape closes it; ⌘K, the toggle, is the provider's.
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      if (!ran.current) restoreTo.current?.focus?.();
    };
  }, [open, onClose]);

  const sections = useMemo(() => paletteSections(commands, recent, query), [commands, recent, query]);
  const jumpTo = useMemo(() => (jump && query.trim() ? jump(query) : null), [jump, query]);
  const filter = useMemo(() => paletteFilter(recent), [recent]);

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center p-6 pt-[12vh]">
      <div
        className="absolute inset-0 bg-black/30 backdrop-blur-[2px] motion-safe:animate-in motion-safe:fade-in-0"
        onClick={onClose}
        aria-hidden
      />
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Command palette"
        className="relative flex w-full max-w-xl flex-col overflow-hidden rounded-xl border border-border bg-elevated shadow-2xl motion-safe:animate-in motion-safe:fade-in-0 motion-safe:zoom-in-95"
      >
        <Command label="Command palette" loop filter={filter}>
          <CommandInput
            autoFocus
            value={query}
            onValueChange={setQuery}
            placeholder="Search assets, scenes, clips, tags, actions… or paste a geumul: token"
          />
          <CommandList>
            {!jumpTo && <CommandEmpty>No matches.</CommandEmpty>}
            {jumpTo && (
              // forced, group and row: cmdk would hide both, as the message pasted around a token matches nothing
              <CommandGroup heading="Jump" forceMount>
                <CommandItem forceMount value={`jump:${jumpTo.id}`} onSelect={() => { ran.current = true; jumpTo.run(); onClose(); }}>
                  <Row command={jumpTo} />
                </CommandItem>
              </CommandGroup>
            )}
            {sections.map(section => (
              <CommandGroup key={section.heading} heading={section.heading}>
                {section.commands.map(command => (
                  <CommandItem
                    key={command.id}
                    value={command.id}
                    keywords={[command.title, command.group, ...(command.keywords ?? [])]}
                    onSelect={() => {
                      ran.current = true;
                      onRun(command.id);
                    }}
                  >
                    <Row command={command} />
                  </CommandItem>
                ))}
              </CommandGroup>
            ))}
          </CommandList>
        </Command>

        <footer className="flex flex-shrink-0 items-center gap-3 border-t border-border px-4 py-2 text-micro text-muted-foreground">
          <span className="flex items-center gap-1.5">
            <Kbd size="xs" tone="muted">↑↓</Kbd> navigate
          </span>
          <span className="flex items-center gap-1.5">
            <Kbd size="xs" tone="muted">↵</Kbd> run
          </span>
          <span className="flex items-center gap-1.5">
            <Kbd size="xs" tone="muted">Esc</Kbd> close
          </span>
        </footer>
      </div>
    </div>
  );
}

function Row({ command }: { command: PaletteCommand }) {
  return (
    <>
      <span className="flex min-w-0 flex-col">
        <span className="truncate text-text">{command.title}</span>
        {command.hint && <span className="truncate text-micro text-faint">{command.hint}</span>}
      </span>
      {command.shortcut && <CommandShortcut>{command.shortcut}</CommandShortcut>}
    </>
  );
}
