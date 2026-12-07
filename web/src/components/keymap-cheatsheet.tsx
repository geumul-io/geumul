// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Mycelium Contributors
//
// From mycelium-frontend/src/components/keymap-cheatsheet.tsx. Changed for
// geumul: geumul's Dialog; a run of keys (W A S D) drawn whole; the planned
// keys, and those nothing on the page answers, left out; the footer links to
// Settings → Keys.

import { useEffect, useMemo } from "react";
import { Link, useInRouterContext } from "react-router";
import { bindingsInScope, type Binding, type KeyScope } from "@/lib/keymap";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Kbd, KbdChord } from "@/components/ui/kbd";

interface Props {
  open: boolean;
  onClose: () => void;
  /** Scopes live right now — the sheet lists the bindings that would fire. */
  scopes: KeyScope[];
  mac: boolean;
  /** Whether something on the page answers an action; a key nothing answers isn't listed. */
  answered?: (id: string) => boolean;
}

function groupBindings(bindings: Binding[]): [string, Binding[]][] {
  const groups = new Map<string, Binding[]>();
  for (const b of bindings) {
    const list = groups.get(b.group) ?? [];
    list.push(b);
    groups.set(b.group, list);
  }
  return [...groups.entries()];
}

function Keys({ b, mac }: { b: Binding; mac: boolean }) {
  if (b.every) return <>{b.keys.map((k) => <KbdChord key={k} size="md" chord={k} mac={mac} />)}</>;
  return (
    <>
      <KbdChord size="md" chord={b.keys[0]} mac={mac} />
      {b.abbreviate ? (
        <>
          <span className="text-micro text-faint">…</span>
          <KbdChord size="md" chord={b.keys[b.keys.length - 1]} mac={mac} />
        </>
      ) : (
        b.keys.length > 1 && (
          <>
            <span className="text-micro text-faint">or</span>
            <KbdChord size="md" tone="muted" chord={b.keys[1]} mac={mac} />
          </>
        )
      )}
    </>
  );
}

/** The `?` overlay: every binding live in the current context, read straight
 *  off the keymap so it can't drift from what the keys actually do. */
export function KeymapCheatsheet({ open, onClose, scopes, mac, answered = () => true }: Props) {
  const routed = useInRouterContext();
  useEffect(() => {
    if (!open) return;
    // The sheet is modal, so the app's keybinds are inert while it's up. The
    // `?` that opened it closes it again, and the dialog handles Escape.
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "?") {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  // read as it opens: what's answered changes with the page, not with a render of the sheet
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const groups = useMemo(() => groupBindings(bindingsInScope(scopes).filter((b) => answered(b.id))), [scopes, answered, open]);

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="flex max-h-[85vh] w-[calc(100%-3rem)] max-w-3xl flex-col gap-0 overflow-hidden p-0 sm:max-w-3xl" data-keymap-cheatsheet>
        <header className="flex flex-col gap-1 border-b border-border px-5 py-3.5 pr-12">
          <DialogTitle className="text-ui font-semibold text-text">Keyboard shortcuts</DialogTitle>
          <DialogDescription className="text-micro text-muted-foreground">
            Hold <Kbd size="xs">{mac ? "⌥" : "Alt"}</Kbd> to show each key on screen. Drag to orbit, right-drag to pan, scroll to zoom.
          </DialogDescription>
        </header>
        <div className="grid min-h-0 flex-1 gap-x-8 gap-y-5 overflow-y-auto p-5 sm:grid-cols-2">
          {groups.map(([group, bindings]) => (
            <section key={group}>
              <h3 className="mb-2 text-micro font-semibold tracking-wide text-muted-foreground uppercase">{group}</h3>
              <dl className="space-y-1">
                {bindings.map((b) => (
                  <div key={b.id} className="flex items-baseline gap-3">
                    <dt className="flex flex-shrink-0 items-baseline gap-1">
                      <Keys b={b} mac={mac} />
                    </dt>
                    <dd className="min-w-0 text-label text-muted-foreground">{b.label}</dd>
                  </div>
                ))}
              </dl>
            </section>
          ))}
        </div>
        <footer className="border-t border-border px-5 py-2.5 text-micro text-faint">
          Shortcuts for this page and the app.{" "}
          {routed && (
            <Link to="/settings/keys" onClick={onClose} className="text-accent hover:underline">
              Change them in Settings
            </Link>
          )}
        </footer>
      </DialogContent>
    </Dialog>
  );
}
