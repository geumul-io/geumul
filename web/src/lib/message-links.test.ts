import { describe, expect, it } from "vitest";
import { linkIndex, linkPieces, resolveName } from "./message-links";

const index = linkIndex(
  [
    { path: "models/tag.glb", to: "/tag" },
    { path: "models/floor-2/desk.glb", to: "/desk2" },
    { path: "models/floor-3/desk.glb", to: "/desk3" },
    { path: "office_floor.usd", to: "/office" },
  ],
  [{ name: "showroom", to: "/studio/p/showroom" }],
);

describe("a name in a message", () => {
  it("links a full path, the end of one, or a file name that names one thing", () => {
    expect(resolveName("models/tag.glb", index)).toBe("/tag");
    expect(resolveName("./models/tag.glb", index)).toBe("/tag");
    expect(resolveName("tag.glb", index)).toBe("/tag");
    expect(resolveName("office_floor.usd", index)).toBe("/office");
    expect(resolveName("floor-2/desk.glb", index)).toBe("/desk2");
  });

  it("leaves a name that matches several things, or nothing, as text", () => {
    expect(resolveName("desk.glb", index)).toBeNull();
    expect(resolveName("chair.glb", index)).toBeNull();
    expect(resolveName("other/tag.glb", index)).toBeNull();
  });

  it("takes a scene's file, in any folder, to the scene", () => {
    expect(resolveName("scenes/showroom.scene.json", index)).toBe("/studio/p/showroom");
    expect(resolveName("showroom.scene.json", index)).toBe("/studio/p/showroom");
    expect(resolveName("lobby.scene.json", index)).toBeNull();
    // a USD scene's file too, as a scene is now
    expect(resolveName("scenes/showroom.scene.usda", index)).toBe("/studio/p/showroom");
    expect(resolveName("lobby.scene.usda", index)).toBeNull();
  });
});

describe("a message's text", () => {
  it("comes apart into text and links, a sentence's full stop left out", () => {
    expect(linkPieces("see models/tag.glb. and desk.glb, 0.1.2", index)).toEqual(["see ", { text: "models/tag.glb", to: "/tag" }, ". and desk.glb, 0.1.2"]);
  });

  it("leaves URLs and geumul: links alone", () => {
    expect(linkPieces("https://x.io/models/tag.glb and geumul:p/tag.glb", index)).toEqual(["https://x.io/models/tag.glb and geumul:p/tag.glb"]);
  });

  it("is the text as it was with no project to look in", () => {
    expect(linkPieces("models/tag.glb", null)).toEqual(["models/tag.glb"]);
  });
});
