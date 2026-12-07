// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Mycelium Contributors
// Copyright 2026 Julia Valenti
//
// From mycelium-frontend's lib/desktop.ts (useDesktopUpdate, updateLink,
// appInvoke, desktopMachine), with geumul's names.

import { useCallback, useEffect, useState, useSyncExternalStore } from "react";

/**
 * The newer version the desktop app found and hasn't installed, or null.
 *
 * The app says so by setting `__geumulUpdate` on the page and firing a
 * `geumul:update` event (again on every page load), since the page never
 * calls into it. In a browser nothing sets it, so it's always null there.
 */
export function useDesktopUpdate(): string | null {
  return useSyncExternalStore(subscribe, read, () => null);
}

const EVENT = "geumul:update";

function subscribe(onChange: () => void): () => void {
  globalThis.addEventListener?.(EVENT, onChange);
  return () => globalThis.removeEventListener?.(EVENT, onChange);
}

function read(): string | null {
  const found = (globalThis as { __geumulUpdate?: { version?: unknown } | null }).__geumulUpdate;
  return typeof found?.version === "string" ? found.version : null;
}

/** Asks the app to update: its Check for Updates…, which asks before it downloads. */
export function updateLink(): string {
  return "geumul://update";
}

export type Invoke = (command: string, args?: Record<string, unknown>) => Promise<unknown>;

/** The desktop app's IPC, inside the app; null in a browser. */
export function appInvoke(): Invoke | null {
  const internals = (globalThis as { __TAURI_INTERNALS__?: { invoke?: Invoke } }).__TAURI_INTERNALS__;
  return typeof internals?.invoke === "function" ? internals.invoke : null;
}

/** What copy calls the machine the app runs on: a Mac, or (Linux) a computer. */
export function desktopMachine(userAgent: string = globalThis.navigator?.userAgent ?? ""): "Mac" | "computer" {
  return /\bMacintosh\b/.test(userAgent) ? "Mac" : "computer";
}

/**
 * Start at Login, from the desktop app: undefined while it's asked (or in a
 * browser, where nothing answers), then whether it's on, and a way to change
 * it. The app answers only the studio it shows.
 */
export function useStartAtLogin(): { on: boolean | undefined; set: (on: boolean) => void } {
  const [on, setOn] = useState<boolean>();
  useEffect(() => {
    const invoke = appInvoke();
    if (!invoke) return;
    let live = true;
    invoke("get_autostart").then(
      (v) => live && setOn(Boolean(v)),
      () => {},
    );
    return () => {
      live = false;
    };
  }, []);
  const set = useCallback((next: boolean) => {
    const invoke = appInvoke();
    if (!invoke) return;
    setOn(next);
    invoke("set_autostart", { on: next }).then(
      (v) => setOn(Boolean(v)),
      () => setOn(!next),
    );
  }, []);
  return { on, set };
}
