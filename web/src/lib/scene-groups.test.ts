import { describe, expect, it } from "vitest";
import { sceneRows, sceneTree } from "./scene-groups";

const EAI = ["campus-annex-east-floor-1", "campus-annex-east-floor-2", "campus-annex-east", "campus-annex-floor-1", "campus-annex", "campus-hq-floor-10", "campus-hq-floor-2", "campus-hq", "campus", "office", "two-storey-floor-1", "two-storey", "lab-floor-1", "lab-floor-2"];

describe("sceneTree", () => {
  it("puts each scene under the longest scene name it starts with", () => {
    const rows = sceneRows(sceneTree(EAI)).map((n) => `${"  ".repeat(n.depth)}${n.prefix}|${n.name.slice(n.prefix.length)}${n.inside ? ` (${n.inside})` : ""}`);
    expect(rows).toEqual([
      "|campus (8)",
      "  campus-|annex (4)",
      "    campus-annex-|east (2)",
      "      campus-annex-east-|floor-1",
      "      campus-annex-east-|floor-2",
      "    campus-annex-|floor-1",
      "  campus-|hq (2)",
      "    campus-hq-|floor-2",
      "    campus-hq-|floor-10",
      // no "lab" scene: its floors stay at the top, side by side
      "|lab-floor-1",
      "|lab-floor-2",
      "|office",
      "|two-storey (1)",
      "  two-storey-|floor-1",
    ]);
  });

  it("only at a dash: campus2 isn't under campus", () => {
    expect(sceneTree(["campus", "campus2", "campusx-1"]).map((n) => n.name)).toEqual(["campus", "campus2", "campusx-1"]);
  });

  it("leaves out what's under a folded scene", () => {
    expect(sceneRows(sceneTree(EAI), new Set(["campus-annex", "two-storey"])).map((n) => n.name)).toEqual(["campus", "campus-annex", "campus-hq", "campus-hq-floor-2", "campus-hq-floor-10", "lab-floor-1", "lab-floor-2", "office", "two-storey"]);
  });
});
