// The mock's /api/live: the server's socket protocol (geumul-cli's server/app.py)
// over the mock's state. One per connection; the Vite plugin feeds it the
// socket's messages, and the tests do the same with a fake socket.
//
//   on connect                  { type: "hello", version }
//   { type: "watch", project, scene }   → the scene now, then each change (scene, log), or scene-missing
//   { type: "unwatch" }
//   { type: "watch-assets", project | projects: [...] | "*" } → { type: "assets", project, ids } on each change
//   { type: "unwatch-assets" }
//   { type: "camera", … }       taken and ignored

import { PROJECT as DIRECTED, cue } from "./director.ts";
import { MOCK_VERSION, mockState, scenePush } from "./handlers.ts";
import { channel, subscribe, type Frame } from "./live.ts";

export interface MockSocket {
  /** A message from the page, as text. */
  receive(text: string): void;
  /** The page went away. */
  close(): void;
}

export function mockSocket(send: (frame: Frame) => void): MockSocket {
  let scene: (() => void) | undefined;
  let assets: (() => void) | undefined;
  send({ type: "hello", version: MOCK_VERSION });

  return {
    receive(text) {
      let m: Record<string, unknown>;
      try {
        m = JSON.parse(text) as Record<string, unknown>;
      } catch {
        return;
      }
      if (!m || typeof m !== "object") return;
      if (m.type === "watch" && typeof m.project === "string" && typeof m.scene === "string") {
        scene?.();
        scene = undefined;
        const p = mockState().world.projects.get(m.project);
        const s = p?.scenes.get(m.scene);
        if (!p || !s) {
          send({ type: "scene-missing", project: m.project, scene: m.scene, error: p ? `no scene "${m.scene}" in ${m.project}` : `no project "${m.project}"` });
          return;
        }
        scene = subscribe(channel.scene(m.project, m.scene), send);
        send(scenePush(p, s) as unknown as Frame);
        if (m.project === DIRECTED) cue();
      } else if (m.type === "unwatch") {
        scene?.();
        scene = undefined;
      } else if (m.type === "watch-assets" && (typeof m.project === "string" || m.projects === "*" || Array.isArray(m.projects))) {
        assets?.();
        const asked: unknown[] = m.projects === "*" ? ["*"] : Array.isArray(m.projects) ? m.projects : [m.project];
        const offs = asked.filter((x): x is string => typeof x === "string").map((x) => subscribe(x === "*" ? channel.everyProject : channel.assets(x), send));
        assets = () => offs.forEach((off) => off());
      } else if (m.type === "unwatch-assets") {
        assets?.();
        assets = undefined;
      }
    },
    close() {
      scene?.();
      assets?.();
    },
  };
}
