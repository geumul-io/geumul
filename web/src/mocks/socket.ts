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
//   { type: "watch-room", room } → { type: "room-activity", … } for who is working there (WORKING), again each minute
//   { type: "unwatch-room" }

import { PROJECT as DIRECTED, cue } from "./director.ts";
import { MOCK_VERSION, mockState, scenePush } from "./handlers.ts";
import { channel, subscribe, type Frame } from "./live.ts";

export interface MockSocket {
  /** A message from the page, as text. */
  receive(text: string): void;
  /** The page went away. */
  close(): void;
}

/** Who is working in a room, as the relay sends it (server/room_activity.py): furniture-kit's
 *  @design on the chair, the thread most pages open on, and @coder on the felt; showcase's
 *  @design on the windmill. */
const WORKING: Record<string, { handle: string; thread: string; title: string }[]> = {
  "furniture-kit": [
    { handle: "design", thread: "t_chair", title: "Chair: a back that reads at a glance" },
    { handle: "coder", thread: "t_felt", title: "Felt colors across the kit" },
  ],
  showcase: [{ handle: "design", thread: "t_windmill", title: "A windmill for the garden" }],
};

export function mockSocket(send: (frame: Frame) => void): MockSocket {
  let scene: (() => void) | undefined;
  let assets: (() => void) | undefined;
  let room: ReturnType<typeof setInterval> | undefined;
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
      } else if (m.type === "watch-room" && typeof m.room === "string") {
        clearInterval(room);
        const name = m.room;
        const tell = () => {
          for (const w of WORKING[name] ?? [])
            send({ type: "room-activity", room: name, handle: w.handle, state: "responding", thread: w.thread, ttl_s: 90, task: { key: `work/${w.thread}`, title: w.title } });
        };
        tell();
        // a turn's frame lasts 90 s: said again before then, as a long turn's are
        room = setInterval(tell, 60_000);
      } else if (m.type === "unwatch-room") {
        clearInterval(room);
        room = undefined;
      }
    },
    close() {
      scene?.();
      assets?.();
      clearInterval(room);
    },
  };
}
