// The in-progress story's agent: @design goes on versioning the windmill
// while you watch. Each step is a write as the real one would be (a version
// through the asset routes, a scene edit, a post in showcase's windmill
// thread, which the thread panel shows),
// so the page hears it over /api/live the way it hears the server.
//
// It plays once per dev server, starting the first time a page opens
// something of the windmill project (its home, its scene, the windmill's history, where
// it's discussed), one step every GEUMUL_UI_MOCK_STEP_MS (6 s). GEUMUL_UI_MOCK_DIRECTOR=off
// keeps the story where it starts, which is what the screenshots want.

import { IN_PROGRESS, IN_PROGRESS_SCRIPT } from "./fixtures.ts";
import { mockState, writeScene } from "./handlers.ts";
import { channel, publish } from "./live.ts";
import { post } from "./mycelium.ts";
import { parsePath } from "../scene/paths.ts";
import { perform } from "./store.ts";

const g = globalThis as typeof globalThis & { __geumulDirector?: { started: boolean; timer?: ReturnType<typeof setTimeout> } };

export const PROJECT = "windmill";

export function directorOn(): boolean {
  const v = (typeof process !== "undefined" ? process.env.GEUMUL_UI_MOCK_DIRECTOR : undefined) ?? "";
  return !["off", "0", "false", "no"].includes(v.toLowerCase());
}

/** Starts the story, once; does nothing when it's off or already playing. */
export function cue(): void {
  const d = (g.__geumulDirector ??= { started: false });
  if (d.started || !directorOn()) return;
  d.started = true;
  const step = Number((typeof process !== "undefined" ? process.env.GEUMUL_UI_MOCK_STEP_MS : undefined) ?? 6000);
  let i = 0;
  const next = () => {
    if (i >= IN_PROGRESS_SCRIPT.length) return;
    play(i++);
    d.timer = setTimeout(next, step);
    (d.timer as { unref?: () => void }).unref?.();
  };
  d.timer = setTimeout(next, step);
  (d.timer as { unref?: () => void }).unref?.();
}

/** One step of the script: exported for the tests, which don't wait. */
export function play(i: number): void {
  const { world, mycelium } = mockState();
  const p = world.projects.get(PROJECT);
  const id = IN_PROGRESS.id;
  if (!p || !id) return;
  const s = IN_PROGRESS_SCRIPT[i];
  const by = "agent:design";
  const touched = [id];
  const { result } = perform(p, "add", { files: [`${p.project.path}/models/windmill.glb`], note: s.note, sample: s.sample }, by);
  const v = (result as { assets: { v: number }[] }).assets[0].v;
  if (s.render) {
    const out = perform(p, "add", { files: [`${p.project.path}/${s.render}`], note: `the windmill at v${v}`, sample: "windmill-render" }, by);
    touched.push(...out.ids);
  }
  publish(channel.assets(PROJECT), { type: "assets", project: PROJECT, ids: touched });
  const scene = p.scenes.get("windmill");
  if (s.scene && scene) writeScene(p, scene, [{ path: parsePath(s.scene.path), value: s.scene.to }], "agent");
  post(mycelium, { room: "showcase", thread: "t_windmill", text: `v${v}: ${s.note}`, context: { token: `geumul:${id.slice(2)}@v${v}` } }, "design");
}
