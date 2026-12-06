// The viewport's handles (T move, R rotate, Y scale): what a drag writes back.
// One write per release, of the whole vector, so it's one step to undo. A
// position keeps the units the file wrote it in; a rotation stays close to
// the numbers already there (a turn past 90° about Y doesn't come back as
// [180, 80, 180], which is the same turn written another way).

import type { Path } from "@/scene/paths.ts";
import { lengthWriter } from "@/studio/panels";

export type Tool = "move" | "rotate" | "scale";

export const TOOL_PART = { move: "at", rotate: "rotate", scale: "scale" } as const;

type Vec3 = [number, number, number];

const DEG = 180 / Math.PI;

/**
 * The degrees to write for a rotation the handle left as XYZ radians, given
 * the degrees before: of the two ways to write the same turn, the one nearest
 * to before, each angle a whole turn from before at most.
 */
export function nearestDegrees(radians: Vec3, before: Vec3): Vec3 {
  const [x, y, z] = radians.map((r) => r * DEG);
  const near = (a: number, to: number) => a + 360 * Math.round((to - a) / 360);
  const options: Vec3[] = [
    [x, y, z],
    [x + 180, 180 - y, z + 180],
  ].map((o) => o.map((a, i) => near(a, before[i])) as Vec3);
  const distance = (o: Vec3) => o.reduce((d, a, i) => d + Math.abs(a - before[i]), 0);
  const best = distance(options[0]) <= distance(options[1]) ? options[0] : options[1];
  return best.map((a) => clean(a, 2)) as Vec3;
}

/** No -0, and no float noise past `places`. */
function clean(n: number, places: number): number {
  const r = Number(n.toFixed(places));
  return r === 0 ? 0 : r;
}

/**
 * The edit a handle's release makes: `objects.<name>.at` (metres, written back
 * in the file's units), `.rotate` (degrees) or `.scale`. Undefined when nothing
 * changed.
 */
export function handleEdit(
  raw: unknown,
  units: string,
  name: string,
  tool: Tool,
  now: Vec3,
  before: Vec3,
): { path: Path; value: unknown[] } | undefined {
  const path: Path = ["objects", name, TOOL_PART[tool]];
  if (tool === "move") {
    if (now.every((m, i) => Math.abs(m - before[i]) < 1e-9)) return undefined;
    const length = lengthWriter(raw, units);
    return { path, value: now.map((m, i) => length([...path, i], m)) };
  }
  const value = tool === "rotate" ? nearestDegrees(now, before) : now.map((s) => clean(s, 4));
  if (value.every((v, i) => Math.abs(v - before[i]) < 1e-6)) return undefined;
  return { path, value };
}
