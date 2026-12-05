// The shell is drawn once, above every page, so the rail, its width and the
// live socket survive moving between pages. A page fills the shell's slots
// (the crumb, the title bar's right side, the status bar's two sides) by
// rendering into them from wherever it is: <ShellSlot name="crumb">…</ShellSlot>.

import { createContext, useCallback, useContext, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

export type SlotName = "crumb" | "headerRight" | "statusLeft" | "statusRight";

type Targets = Partial<Record<SlotName, HTMLElement | null>>;

const SlotsContext = createContext<{
  targets: Targets;
  register: (name: SlotName, el: HTMLElement | null) => void;
} | null>(null);

export function ShellSlotsProvider({ children }: { children: ReactNode }) {
  const [targets, setTargets] = useState<Targets>({});
  // Stable, so a holder's ref callback is too: a new callback each render would
  // make React detach and reattach the ref, and each of those sets state.
  const register = useCallback(
    (name: SlotName, el: HTMLElement | null) => setTargets((t) => (t[name] === el ? t : { ...t, [name]: el })),
    [],
  );
  return <SlotsContext.Provider value={{ targets, register }}>{children}</SlotsContext.Provider>;
}

/** Where a slot's content lands. `className` styles the holder. */
export function SlotTarget({ name, className }: { name: SlotName; className?: string }) {
  const register = useContext(SlotsContext)?.register;
  const ref = useCallback((el: HTMLDivElement | null) => register?.(name, el), [register, name]);
  return <div ref={ref} className={className} data-slot={name} />;
}

/** Puts `children` into the shell's slot `name`. */
export function ShellSlot({ name, children }: { name: SlotName; children: ReactNode }) {
  const target = useContext(SlotsContext)?.targets[name];
  return target ? createPortal(children, target) : null;
}
