// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Julia Valenti

import { describe, expect, it } from "vitest";
import { changeSince, sinceText } from "./since.ts";

const before = { facts: { size: [0.44, 0.252, 0.44] as [number, number, number], triangles: 5484 } };

describe("since the last render", () => {
  it("says nothing when nothing changed, to a tenth of a millimetre", () => {
    expect(changeSince(before, [0.44, 0.2521, 0.44], 5484)).toBeNull();
  });

  it("names what grew and what shrank, in the scene's units", () => {
    const change = changeSince(before, [0.52, 0.26, 0.44], 5604);
    expect(change).not.toBeNull();
    expect(sinceText(change!, "cm")).toBe("since the last render: +120 tris · width +8 cm · height +0.8 cm");
    expect(sinceText(changeSince(before, [0.44, 0.252, 0.4], 5000)!, "m")).toBe(
      "since the last render: −484 tris · depth −0.04 m",
    );
  });
});
