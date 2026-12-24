
import { defineConfig } from "vite";

export default defineConfig({
  base: "/friday-ai-editor/",
  build: {
    outDir: "dist",
    emptyOutDir: true
  },
  worker: {
    format: "es"
  }
});
