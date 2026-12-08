import { describe, expect, it } from "vitest";
import { isAgentWho, whoName } from "./changes.ts";

describe("who made a change", () => {
  it("is a person by name, Julia from before, or an agent", () => {
    expect(["ana", "julia", "agent", "agent:lead"].map(whoName)).toEqual(["ana", "Julia", "agent", "lead"]);
    expect(["ana", "julia", "agent", "agent:lead"].map(isAgentWho)).toEqual([false, false, true, true]);
  });
});
