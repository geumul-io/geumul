// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Mycelium Contributors
//
// Changed for geumul: Mycelium wraps next-themes here. geumul has no Next, so
// this is a small provider of its own with the same job: one theme id, saved
// in this browser, painted as a class on <html>. "system" follows the
// computer. The custom theme is the one Mycelium uses on this machine
// (~/.mycelium/theme.json, passed on by the local server), so geumul matches
// it; with nothing saved, that theme is the default when there is one.

import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import {
  CUSTOM_CLASS,
  CUSTOM_DARK_CLASS,
  CUSTOM_THEME,
  parseCustomTheme,
  themeVars,
  type CustomTheme,
} from "@/lib/custom-themes";
import { SYSTEM, THEME_CLASSES, themeById, type ThemeMode } from "@/lib/themes";

export const THEME_STORAGE_KEY = "geumul:theme";

interface ThemeState {
  /** What was chosen: a theme id, "system", or "custom" (Mycelium's theme). */
  theme: string;
  /** What is painted: "system" resolved to light or dark, else `theme`. */
  resolvedTheme: string;
  mode: ThemeMode;
  setTheme: (theme: string) => void;
  /** Mycelium's theme on this machine, when the server found one. */
  custom: CustomTheme | null;
}

const ThemeContext = createContext<ThemeState | null>(null);

const ALL_CLASSES = [...new Set([...Object.values(THEME_CLASSES), CUSTOM_DARK_CLASS])];

function readSaved(): string | null {
  try {
    return window.localStorage.getItem(THEME_STORAGE_KEY);
  } catch {
    return null;
  }
}

function prefersLight(): boolean {
  return !!window.matchMedia?.("(prefers-color-scheme: light)").matches;
}

/** Paints `resolved` on <html>: its class, and a custom theme's colors inline. */
export function paintTheme(resolved: string, custom: CustomTheme | null): ThemeMode {
  const root = document.documentElement;
  root.classList.remove(...ALL_CLASSES);
  for (const name of [...root.style].filter((n) => n.startsWith("--"))) root.style.removeProperty(name);
  const mode = themeMode(resolved, custom);
  if (resolved === CUSTOM_THEME && custom) {
    root.classList.add(CUSTOM_CLASS);
    for (const [name, value] of Object.entries(themeVars(custom))) root.style.setProperty(name, value);
    if (custom.mode === "dark") root.classList.add(CUSTOM_DARK_CLASS);
  } else {
    root.classList.add((themeById(resolved) ?? themeById("dark")!).className);
  }
  root.style.colorScheme = mode;
  return mode;
}

/** Light or dark: what a resolved theme is, without painting it. */
export function themeMode(resolved: string, custom: CustomTheme | null): ThemeMode {
  if (resolved === CUSTOM_THEME && custom) return custom.mode;
  return (themeById(resolved) ?? themeById("dark")!).mode;
}

export function ThemeProvider({
  children,
  loadCustom = fetchMyceliumTheme,
}: {
  children: ReactNode;
  /** Where Mycelium's theme comes from; tests pass their own. */
  loadCustom?: () => Promise<CustomTheme | null>;
}) {
  const [saved, setSaved] = useState<string | null>(readSaved);
  const [custom, setCustom] = useState<CustomTheme | null>(null);
  const [light, setLight] = useState(prefersLight);

  useEffect(() => {
    let live = true;
    loadCustom().then((t) => live && setCustom(t), () => {});
    return () => {
      live = false;
    };
  }, [loadCustom]);

  useEffect(() => {
    const media = window.matchMedia?.("(prefers-color-scheme: light)");
    if (!media) return;
    const onChange = () => setLight(media.matches);
    media.addEventListener("change", onChange);
    return () => media.removeEventListener("change", onChange);
  }, []);

  // Nothing chosen yet: Mycelium's theme if there is one, else the computer's.
  const theme = saved ?? (custom ? CUSTOM_THEME : SYSTEM);
  const resolvedTheme =
    theme === SYSTEM ? (light ? "light" : "dark") : theme === CUSTOM_THEME && !custom ? "dark" : theme;

  const mode = themeMode(resolvedTheme, custom);
  useEffect(() => {
    paintTheme(resolvedTheme, custom);
  }, [resolvedTheme, custom]);

  const setTheme = useCallback((next: string) => {
    setSaved(next);
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, next);
    } catch {
      // Storage denied: the choice lasts until the page closes.
    }
  }, []);

  const value = useMemo(
    () => ({ theme, resolvedTheme, mode, setTheme, custom }),
    [theme, resolvedTheme, mode, setTheme, custom],
  );
  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useTheme(): ThemeState {
  const state = useContext(ThemeContext);
  if (!state) throw new Error("useTheme needs a ThemeProvider above it");
  return state;
}

/** Mycelium's theme file, through the local server; null when there's none or it doesn't parse. */
export async function fetchMyceliumTheme(): Promise<CustomTheme | null> {
  const res = await fetch("/api/theme");
  if (res.status !== 200) return null;
  const parsed = parseCustomTheme(await res.json());
  return parsed.ok ? parsed.theme : null;
}
