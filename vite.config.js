
import { defineConfig } from "vite";

export default defineConfig({
  base: "/friday-ai-editor/",

  build: {
    outDir: "dist",
    emptyOutDir: true,
    target: "es2022",
    sourcemap: false
  },

  server: {
    host: "0.0.0.0"
  },

  preview: {
    host: "0.0.0.0"
  }
});

