// The command palette's state: whether it's open, the commands mounted
// components have registered, and what was run lately. ⌘K (Ctrl+K elsewhere),
// the keymap's `palette.open`, opens and closes it from anywhere, a field
// included, as in Mycelium. The keymap's actions live on the page join the
// list, and every row whose action has a key shows it (lib/keymap.ts).
//
// A component offers commands for as long as it's mounted, with
// usePaletteCommands: the shell offers pages, assets, scenes, clips, tags and
// preferences; the viewer adds the open asset's versions and views.

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { CommandPalette } from "@/components/command-palette";
import { useKeyAction, useKeymapCommands } from "@/components/keymap-provider";
import { IS_MAC } from "@/lib/hotkeys";
import { chordFor, formatChord } from "@/lib/keymap";
export { IS_MAC };
import { loadRecent, pushRecent, saveRecent, type PaletteCommand } from "@/lib/commands";

interface PaletteApi {
  register(key: symbol, commands: PaletteCommand[]): void;
  unregister(key: symbol): void;
  setOpen(open: boolean): void;
  /** What a query names outright (a geumul: token); one resolver, set by the shell. */
  setJump(jump: ((query: string) => PaletteCommand | null) | undefined): void;
}

const PaletteContext = createContext<PaletteApi | null>(null);

/** The palette's own key, spelled for the platform. */
export const PALETTE_KEY = IS_MAC ? "⌘K" : "Ctrl+K";

export function PaletteProvider({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const [sources, setSources] = useState<Map<symbol, PaletteCommand[]>>(() => new Map());
  const [recent, setRecent] = useState<string[]>(loadRecent);
  const [jump, setJumpState] = useState<{ fn?: (query: string) => PaletteCommand | null }>({});

  useKeyAction("palette.open", () => setOpen((o) => !o));
  const keymapCommands = useKeymapCommands();

  const api = useMemo<PaletteApi>(
    () => ({
      register: (key, commands) => setSources((m) => new Map(m).set(key, commands)),
      unregister: (key) =>
        setSources((m) => {
          if (!m.has(key)) return m;
          const next = new Map(m);
          next.delete(key);
          return next;
        }),
      setOpen,
      setJump: (fn) => setJumpState({ fn }),
    }),
    [],
  );

  const commands = useMemo(() => {
    // one row per id: the later registration wins (a page's over the shell's, either over the keymap's)
    const byId = new Map<string, PaletteCommand>();
    if (open) for (const c of keymapCommands?.() ?? []) byId.set(c.id, c);
    for (const list of sources.values()) for (const c of list) byId.set(c.id, c);
    return [...byId.values()].map((c) => {
      if (c.shortcut) return c;
      const chord = c.chord ?? chordFor(c.id);
      return chord ? { ...c, shortcut: formatChord(chord, IS_MAC) } : c;
    });
  }, [sources, open, keymapCommands]);

  const close = useCallback(() => setOpen(false), []);
  const run = useCallback(
    (id: string) => {
      const command = commands.find((c) => c.id === id);
      setOpen(false);
      setRecent((r) => {
        const next = pushRecent(r, id);
        saveRecent(next);
        return next;
      });
      command?.run();
    },
    [commands],
  );

  return (
    <PaletteContext.Provider value={api}>
      {children}
      <CommandPalette open={open} onClose={close} commands={commands} recent={recent} onRun={run} jump={jump.fn} />
    </PaletteContext.Provider>
  );
}

/** Offers these commands while the caller is mounted. Pass a memoized list: a new one re-registers. */
export function usePaletteCommands(commands: PaletteCommand[]): void {
  const api = useContext(PaletteContext);
  const key = useRef(Symbol("palette-source"));
  useEffect(() => {
    api?.register(key.current, commands);
  }, [api, commands]);
  useEffect(() => {
    const k = key.current;
    return () => api?.unregister(k);
  }, [api]);
}

/** Sets what a pasted token jumps to, while the caller is mounted. */
export function usePaletteJump(jump: (query: string) => PaletteCommand | null): void {
  const api = useContext(PaletteContext);
  useEffect(() => {
    api?.setJump(jump);
    return () => api?.setJump(undefined);
  }, [api, jump]);
}

export function usePalette(): { open: () => void } {
  const api = useContext(PaletteContext);
  return useMemo(() => ({ open: () => api?.setOpen(true) }), [api]);
}

/**
 * The first geumul: token in some text (a whole pasted message will do), or a
 * bare id: "geumul:7k2p9qxm@v3" → { body: "7k2p9qxm", v: 3 }.
 */
export function findToken(text: string): { body: string; v?: number; sha?: string } | null {
  // with its project (geumul:shelf/7k2p9qxm) or without, as older messages say it; a version by its hash, or by its label (@v3) in older links
  const m = /(?:geumul:(?:[a-z0-9-]+\/)?|\ba_)([a-z0-9][a-z0-9-]*?)(?:@(?:v(\d+)|([0-9a-f]{8,64})))?(?=$|[^a-z0-9-/])/i.exec(text.trim());
  if (!m) return null;
  return { body: m[1].toLowerCase(), ...(m[2] ? { v: Number(m[2]) } : {}), ...(m[3] ? { sha: m[3].toLowerCase() } : {}) };
}
