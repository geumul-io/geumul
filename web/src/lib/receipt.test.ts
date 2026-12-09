// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Julia Valenti

import { describe, expect, it } from "vitest";
import { parseFrom, readReceipt, sceneName, studioPathOf, type Receipt } from "./receipt";

/** A PNG's chunks as geumul/render/receipt.py writes them; the CRCs aren't checked, so they're zero. */
function png(...chunks: [string, Uint8Array][]): ArrayBuffer {
  const parts: number[] = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  for (const [kind, data] of [["IHDR", new Uint8Array(13)] as [string, Uint8Array], ...chunks, ["IEND", new Uint8Array()] as [string, Uint8Array]]) {
    const n = data.length;
    parts.push(n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255, ...[...kind].map((c) => c.charCodeAt(0)), ...data, 0, 0, 0, 0);
  }
  return new Uint8Array(parts).buffer;
}

const itxt = (keyword: string, text: string, compressed = 0) =>
  ["iTXt", new Uint8Array([...new TextEncoder().encode(keyword), 0, compressed, 0, 0, 0, ...new TextEncoder().encode(text)])] as [string, Uint8Array];

const HALL: Receipt = {
  project: "conference",
  kind: "scene",
  file: "scenes/hall.scene.usda",
  camera: { position: [12, 4.5, -9], target: [0, 1, 0], fov: 30 },
  command: "geumul render hall --view iso · ✓",
};

describe("a picture's receipt, in the browser", () => {
  it("reads the geumul chunk, as UTF-8 JSON", () => {
    expect(readReceipt(png(itxt("Comment", "hi"), itxt("geumul", JSON.stringify(HALL))))).toEqual(HALL);
  });

  it("is null for a picture without one, a compressed one, or something that isn't a PNG", () => {
    expect(readReceipt(png())).toBeNull();
    expect(readReceipt(png(itxt("geumul", JSON.stringify(HALL), 1)))).toBeNull();
    expect(readReceipt(png(itxt("geumul", "not json")))).toBeNull();
    expect(readReceipt(new TextEncoder().encode("GIF89a").buffer)).toBeNull();
  });

  it("opens the scene in the studio from the picture's camera", () => {
    expect(sceneName("scenes/hall.scene.usda")).toBe("hall");
    expect(sceneName("scenes/old.scene.json")).toBe("old");
    expect(studioPathOf(HALL)).toBe("/studio/conference/hall?from=12%2C4.5%2C-9%2C0%2C1%2C0%2C30");
    expect(studioPathOf({ ...HALL, camera: undefined })).toBe("/studio/conference/hall");
    expect(studioPathOf({ ...HALL, kind: "model", file: "models/chair.glb" })).toBeNull();
  });

  it("reads ?from= back, and nothing that isn't a whole camera", () => {
    expect(parseFrom("12,4.5,-9,0,1,0,30")).toEqual({ position: [12, 4.5, -9], target: [0, 1, 0], fov: 30 });
    expect(parseFrom("12,4.5,-9,0,1,0")).toBeNull();
    expect(parseFrom("12,4.5,x,0,1,0,30")).toBeNull();
    expect(parseFrom("12,4.5,-9,0,1,0,0")).toBeNull();
    expect(parseFrom(null)).toBeNull();
  });
});
