import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { geumulMock } from "./src/mocks/vite-plugin.ts";
import { isMockMode } from "./src/mocks/index.ts";

const here = path.dirname(fileURLToPath(import.meta.url));

// The web app lives in web/ and builds into dist/web, which `geumul app` serves.
const GEUMUL = "http://127.0.0.1:5180";

export default defineConfig({
  root: here,
  // `npm run dev:mock` (GEUMUL_UI_MOCK=1): the API comes from src/mocks, and
  // what it doesn't know still goes to the proxy below.
  plugins: [react(), tailwindcss(), ...(isMockMode() ? [geumulMock()] : [])],
  resolve: { alias: { "@": path.join(here, "src"), "@scene": path.join(here, "..", "src", "scene") } },
  build: {
    outDir: path.join(here, "..", "dist", "web"),
    emptyOutDir: true,
    // Served from this machine, not over a network, so a 500 kB chunk costs
    // little. three.js is split into the studio chunk.
    chunkSizeWarningLimit: 800,
    // Two pages: the app, and the page `geumul render` drives (render.html).
    rollupOptions: { input: { main: path.join(here, "index.html"), render: path.join(here, "render.html") } },
  },
  server: {
    host: "127.0.0.1",
    // The API and the live socket are geumul's server's (`geumul app`). It
    // takes requests only from its own origin, so the proxy presents that one.
    proxy: {
      "/api": {
        target: GEUMUL,
        ws: true,
        changeOrigin: true,
        headers: { origin: GEUMUL },
      },
    },
  },
});
