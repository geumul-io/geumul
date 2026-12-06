// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Mycelium Contributors
// Copyright 2026 Julia Valenti
// From mycelium-desktop's vite.config.ts: the app's own pages.

import { resolve } from "node:path";
import { defineConfig } from "vite";

// The app's own pages: the loading screen (and what's wrong when the server
// won't start), and an update's download. The studio itself is the geumul
// server's, loaded into the main window.
export default defineConfig({
  clearScreen: false,
  server: { port: 1420, strictPort: true },
  build: {
    target: "safari16",
    outDir: "dist",
    rollupOptions: {
      input: {
        main: resolve(import.meta.dirname, "index.html"),
        update: resolve(import.meta.dirname, "update.html"),
      },
    },
  },
});
