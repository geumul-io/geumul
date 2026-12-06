import { describe, expect, it } from "vitest";
import { History, slotAt } from "@/studio/undo";

const file = (intensity?: number) => ({ geumul: 1, lights: { key: { type: "spot", ...(intensity === undefined ? {} : { intensity }) } } });
const PATH = ["lights", "key", "intensity"];

describe("undo", () => {
  it("knows a value from nothing at all", () => {
    expect(slotAt(file(3), PATH)).toEqual({ has: true, value: 3 });
    expect(slotAt(file(), PATH)).toEqual({ has: false });
    expect(slotAt(file(), ["nope", "deeper"])).toEqual({ has: false });
    expect(slotAt({ a: null }, ["a"])).toEqual({ has: true, value: null });
  });

  it("goes back and forward over the values Julia wrote, newest first", () => {
    const h = new History();
    h.record({ path: PATH, before: slotAt(file(3), PATH), after: { has: true, value: 5 } });
    h.record({ path: PATH, before: { has: true, value: 5 }, after: { has: true, value: 8 } });
    expect(h.undo(file(8))).toMatchObject({ edit: { path: "lights.key.intensity", value: 5 } });
    expect(h.undo(file(5))).toMatchObject({ edit: { path: "lights.key.intensity", value: 3 } });
    expect(h.canUndo).toBe(false);
    expect(h.redo(file(3))).toMatchObject({ edit: { value: 5 } });
    expect(h.canRedo).toBe(true);
    // A new write ends what there was to redo.
    h.record({ path: PATH, before: { has: true, value: 5 }, after: { has: true, value: 1 } });
    expect(h.canRedo).toBe(false);
  });

  it("takes out a value that wasn't in the file, rather than writing a default", () => {
    const h = new History();
    h.record({ path: PATH, before: slotAt(file(), PATH), after: { has: true, value: 5 } });
    expect(h.undo(file(5))).toMatchObject({ edit: { path: "lights.key.intensity", remove: true } });
    expect(h.redo(file())).toMatchObject({ edit: { path: "lights.key.intensity", value: 5 } });
  });

  it("refuses to undo over an agent's change, says so, and goes on to the step before next time", () => {
    const h = new History();
    h.record({ path: ["look", "exposure"], before: { has: true, value: 0 }, after: { has: true, value: 1 } });
    h.record({ path: PATH, before: { has: true, value: 3 }, after: { has: true, value: 5 } });
    // An agent set the intensity to 40 since.
    const now = { ...file(40), look: { exposure: 1 } };
    const r = h.undo(now);
    expect(r).toEqual({ refused: "Can't undo lights.key.intensity: it was changed since (it's 40 now, not 5). Skipped that step." });
    expect(h.undo(now)).toMatchObject({ edit: { path: "look.exposure", value: 0 } });
  });

  it("refuses to redo over a change made after the undo", () => {
    const h = new History();
    h.record({ path: PATH, before: { has: true, value: 3 }, after: { has: true, value: 5 } });
    h.undo(file(5));
    expect(h.redo(file(7))).toMatchObject({ refused: expect.stringMatching(/^Can't redo lights.key.intensity/) });
    expect(h.canRedo).toBe(false);
  });

  it("doesn't count a write that changes nothing, and forgets one that failed", () => {
    const h = new History();
    expect(h.record({ path: PATH, before: { has: true, value: 5 }, after: { has: true, value: 5 } })).toBeUndefined();
    expect(h.canUndo).toBe(false);
    const step = h.record({ path: PATH, before: { has: true, value: 3 }, after: { has: true, value: 5 } })!;
    h.forget(step);
    expect(h.canUndo).toBe(false);
  });

  it("puts a step back when its undo couldn't be written", () => {
    const h = new History();
    h.record({ path: PATH, before: { has: true, value: 3 }, after: { has: true, value: 5 } });
    const r = h.undo(file(5));
    if (!r || "refused" in r) throw new Error("expected an undo");
    h.unreplay(r.step, "undo");
    expect(h.canUndo).toBe(true);
    expect(h.canRedo).toBe(false);
  });
});
