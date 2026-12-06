// Temp folders for tests, each removed when its test file finishes (test/setup.ts
// does it in afterAll). A test project holds GLBs and stored objects, so a
// folder left behind is megabytes; thousands of runs on a shared box filled
// /tmp. vitest.config.ts also runs every test with TMPDIR set to a folder of
// its own, and fails the run if anything is left in it (test/leaks.ts).

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const made: string[] = [];

/** A new empty folder in the temp folder, named `<prefix>XXXXXX`, removed after this test file. */
export function tempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  made.push(dir);
  return dir;
}

/** Removes every folder tempDir made. */
export function removeTempDirs(): void {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
}
