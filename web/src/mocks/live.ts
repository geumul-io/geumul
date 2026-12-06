// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Mycelium Contributors
//
// From mycelium-frontend/src/mocks/live.ts. Changed for geumul: the channels
// are geumul's live pushes (a project's assets, a scene)
// rather than a room's SSE stream, and a frame isn't stamped.

/**
 * The mock's live half: what a write does after it lands.
 *
 * On the server a write is followed by a push on /api/live (`assets` with the
 * ids that changed, `scene` and `log` for a scene), and the app draws from
 * those rather than polling. The mock does the same, so a version added
 * through the API shows up in the Library a moment later.
 *
 * The REST middleware and the socket are separate parts of the Vite plugin,
 * and a dev server can load this module more than once, so the subscribers
 * hang off `globalThis` where both can reach them.
 */

export type Frame = { type: string } & Record<string, unknown>;
type Listener = (frame: Frame) => void;

interface LiveState {
  listeners: Map<string, Set<Listener>>;
}

const g = globalThis as typeof globalThis & { __geumulMockLive?: LiveState };
const state: LiveState = (g.__geumulMockLive ??= { listeners: new Map() });

/** The channel names: a project's assets, one scene. */
export const channel = {
  assets: (project: string) => `assets:${project}`,
  everyProject: "assets:*",
  scene: (project: string, scene: string) => `scene:${project}/${scene}`,
};

/** Listen to one channel's frames; returns the unsubscribe. */
export function subscribe(name: string, fn: Listener): () => void {
  let set = state.listeners.get(name);
  if (!set) state.listeners.set(name, (set = new Set()));
  set.add(fn);
  return () => set.delete(fn);
}

/** How many are listening on a channel. */
export const listening = (name: string) => state.listeners.get(name)?.size ?? 0;

/** Put a frame on a channel. A project's asset frames also go to whoever watches every project. */
export function publish(name: string, frame: Frame): void {
  const deliver = (set: Set<Listener> | undefined) => {
    for (const fn of set ?? []) {
      try {
        fn(frame);
      } catch {
        /* a closed socket; its close unsubscribes it */
      }
    }
  };
  deliver(state.listeners.get(name));
  if (name.startsWith("assets:") && name !== channel.everyProject) deliver(state.listeners.get(channel.everyProject));
}
