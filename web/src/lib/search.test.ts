import { describe, expect, it } from "vitest";
import type { ActivityEvent } from "@/lib/activity";
import type { Asset } from "@/lib/asset-model";
import type { Scene } from "@/scene/types.ts";
import { eventMatches, matchesAll, sceneMatches, sourcesOf, wordsOf } from "./search";

const version = (o: Partial<Extract<ActivityEvent, { kind: "asset" }>> = {}): ActivityEvent => ({
  kind: "asset", op: "version", project: "shelf", id: "a_1", at: 0, by: "design", agent: true, path: "models/chair.glb", v: 3, note: "teal felt", ...o,
});
const edit: ActivityEvent = { kind: "scene", project: "shelf", scene: "showroom", at: 0, by: "julia", agent: false, path: "objects.lamp.at", from: [0, 0, 0], to: [1, 0, 0] };

describe("the search's words", () => {
  it("are every word typed, in any case, each somewhere in the texts", () => {
    expect(wordsOf("  Teal  CHAIR ")).toEqual(["teal", "chair"]);
    expect(matchesAll(wordsOf("teal chair"), ["models/chair.glb", "teal felt"])).toBe(true);
    expect(matchesAll(wordsOf("teal lamp"), ["models/chair.glb", "teal felt"])).toBe(false);
    expect(matchesAll([], [])).toBe(true);
  });
});

describe("a change on Home", () => {
  it("matches by path, note, who made it (an agent as @handle too) and the model's tags", () => {
    const asset = { name: "chair.glb", tags: ["hero"] } as Asset;
    for (const q of ["chair", "models/", "teal", "design", "@design", "#hero", "hero chair"]) expect(eventMatches(wordsOf(q), version(), asset)).toBe(true);
    expect(eventMatches(wordsOf("@julia"), version(), asset)).toBe(false);
    // a person has no @
    expect(eventMatches(wordsOf("@julia"), version({ by: "julia", agent: false }))).toBe(false);
    expect(eventMatches(wordsOf("julia"), version({ by: "julia", agent: false }))).toBe(true);
  });

  it("finds a renamed model by its old path too", () => {
    expect(eventMatches(wordsOf("stool"), version({ op: "rename", path: "models/chair.glb", was: "models/stool.glb" }))).toBe(true);
  });

  it("matches a scene's edit by the scene's name and what it changed", () => {
    expect(eventMatches(wordsOf("showroom"), edit)).toBe(true);
    expect(eventMatches(wordsOf("lamp"), edit)).toBe(true);
    expect(eventMatches(wordsOf("chair"), edit)).toBe(false);
  });
});

describe("a scene", () => {
  const data = { objects: { a: { source: "models/chair.glb" }, b: { source: "models/chair.glb" }, floor: { build: { primitive: "plane" } }, arm: { source: "robots/arm.urdf" } } } as unknown as Scene;

  it("matches by its name, or a model it uses", () => {
    expect(sourcesOf(data)).toEqual(["models/chair.glb", "robots/arm.urdf"]);
    expect(sceneMatches(wordsOf("show"), "showroom", data)).toBe(true);
    expect(sceneMatches(wordsOf("arm.urdf"), "showroom", data)).toBe(true);
    expect(sceneMatches(wordsOf("lamp"), "showroom", data)).toBe(false);
    // before it's read, by its name alone
    expect(sceneMatches(wordsOf("chair"), "showroom")).toBe(false);
  });
});
