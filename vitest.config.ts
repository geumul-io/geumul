import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";

const here = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  plugins: [react()],
  resolve: { alias: { "@": path.join(here, "web", "src"), "@scene": path.join(here, "src", "scene") } },
  test: {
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
