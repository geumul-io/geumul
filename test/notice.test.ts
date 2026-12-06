// NOTICE names every file that keeps another project's copyright line, and
// names no file that's gone: a port that isn't listed fails here, not in review.

import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(import.meta.dirname, "..");
const notice = readFileSync(path.join(ROOT, "NOTICE"), "utf8");

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = path.join(dir, name);
    return statSync(p).isDirectory() ? files(p) : [p];
  });
}

describe("NOTICE", () => {
  it("names every web file with Mycelium's copyright line", () => {
    const ported = files(path.join(ROOT, "web/src"))
      .filter((f) => /\.(tsx?|css)$/.test(f) && readFileSync(f, "utf8").slice(0, 400).includes("Copyright 2026 Mycelium Contributors"))
      .map((f) => path.relative(ROOT, f));
    expect(ported.length).toBeGreaterThan(0);
    expect(ported.filter((f) => !notice.includes(f))).toEqual([]);
  });

  it("names only web files that exist", () => {
    const named = notice.match(/web\/src\/\S+\.(?:tsx?|css)/g) ?? [];
    expect(named.filter((f) => !files(path.join(ROOT, path.dirname(f))).includes(path.join(ROOT, f)))).toEqual([]);
  });
});
