// Bundles the CLI and server into one ES module for a release: lib/app/geumul.mjs.
// playwright-core stays outside (it finds its own files on disk); package.sh
// copies it beside the bundle. Usage: node scripts/bundle.mjs <out-dir>

import { build } from "rolldown";
import path from "node:path";
import process from "node:process";

const out = process.argv[2];
if (!out) throw new Error("usage: node scripts/bundle.mjs <out-dir>");

await build({
  input: "bin/geumul.mjs",
  platform: "node",
  // ES module builds first: jsonc-parser's "main" is a UMD file whose own requires a bundle can't follow.
  resolve: { mainFields: ["module", "main"] },
  external: [/^node:/, "playwright-core", /^playwright-core\//, "bufferutil", "utf-8-validate"],
  transform: { define: { __GEUMUL_PACKAGED__: "true" } },
  output: {
    file: path.join(out, "geumul.mjs"),
    format: "esm",
    // The source's own #! line is dropped; the launcher runs it with the bundled Node.
    banner: "// geumul, bundled for a release by scripts/bundle.mjs. Source: https://github.com/geumul-io/geumul\n",
  },
  logLevel: "warn",
});
