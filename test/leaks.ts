// The guard against tests that leave temp folders behind: vitest.config.ts
// points TMPDIR at a folder of this run's own (GEUMUL_TEST_TMP), so everything
// a test, the server it starts or a CLI it spawns puts in the temp folder lands
// there, and nothing anyone else on the machine makes does. After the run, that
// folder must be empty: what's left is a leak, named here, and the run fails.

import { readdirSync, rmSync } from "node:fs";
import path from "node:path";

/** Whether a process is running: signal 0 checks without sending anything. */
function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

export default function setup() {
  // A run that was killed never got to its teardown: its folder, named with its
  // pid, goes now, once that process is gone.
  const own = process.env.GEUMUL_TEST_TMP;
  if (own) {
    const parent = path.dirname(own);
    for (const name of readdirSync(parent)) {
      const m = /^geumul-vitest-(\d+)-/.exec(name);
      if (m && path.join(parent, name) !== own && !alive(Number(m[1]))) {
        rmSync(path.join(parent, name), { recursive: true, force: true });
      }
    }
  }
  return () => {
    const dir = process.env.GEUMUL_TEST_TMP;
    if (!dir) return;
    let left: string[];
    try {
      // uv (bin/geumul runs the Python CLI through it) keeps a lock file of
      // its own in the temp folder, by design; it isn't a test's.
      left = readdirSync(dir).filter((name) => !/^uv-[0-9a-f]+\.lock$/.test(name));
    } catch {
      return;
    }
    rmSync(dir, { recursive: true, force: true });
    if (left.length) {
      throw new Error(
        `tests left ${left.length} temp folder(s) behind: ${left.slice(0, 10).join(", ")}${left.length > 10 ? ", …" : ""}; make them with tempDir() (test/temp.ts), which removes them`,
      );
    }
  };
}
