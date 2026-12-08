// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Julia Valenti

// The page's side columns, in one place: the Library's Folders, the studio's
// Outliner and Properties, the viewer's Info, and the threads at the window's
// edge. Each folds to an icon on a strip (components/rail-strip.tsx), as
// Mycelium's inspector does, and `\` hides every one of them at once, then
// brings back the ones that were open (Julia, 0b3308fa).
//
// A column says it's here with useSideColumn while it's mounted; the shell
// draws the right-hand strip from what's here (a page's columns, then the
// threads), and a page draws its own left-hand strip where its column was.

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { LucideIcon } from "lucide-react";
import { useKeyAction } from "@/components/keymap-provider";
import { useNarrowerThan } from "@/lib/use-viewport";

export interface SideColumn {
  id: string;
  side: "left" | "right";
  label: string;
  icon: LucideIcon;
  open: boolean;
  setOpen: (open: boolean) => void;
  /** Its place on its side's strip: lower first. The threads are last. */
  order?: number;
}

interface Registry {
  put: (c: SideColumn) => void;
  drop: (id: string) => void;
}

// Two contexts: the columns, which change, and the registry, which never does, so a column
// saying it's here doesn't make every column say so again.
const Columns = createContext<SideColumn[] | null>(null);
const Register = createContext<Registry | null>(null);

export function SideColumnsProvider({ children }: { children: ReactNode }) {
  const [byId, setById] = useState<ReadonlyMap<string, SideColumn>>(new Map());
  const put = useCallback((c: SideColumn) => setById((m) => new Map(m).set(c.id, c)), []);
  const drop = useCallback(
    (id: string) =>
      setById((m) => {
        if (!m.has(id)) return m;
        const next = new Map(m);
        next.delete(id);
        return next;
      }),
    [],
  );
  const columns = useMemo(() => [...byId.values()].sort((a, b) => (a.order ?? 0) - (b.order ?? 0)), [byId]);
  const register = useMemo(() => ({ put, drop }), [put, drop]);
  return (
    <Register.Provider value={register}>
      <Columns.Provider value={columns}>
        <HideAll columns={columns} />
        {children}
      </Columns.Provider>
    </Register.Provider>
  );
}

/** `\`: hides every open side column; pressed again, brings back the ones it hid. */
function HideAll({ columns }: { columns: SideColumn[] }) {
  const hid = useRef<string[]>([]);
  useKeyAction(
    "columns.toggle",
    () => {
      const open = columns.filter((c) => c.open);
      if (open.length) {
        hid.current = open.map((c) => c.id);
        for (const c of open) c.setOpen(false);
        return;
      }
      const back = columns.filter((c) => hid.current.includes(c.id));
      for (const c of back.length ? back : columns) c.setOpen(true);
      hid.current = [];
    },
    { enabled: columns.length > 0 },
  );
  return null;
}

/** Says a side column is on the page, for as long as the caller is mounted. */
export function useSideColumn(column: SideColumn | null): void {
  const reg = useContext(Register);
  const { id, side, label, icon, open, order } = column ?? ({} as Partial<SideColumn>);
  const setOpen = useRef(column?.setOpen);
  useEffect(() => {
    setOpen.current = column?.setOpen;
  });
  const here = !!column;
  useEffect(() => {
    if (!reg || !here || !id || !side || !label || !icon) return;
    reg.put({ id, side, label, icon, open: !!open, order, setOpen: (o) => setOpen.current?.(o) });
  }, [reg, here, id, side, label, icon, open, order]);
  useEffect(() => (reg && here && id ? () => reg.drop(id) : undefined), [reg, here, id]);
}

/** Every side column on the page, or on one side of it. */
export function useSideColumns(side?: "left" | "right"): SideColumn[] {
  const columns = useContext(Columns);
  return useMemo(() => (columns ?? []).filter((c) => !side || c.side === side), [columns, side]);
}

/**
 * Hides a column when the window narrows past `width`, before it would squeeze
 * the page. A window that widens again leaves it hidden: which columns are open
 * is the reader's call (Mycelium's use-collapsible-rail.ts says the same).
 */
export function useHideWhenNarrow(width: number, open: boolean, setOpen: (open: boolean) => void): boolean {
  const narrow = useNarrowerThan(width);
  // a page loaded on a narrow window hides its columns on arrival, as Mycelium's rails fold
  const was = useRef(false);
  useEffect(() => {
    if (narrow && !was.current && open) setOpen(false);
    was.current = narrow;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- acts on the window crossing `width`, not on `open`
  }, [narrow]);
  return narrow;
}
