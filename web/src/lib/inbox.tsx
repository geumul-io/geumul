// Julia's inbox, read from the local server and shared by the rail, Home and
// Pick mode. Read again whenever the server says it changed ({ type: "inbox" }
// on the live socket) and each time the server comes back.

import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { fetchInbox, type InboxItem } from "@/lib/api";
import { useLive } from "@/lib/live";

interface InboxState {
  /** null until the first answer. Every item, newest ask first. */
  items: InboxItem[] | null;
  /** What waits for Julia now. */
  waiting: InboxItem[];
  /** The waiting ask for a scene, if there is one. */
  waitingFor: (project: string, scene: string) => InboxItem | undefined;
  reload: () => Promise<void>;
}

const InboxContext = createContext<InboxState>({ items: null, waiting: [], waitingFor: () => undefined, reload: async () => {} });

export function InboxProvider({ children }: { children: ReactNode }) {
  const { status, subscribe } = useLive();
  const [items, setItems] = useState<InboxItem[] | null>(null);

  const reload = useCallback(async () => {
    try {
      setItems(await fetchInbox());
    } catch {
      // Offline: keep what's on screen; the banner says why.
    }
  }, []);

  useEffect(() => {
    if (status !== "live") return;
    let current = true;
    fetchInbox().then(
      (list) => current && setItems(list),
      () => {}, // Offline: keep what's on screen; the banner says why.
    );
    return () => {
      current = false;
    };
  }, [status]);
  useEffect(() => subscribe((m) => void (m.type === "inbox" && reload())), [subscribe, reload]);

  const value = useMemo(() => {
    const waiting = (items ?? []).filter((i) => i.state === "waiting");
    return {
      items,
      waiting,
      waitingFor: (project: string, scene: string) => waiting.find((i) => i.project === project && i.scene === scene),
      reload,
    };
  }, [items, reload]);
  return <InboxContext.Provider value={value}>{children}</InboxContext.Provider>;
}

export function useInbox(): InboxState {
  return useContext(InboxContext);
}
