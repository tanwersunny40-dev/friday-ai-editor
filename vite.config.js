import { defineConfig } from "vite";

export default defineConfig({
  // GitHub Pages needs the repository path; the packaged Android app needs relative asset paths.
  base: process.env.VITE_BASE || "/friday-ai-editor/",
  build: {
    outDir: "dist",
    emptyOutDir: true
  },
  worker: {
    format: "es"
  }
});
