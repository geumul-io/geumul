import { describe, expect, it } from "vitest";
import { cardKind, fromApi, groupActivity, tagsOf, type ActivityEvent } from "@/lib/activity";
import { whoName } from "@/scene/changes";

const T = new Date(2026, 11, 6, 10, 0).getTime();
const min = 60_000;
const v = (id: string, n: number, at: number, by = "coder", extra: Partial<ActivityEvent> = {}): ActivityEvent =>
  ({ kind: "asset", op: n === 1 ? "add" : "version", project: "p", id, path: `models/${id}.glb`, v: n, at, by, agent: true, ...extra }) as ActivityEvent;

describe("groupActivity", () => {
  it("gives each version its own card, newest first, a model's and a scene's: a card's Undo takes back what it shows", () => {
    const cards = groupActivity([v("chair", 2, T), v("lamp", 2, T + 5 * min, "design"), v("chair", 3, T + 10 * min), v("chair", 4, T + 40 * min)]);
    expect(cards.map((c) => [c.kind, c.by, (c.events[0] as { v: number }).v, c.events.length])).toEqual([
      ["versions", "coder", 4, 1],
      ["versions", "coder", 3, 1],
      ["versions", "design", 2, 1],
      ["versions", "coder", 2, 1],
    ]);
    // a scene: a save's lines stay together, and the next save is the next card
    const line = (path: string, n: number, at: number, extra: Partial<ActivityEvent> = {}): ActivityEvent =>
      ({ kind: "scene", project: "p", scene: "showroom", path, from: 0, to: 1, v: n, at, by: "julia", agent: false, ...extra }) as ActivityEvent;
    const scene = groupActivity([line("objects.a.at", 5, T), line("objects.b.at", 5, T), line("lights.key.intensity", 6, T + min), line("env.intensity", 7, T + 2 * min, { via: "disk" })]);
    expect(scene.map((c) => [(c.events[0] as { v: number }).v, c.events.length])).toEqual([[7, 1], [6, 1], [5, 2]]);
  });

  it("starts a new card after a gap, and on another day", () => {
    expect(groupActivity([v("chair", 2, T), v("chair", 3, T + 3 * 60 * min)])).toHaveLength(2);
    const late = new Date(2026, 11, 6, 23, 50).getTime();
    expect(groupActivity([v("chair", 2, late), v("chair", 3, late + 20 * min)])).toHaveLength(2);
  });

  it("gathers one person's tags on one asset into one line, those put on and those taken off", () => {
    const tag = (op: "tag" | "untag", t: string, at: number, by = "design"): ActivityEvent => ({ kind: "asset", op, project: "p", id: "rock", path: "models/rock.fbx", tag: t, at, by, agent: true });
    const cards = groupActivity([tag("tag", "scan", T), tag("tag", "nature", T + min), tag("untag", "wip", T + 2 * min), tag("tag", "hero", T + 3 * min, "julia")]);
    expect(cards.map((c) => [c.kind, c.by, c.events.length])).toEqual([
      ["tags", "julia", 1],
      ["tags", "design", 3],
    ]);
    const design = cards[1];
    expect(design.kind === "tags" && tagsOf(design)).toEqual({ on: ["#scan", "#nature"], off: ["#wip"] });
    expect(cardKind(design)).toBe("line"); // "Other changes", as before
  });

  it("keeps people, and projects, apart", () => {
    expect(groupActivity([v("chair", 2, T), v("chair", 3, T + min, "julia")])).toHaveLength(2);
    expect(groupActivity([v("chair", 2, T), v("chair", 3, T + min, "coder", { project: "q" })])).toHaveLength(2);
  });

  it("gathers new assets by folder, and makes a restore, rename or removal its own line", () => {
    const cards = groupActivity([
      v("a", 1, T),
      v("b", 1, T + min),
      v("c", 1, T + 2 * min, "coder", { path: "props/c.glb" }),
      v("a", 3, T + 3 * min, "coder", { from: "v1" }),
      { kind: "asset", op: "rename", project: "p", id: "b", path: "models/bee.glb", was: "models/b.glb", at: T + 4 * min, by: "julia", agent: false },
      { kind: "asset", op: "remove", project: "p", id: "c", path: "props/c.glb", at: T + 5 * min, by: "julia", agent: false },
    ]);
    expect(cards.map((c) => [c.kind, c.events.length])).toEqual([
      ["line", 1],
      ["line", 1],
      ["line", 1],
      ["added", 1],
      ["added", 2],
    ]);
  });

  it("merges one person's edits to one scene", () => {
    const edit = (at: number, path: string): ActivityEvent => ({ kind: "scene", project: "p", scene: "kitchen", at, by: "coder", agent: true, path, from: 1, to: 2 });
    const cards = groupActivity([edit(T, "lights.key.intensity"), edit(T + min, "objects.net.at")]);
    expect(cards).toHaveLength(1);
    expect(cards[0].kind).toBe("scene");
  });
});

