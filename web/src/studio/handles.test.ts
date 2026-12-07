import { describe, expect, it } from "vitest";
import { handleEdit, nearestDegrees } from "@/studio/handles";

const D = Math.PI / 180;

describe("what a handle writes", () => {
  it("writes a move back in the units the file used, as one vector", () => {
    const raw = { units: "cm", objects: { cube: { at: [0, "10cm", 0] } } };
    expect(handleEdit(raw, "cm", "cube", "move", [0.25, 0.1, -0.5], [0, 0.1, 0])).toEqual({
      path: ["objects", "cube", "at"],
      value: [25, "10cm", -50],
    });
    // An object with no position in the file yet writes plain numbers in the file's units.
    expect(handleEdit({ objects: { cube: {} } }, "m", "cube", "move", [1, 0, 0], [0, 0, 0])?.value).toEqual([1, 0, 0]);
  });

  it("writes nothing for a press that didn't move it", () => {
    expect(handleEdit({}, "m", "cube", "move", [1, 2, 3], [1, 2, 3])).toBeUndefined();
    expect(handleEdit({}, "m", "cube", "rotate", [0, 90 * D, 0], [0, 90, 0])).toBeUndefined();
    expect(handleEdit({}, "m", "cube", "scale", [1, 1, 1], [1, 1, 1])).toBeUndefined();
  });

  it("writes a turn in degrees, as close to the numbers before as the same turn allows", () => {
    // three.js reads a turn of 100° about Y back as [180, 80, 180]: the file keeps [0, 100, 0].
    expect(nearestDegrees([Math.PI, 80 * D, Math.PI], [0, 95, 0])).toEqual([0, 100, 0]);
    // A turn past a whole one stays past it, rather than jumping back to 0.
    expect(nearestDegrees([0, 0, 10 * D], [0, 0, 355])).toEqual([0, 0, 370]);
    expect(nearestDegrees([-0.000001, 45 * D, 0], [0, 40, 0])).toEqual([0, 45, 0]);
    expect(handleEdit({}, "m", "lamp", "rotate", [0, 0, 30 * D], [0, 0, 0])).toEqual({ path: ["objects", "lamp", "rotate"], value: [0, 0, 30] });
  });

  it("writes a scale without float noise", () => {
    expect(handleEdit({}, "m", "cube", "scale", [1.5000000001, 2, 1], [1, 1, 1])?.value).toEqual([1.5, 2, 1]);
  });
});
