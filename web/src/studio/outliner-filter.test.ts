import { describe, expect, it } from "vitest";
import { checkScene } from "@/scene/validate.ts";
import { groupTree } from "./groups";
import { filterLights, filterObjects, markWords, pruneTree, queryWords } from "./outliner-filter";

const { scene } = checkScene({
  geumul: 1,
  objects: {
    "chair-1": { source: "props/office-chair.glb", group: "Floor 1/Open plan" },
    "chair-2": { source: "props/office-chair.glb", group: "Floor 2/Open plan" },
    "desk-1": { source: "props/desk.glb", group: "Floor 2/Open plan" },
    plant: { source: "props/plant.glb", group: "Floor 2/Kitchen" },
    ground: { build: { primitive: "plane" } },
  },
  lights: { key: { type: "directional" }, fill: { type: "point" } },
});
const data = scene!;

describe("the outliner's filter", () => {
  it("finds objects with every word in their name, group or file, case aside", () => {
    expect(filterObjects(data, queryWords("CHAIR"))).toEqual(["chair-1", "chair-2"]);
    expect(filterObjects(data, queryWords("floor 2 chair"))).toEqual(["chair-2"]);
    expect(filterObjects(data, queryWords("kitchen"))).toEqual(["plant"]);
    expect(filterObjects(data, queryWords("office"))).toEqual(["chair-1", "chair-2"]);
    expect(filterObjects(data, queryWords("plane"))).toEqual(["ground"]);
    expect(filterObjects(data, queryWords("  "))).toHaveLength(5);
    expect(filterLights(data, queryWords("point"))).toEqual(["fill"]);
  });

  it("matches the start of a word, whole numbers, and a number with the word before it", () => {
    const { scene: s } = checkScene({
      geumul: 1,
      objects: {
        "chair-2": { build: { primitive: "box" }, group: "Floor 1" },
        "chair-12": { build: { primitive: "box" }, group: "Floor 2" },
        "chair-3": { build: { primitive: "box" }, group: "Floor 2" },
        "floor1-rug": { build: { primitive: "box" } },
      },
    });
    const find = (q: string) => filterObjects(s!, queryWords(q));
    expect(find("floor 2 chair")).toEqual(["chair-12", "chair-3"]);
    expect(find("chair 2")).toEqual(["chair-2"]);
    expect(find("2")).toEqual(["chair-2", "chair-12", "chair-3"]);
    expect(find("hair")).toEqual([]);
    expect(find("floor 1")).toEqual(["chair-2", "floor1-rug"]);
  });

  it("cuts the group tree down to what it finds, counting only that", () => {
    const tree = pruneTree(groupTree(data)!, new Set(filterObjects(data, queryWords("chair"))))!;
    const floors = tree.items.map((it) => ("group" in it ? `${it.group.name} ${it.group.count}` : it.object));
    expect(floors).toEqual(["Floor 1 1", "Floor 2 1"]);
    expect(pruneTree(groupTree(data)!, new Set())).toBeNull();
  });

  it("marks the words found in a name", () => {
    expect(markWords("Chair-chair", ["chair"])).toEqual([{ text: "Chair", hit: true }, { text: "-", hit: false }, { text: "chair", hit: true }]);
    expect(markWords("chair-12 chair-2", ["2"])).toEqual([{ text: "chair-12 chair-", hit: false }, { text: "2", hit: true }]);
    expect(markWords("office-chair.glb", ["chair", "off"])).toEqual([
      { text: "off", hit: true },
      { text: "ice-", hit: false },
      { text: "chair", hit: true },
      { text: ".glb", hit: false },
    ]);
  });
});
