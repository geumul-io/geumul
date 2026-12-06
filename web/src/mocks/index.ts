// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Mycelium Contributors
//
// From mycelium-frontend/src/mocks/index.ts. Changed for geumul: the toggle
// is GEUMUL_UI_MOCK, read by the Vite plugin (vite-plugin.ts) when the dev
// server starts, and the live half is a WebSocket rather than SSE.

/**
 * Fake-backend mode for the UI.
 *
 * With `GEUMUL_UI_MOCK=1`, the dev server answers `/api/*` and `/api/live`
 * from fixtures instead of passing them to `geumul app`, so the whole UI
 * renders converged, in-progress, busy and empty states with no server, no
 * projects on disk and no Chromium. One command (`npm run dev:mock`) reaches
 * any state, for design work and screenshots.
 *
 * Everything here runs in the dev server (Node), or in tests; nothing is
 * imported by the app, so the fixtures never reach the client bundle.
 */

export { handleMock, MOCK_HEADER, resetMock } from "./handlers.ts";
export { mockSocket } from "./socket.ts";

export function isMockMode(): boolean {
  const v = (process.env.GEUMUL_UI_MOCK ?? "").toLowerCase();
  return v === "1" || v === "true" || v === "yes";
}
