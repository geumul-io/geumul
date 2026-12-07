import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { AGENTS, contextOf, forPeople, HELPERS, parseRef, readContextLine, refOf, sameThing, splitContext } from "./context-line";

// The cases the server's writer is held to too (geumul-cli/tests/test_context_line.py).
const { cases, helpers, agents, mycelium, messages } = JSON.parse(readFileSync(path.join(__dirname, "../../../schema/context-line.json"), "utf8")) as {
  cases: { name: string; line: string; block?: string; read: unknown }[];
  helpers: string;
  agents: string;
  /** Mycelium's own cases (its contracts/message-context.json). */
  mycelium: { name: string; text: string; prose: string; context: unknown }[];
  messages: { name: string; text: string; read: unknown }[];
};

describe("the context line, read back", () => {
  it.each(cases.map((c) => [c.name, c] as const))("%s", (_, c) => {
    expect(readContextLine(c.line)).toEqual(c.read);
  });

  it.each(messages.map((c) => [c.name, c] as const))("%s", (_, c) => {
    expect(contextOf(c.text)).toEqual(c.read);
  });

  it("knows the line for agents, as the server writes it, and leaves it out of what people read", () => {
    expect(HELPERS).toBe(helpers);
    const text = messages.find((m) => m.text.includes(helpers))!.text;
    expect(forPeople(text)).toBe(text.replace(`${helpers}\n`, ""));
    expect(forPeople(text)).toContain("↳ geumul:shelf/7k2p9qxm@3fa9c1d2");
    expect(forPeople("no line here")).toBe("no line here");
  });

  it("finds the line in a message's text, and isn't fooled by text that only looks like one", () => {
    const text = "can the back rail go thinner?\n\n↳ geumul:shelf/7k2p9qxm@v3 · selected: rail\n[[uploads/geumul-view-1.png]]";
    expect(contextOf(text)?.selection).toEqual(["rail"]);
    expect(contextOf("no line here")).toBeNull();
    expect(readContextLine("↳ chair · selected: rail")).toBeNull();
  });
});

describe("Mycelium's context block, read", () => {
  it.each(cases.filter((c) => c.block).map((c) => [c.name, c] as const))("%s, as a block", (_, c) => {
    expect(contextOf(c.block!)).toEqual(c.read);
  });

  it.each(mycelium.map((c) => [c.name, c] as const))("splits as Mycelium does: %s", (_, c) => {
    const { prose, context } = splitContext(c.text);
    expect({ prose, context }).toEqual({ prose: c.prose, context: c.context });
  });

  it("knows the hint for agents, as the server writes it", () => {
    expect(AGENTS).toBe(agents);
  });

  it("takes only a geumul block, and the line still counts after another tool's", () => {
    const other = "notes\n```mycelium-context\nref: notebook:week-49/call\n```";
    expect(contextOf(other)).toBeNull();
    expect(contextOf(`${other}\n\n↳ geumul:shelf/scene/desk`)?.ref.scene).toBe("desk");
    expect(contextOf("````md\n```mycelium-context\nref: geumul:shelf/scene/desk\n```\n````")).toBeNull();
  });
});

describe("references", () => {
  it("reads either form, and the older scene form is never a project called scene", () => {
    expect(parseRef("geumul:shelf/7k2p9qxm@v3")).toEqual({ project: "shelf", asset: "a_7k2p9qxm", scene: null, v: 3, sha: null });
    expect(parseRef("geumul:7k2p9qxm")).toEqual({ project: null, asset: "a_7k2p9qxm", scene: null, v: null, sha: null });
    expect(parseRef("geumul:scene/7k2p9qxm")).toEqual({ project: null, asset: null, scene: "7k2p9qxm", v: null, sha: null });
    expect(parseRef("geumul:scene/scene/desk")).toEqual({ project: "scene", asset: null, scene: "desk", v: null, sha: null });
    for (const bad of ["geumul:", "geumul:shelf/chair", "geumul:Shelf/7k2p9qxm", "geumul:shelf/scene/", "chair"]) expect(parseRef(bad)).toBeNull();
  });

  it("writes them, and knows two forms of one thing are the same thing", () => {
    expect(refOf("shelf", { asset: "a_7k2p9qxm" }, "3fa9c1d2".padEnd(64, "0"))).toBe("geumul:shelf/7k2p9qxm@3fa9c1d2");
    expect(parseRef("geumul:shelf/7k2p9qxm@3fa9c1d2")).toEqual({ project: "shelf", asset: "a_7k2p9qxm", scene: null, v: null, sha: "3fa9c1d2" });
    expect(sameThing("geumul:shelf/7k2p9qxm@3fa9c1d2")).toBe("geumul:7k2p9qxm");
    expect(refOf("shelf", { scene: "desk" })).toBe("geumul:shelf/scene/desk");
    expect(sameThing("geumul:shelf/7k2p9qxm@v3")).toBe(sameThing("geumul:7k2p9qxm"));
    expect(sameThing("geumul:shelf/scene/desk")).toBe("geumul:scene/desk");
  });
});