describe("fromApi", () => {
  it("splits an agent's handle out of `by`, and takes a scene's who as its author", () => {
    const v = fromApi(
      { kind: "asset", id: "a_7k2p9qxm", op: "version", at: "2026-12-06T10:00:00Z", by: "agent:design", path: "models/chair.glb", v: 3, size: 1200, note: "", thumb: null },
      "studio",
    );
    expect(v).toMatchObject({ kind: "asset", project: "studio", by: "design", agent: true, at: Date.parse("2026-12-06T10:00:00Z"), bytes: 1200, note: undefined });
    expect(fromApi({ kind: "asset", id: "a_7k2p9qxm", op: "tag", at: "2026-12-06T10:00:00Z", by: "Julia", path: "x.glb", tag: "hero", thumb: null }, "studio")).toMatchObject({ by: "Julia", agent: false });
    const s = fromApi({ kind: "scene", scene: "showroom", file: "scenes/showroom.scene.json", at: "2026-12-06T10:00:00Z", who: "julia", path: "objects.chair.rotate", from: [0, 0, 0], to: [0, 20, 0] }, "studio");
    expect(s).toMatchObject({ kind: "scene", scene: "showroom", by: "julia", agent: false, path: "objects.chair.rotate" });
  });

  it("names an agent by the name it signs with (`agent:lead` is lead)", () => {
    const e = { kind: "scene", scene: "showroom", file: "scenes/showroom.scene.json", at: "2026-12-06T10:00:00Z", path: "lights.key.intensity", from: 3, to: 5 } as const;
    expect(fromApi({ ...e, who: "agent:lead" }, "studio")).toMatchObject({ by: "lead", agent: true });
    expect(fromApi({ ...e, who: "agent" }, "studio")).toMatchObject({ by: "agent", agent: true });
    expect([whoName("agent:lead"), whoName("agent"), whoName("julia")]).toEqual(["lead", "agent", "Julia"]);
  });
});

describe("a scene change by a person", () => {
  it("is theirs, by name, not an agent's", () => {
    const e = fromApi({ kind: "scene", scene: "lineup", file: "scenes/lineup.scene.usda", at: "2026-12-08T10:00:00Z", who: "ana", path: "objects.ball.at", from: [0, 0, 0], to: [1, 0, 0] }, "shelf");
    expect(e).toMatchObject({ by: "ana", agent: false });
    expect(fromApi({ kind: "scene", scene: "lineup", file: "s", at: "2026-12-08T10:00:00Z", who: "agent:lead", path: "p", from: 0, to: 1 }, "shelf")).toMatchObject({ by: "lead", agent: true });
  });
});

describe("a move in the feed", () => {
  it("is one line, whatever it moved", () => {
    const e = fromApi({ kind: "move", id: "m_0123456789", at: "2026-12-07T10:00:00Z", by: "agent:coder", moved: [{ from: "models/props", path: "models/furniture/props" }], files: 6 }, "shelf");
    expect(e).toMatchObject({ kind: "move", by: "coder", agent: true, files: 6 });
    const cards = groupActivity([e, { ...e, at: e.at + 1000 }]);
    expect(cards.map((c) => c.kind)).toEqual(["line", "line"]);
  });
});
