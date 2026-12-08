import { describe, expect, it } from "vitest";
import { findDir, flatten, folderTree, moveSaying } from "@/lib/library-folders";

const assets = [{ path: "models/chair.glb" }, { path: "models/furniture/chairs/office/task.glb" }, { path: "top.glb" }];

describe("the Library's folder tree", () => {
  it("has each folder with an asset below it, each empty one, and none of only other files", () => {
    const tree = folderTree("shelf", [
      { path: "models", empty: false },
      { path: "renders/turntables", empty: true },
      { path: "src", empty: false }, // code, no assets: not shown
    ], assets);
    expect(flatten(tree).map(({ dir, depth }) => `${"  ".repeat(depth)}${dir.name} ${dir.count}${dir.empty ? " empty" : ""}`)).toEqual([
      "shelf 3",
      "  models 2",
      "    furniture 1",
      "      chairs 1",
      "        office 1",
      "  renders 0",
      "    turntables 0 empty",
    ]);
  });

  it("finds a folder by its path, and the top by none", () => {
    const tree = folderTree("shelf", [], assets);
    expect(findDir(tree, "models/furniture/chairs")?.name).toBe("chairs");
    expect(findDir(tree, "")).toBe(tree);
    expect(findDir(tree, "nope")).toBeUndefined();
  });
});

describe("what a move says it did", () => {
  const one = { move: "m_0123456789", id: "a_00000001", op: "move" as const };
  it("names one thing, and where it went", () => {
    expect(moveSaying({ ...one, from: "models/chair.glb", path: "renders/chair.glb" }, "shelf")).toBe("Moved chair.glb to renders");
    expect(moveSaying({ ...one, from: "models/chair.glb", path: "chair.glb" }, "shelf")).toBe("Moved chair.glb to shelf");
    expect(moveSaying({ ...one, op: "rename", from: "models/chair.glb", path: "models/seat.glb" }, "shelf")).toBe("Renamed chair.glb to seat.glb");
    expect(moveSaying({ ...one, from: "renders/chair.glb", path: "models/chair.glb", undoes: "m_x" }, "shelf")).toBe("Moved chair.glb back to models");
  });
  it("counts several", () => {
    const moved = [{ from: "a.glb", path: "kit/a.glb" }, { from: "b.glb", path: "kit/b.glb" }];
    const assets = moved.map((m, i) => ({ id: `a_0000000${i}`, ...m }));
    expect(moveSaying({ move: "m_1", moved, assets, scenes: [] } as never, "shelf")).toBe("Moved 2 assets to kit");
    expect(moveSaying({ move: "m_1", moved: [...moved, { from: "props", path: "kit/props" }], assets, scenes: [] } as never, "shelf")).toBe("Moved 3 items to kit");
  });
});
