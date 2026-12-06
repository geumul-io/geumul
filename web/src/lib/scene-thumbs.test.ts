import { afterEach, describe, expect, it, vi } from "vitest";
import type { ScenePush } from "@/scene/live.ts";
import { sceneThumb } from "./scene-thumbs";

afterEach(() => vi.unstubAllGlobals());

const push = (scene: string, intensity = 3) =>
  ({ project: "p", scene, raw: { lights: { key: { intensity } } }, data: {}, files: {}, log: [] }) as unknown as ScenePush;

describe("sceneThumb", () => {
  it("takes the server's picture and size, and asks once per state of the scene", async () => {
    const fetch = vi.fn(async () => Response.json({ src: "/api/projects/p/thumbs/scene-abc.webp", size: [4, 3, 2] }));
    vi.stubGlobal("fetch", fetch);
    expect(await sceneThumb(push("hq"))).toEqual({ url: "/api/projects/p/thumbs/scene-abc.webp", size: [4, 3, 2] });
    await sceneThumb(push("hq"));
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch).toHaveBeenCalledWith("/api/projects/p/scenes/hq/thumb");
    await sceneThumb(push("hq", 4));
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("draws it here when the server can't (here, jsdom has no 3D: no picture)", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ error: "no browser" }, { status: 503 })));
    expect(await sceneThumb(push("lab"))).toEqual({ url: null, size: null });
  });
});
