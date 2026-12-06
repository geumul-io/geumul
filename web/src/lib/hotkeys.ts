// Single-key shortcuts (space and the arrows in the motion studio), and ⌥
// chords (⌥B for the rail, ⌥1..9 for projects).
// A key typed into a field is text, never a shortcut, and a key held with a
// modifier belongs to the browser.

import { useEffect, useRef, useState } from "react";

export function isTyping(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName);
}

export function useHotkey(key: string, run: () => void, enabled = true): void {
  const latest = useRef(run);
  useEffect(() => {
    latest.current = run;
  });
  useEffect(() => {
    if (!enabled) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== key || e.metaKey || e.ctrlKey || e.altKey || e.repeat || isTyping(e.target)) return;
      e.preventDefault();
      latest.current();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [key, enabled]);
}

export const IS_MAC = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);

/** An ⌥ chord as the platform spells it: "⌥B", "Alt+B". */
export function altKey(key: string): string {
  return IS_MAC ? `⌥${key}` : `Alt+${key}`;
}

/**
 * ⌥ (Alt) with a key, matched by where the key is (`e.code`: "KeyB",
 * "Digit1", "BracketLeft"), since ⌥ on a Mac types another character. Not
 * while typing in a field, where ⌥ letters are text.
 */
export function useAltKey(code: string | ((code: string) => boolean), run: (code: string) => void, enabled = true): void {
  const latest = useRef({ code, run });
  useEffect(() => {
    latest.current = { code, run };
  });
  useEffect(() => {
    if (!enabled) return;
    const onKey = (e: KeyboardEvent) => {
      if (!e.altKey || e.metaKey || e.ctrlKey || e.shiftKey || e.repeat || isTyping(e.target)) return;
      const { code: want, run } = latest.current;
      if (typeof want === "string" ? e.code !== want : !want(e.code)) return;
      e.preventDefault();
      run(e.code);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [enabled]);
}

/** Whether ⌥ is held, so the rail can show what ⌥1..9 reach. */
export function useAltHeld(): boolean {
  const [held, setHeld] = useState(false);
  useEffect(() => {
    const on = (e: KeyboardEvent) => setHeld(e.altKey && !e.metaKey && !e.ctrlKey);
    const off = () => setHeld(false);
    window.addEventListener("keydown", on);
    window.addEventListener("keyup", on);
    window.addEventListener("blur", off);
    return () => {
      window.removeEventListener("keydown", on);
      window.removeEventListener("keyup", on);
      window.removeEventListener("blur", off);
    };
  }, []);
  return held;
}
