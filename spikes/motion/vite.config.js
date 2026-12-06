import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { resolve } from "node:path";

export default defineConfig({
  plugins: [react()],
  server: { host: "127.0.0.1", port: 5196, strictPort: true },
  build: { rollupOptions: { input: { editor: resolve(import.meta.dirname, "index.html"), render: resolve(import.meta.dirname, "render.html"), motion: resolve(import.meta.dirname, "motion.html") } } },
});
