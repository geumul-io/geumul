// A scene's shots, checked and played, held to the same cases as geumul-cli's
// (schema/shots.json; geumul-cli/tests/test_shots.py).
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { getAt, parsePath } from "./paths.ts";
import { sceneAt, valueAt } from "./shots.ts";
import { checkScene } from "./validate.ts";

const CASES = JSON.parse(readFileSync(path.join(__dirname, "../../../schema/shots.json"), "utf8")) as {
  base: Record<string, unknown>;
  checks: { name: string; scene: Record<string, unknown>; problems: unknown[] }[];
  move: Record<string, unknown>;
  moments: { t: number; values: Record<string, unknown> }[];
};

function close(got: unknown, want: unknown): boolean {
  if (Array.isArray(want)) return Array.isArray(got) && got.length === want.length && want.every((w, i) => close(got[i], w));
  if (typeof want === "number") return typeof got === "number" && Math.abs(got - want) < 1e-9;
  return got === want;
}

const move = () => checkScene({ ...CASES.base, ...CASES.move }).scene!;

describe("a scene's shots", () => {
  it.each(CASES.checks.map((c) => [c.name, c] as const))("%s", (_, c) => {
    expect(checkScene({ ...CASES.base, ...c.scene }).problems).toEqual(c.problems);
  });

  it.each(CASES.moments.map((m) => [m.t, m] as const))("plays the move at t=%s", (_, m) => {
    const at = sceneAt(move(), "move", m.t);
    for (const [p, want] of Object.entries(m.values)) expect(close(getAt(at, parsePath(p)), want), `${p}: ${JSON.stringify(getAt(at, parsePath(p)))}`).toBe(true);
  });

  it("leaves the scene as it was, and knows its shots", () => {
    const scene = move();
    sceneAt(scene, "move", 3);
    expect(scene.camera.fov).toBe(35);
    expect(() => sceneAt(scene, "nope", 0)).toThrow('no shot named "nope"');
  });

  it("holds one key, and values that aren't all of one kind", () => {
    expect(valueAt([{ t: 2, value: 5 }], 0)).toBe(5);
    const keys = [{ t: 0, value: "chair" }, { t: 1, value: [0, 0, 0] }];
    expect(valueAt(keys, 0.5)).toBe("chair");
    expect(valueAt(keys, 1)).toEqual([0, 0, 0]);
  });
});
