import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";

const here = path.dirname(fileURLToPath(import.meta.url));

// This run's own temp folder: the tests, and everything they start, put their
// temp files here (TMPDIR), and test/leaks.ts fails the run if any are left.
// Once per run, however many times this file is read.
// Named with this process's pid, so a later run can tell a killed run's folder.
process.env.GEUMUL_TEST_TMP ??= mkdtempSync(path.join(tmpdir(), `geumul-vitest-${process.pid}-`));
process.env.TMPDIR = process.env.TEMP = process.env.TMP = process.env.GEUMUL_TEST_TMP;

export default defineConfig({
  plugins: [react()],
  resolve: { alias: { "@": path.join(here, "web", "src"), "@scene": path.join(here, "src", "scene") } },
  test: {
    globalSetup: ["test/leaks.ts"],
    projects: [
      // The CLI and the server: plain Node.
      { extends: true, test: { name: "node", environment: "node", include: ["test/**/*.test.ts"], setupFiles: ["test/setup.ts"] } },
      // The web app: a DOM.
      {
        extends: true,
        test: {
          name: "web",
          environment: "jsdom",
          globals: true,
          include: ["web/src/**/*.test.{ts,tsx}"],
          setupFiles: ["web/src/test/setup.ts"],
        },
      },
    ],
  },
});
