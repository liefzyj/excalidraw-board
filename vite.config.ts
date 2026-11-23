import path from "node:path";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { viteSingleFile } from "vite-plugin-singlefile";

/**
 * Builds the lightweight local shell (~700 KB, strictly < 2 MiB upstream proxy limit).
 * React + ReactDOM + UI + Excalidraw CSS are inlined locally so the project picker renders
 * with zero overseas network requests. Excalidraw's core JS is delivered separately via
 * local chunked MCP tool (`get_vendor_chunk`) and shares this shell's single React instance.
 */
export default defineConfig({
  plugins: [react(), viteSingleFile()],
  build: {
    cssMinify: true,
    minify: true,
    outDir: "dist",
    emptyOutDir: false,
    rollupOptions: {
      input: path.resolve(__dirname, "src/app.html"),
    },
  },
});
