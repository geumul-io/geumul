// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Julia Valenti

import { describe, expect, it } from "vitest";
import { outOfDate, scriptSum } from "../web/samples/samples.ts";

describe("samples.json's lines", () => {
  const script = "box 1 1 1\nmaterial wood\n";
  const line = { area: "art", script: scriptSum(script), sculta: "0.4.7" };

  it("are up to date for the script and sculta they were measured with, whatever its line endings", () => {
    expect(outOfDate(line, script, "0.4.7")).toBeNull();
    expect(outOfDate(line, script.replace(/\n/g, "\r\n"), "0.4.7")).toBeNull();
  });

  it("are out of date when the script, or the sculta pinned, changed, or never measured", () => {
    expect(outOfDate(line, `${script}box 2 2 2\n`, "0.4.7")).toBe("its script changed");
    expect(outOfDate(line, script, "0.4.8")).toBe("it was measured with sculta 0.4.7, not 0.4.8");
    expect(outOfDate({ area: "art" }, script, "0.4.7")).toBe("it hasn't been measured");
  });
});
