import { describe, expect, it } from "vitest";
import { findDir, flatten, folderTree } from "@/lib/library-folders";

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
