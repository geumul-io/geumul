// A piece of UI state remembered in this browser (which rail is open, which
// projects are folded). Quiet when storage is unavailable.

import { useCallback, useEffect, useState } from "react";

/** Every hook on one key hears a change made through any of them. */
const CHANGED = "geumul:stored-state";

export function useStoredState<T>(key: string, initial: T): [T, (next: T | ((prev: T) => T)) => void] {
  const [value, setValue] = useState<T>(() => {
    try {
      const raw = window.localStorage.getItem(key);
      return raw === null ? initial : (JSON.parse(raw) as T);
    } catch {
      return initial;
    }
  });
  const set = useCallback(
    (next: T | ((prev: T) => T)) => {
      setValue((prev) => {
        const resolved = typeof next === "function" ? (next as (p: T) => T)(prev) : next;
        try {
          window.localStorage.setItem(key, JSON.stringify(resolved));
        } catch {
          // Not remembered, still applied.
        }
        // After this render: the others set their own state as they hear it.
        queueMicrotask(() => window.dispatchEvent(new CustomEvent(CHANGED, { detail: { key, value: resolved } })));
        return resolved;
      });
    },
    [key],
  );
  useEffect(() => {
    const hear = (e: Event) => {
      const d = (e as CustomEvent<{ key: string; value: T }>).detail;
      if (d.key === key) setValue((v) => (Object.is(v, d.value) ? v : d.value));
    };
    window.addEventListener(CHANGED, hear);
    return () => window.removeEventListener(CHANGED, hear);
  }, [key]);
  return [value, set];
}
