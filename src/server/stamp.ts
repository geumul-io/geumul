// Which build of geumul a process is running: the newest modification time of
// its source (src/) and of the built web app. A server holds its code in memory
// for as long as it runs, so a CLI that sees a different stamp on the server
// knows the server is running older code than it is (as shotkit's daemon does).

import { readdirSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));

/** `webDir` is the web app the server serves: GEUMUL_WEB_DIR, else the build in dist/web. */
export function sourceStamp(webDir = process.env.GEUMUL_WEB_DIR ?? path.join(ROOT, "dist", "web")): string {
  let newest = 0;
  const walk = (dir: string) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith(".ts")) newest = Math.max(newest, statSync(p).mtimeMs);
    }
  };
  try {
    walk(path.join(ROOT, "src"));
  } catch {
    // an installed copy without its source: the web app's build still tells
  }
  for (const f of ["index.html", "render.html"]) {
    try {
      newest = Math.max(newest, statSync(path.join(webDir, f)).mtimeMs);
    } catch {
      // not built
    }
  }
  return Math.round(newest).toString(36);
}
