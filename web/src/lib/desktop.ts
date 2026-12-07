// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Mycelium Contributors
// Copyright 2026 Julia Valenti
//
// From mycelium-frontend's lib/desktop.ts (useDesktopUpdate, updateLink),
// with geumul's names.

import { useSyncExternalStore } from "react";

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
