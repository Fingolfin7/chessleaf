import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { engineAssets } from "./build/engineAssets";

/** The installed app: the reader plus the on-device library and engine. */
export default defineConfig({
  plugins: [react(), engineAssets()],
  define: { "import.meta.env.VITE_CHESSLEAF_LOCAL": JSON.stringify("1") },
  build: { outDir: "dist-app", target: "es2022", chunkSizeWarningLimit: 30000 },
  worker: { format: "es" },
  // MuPDF and ONNX Runtime find their WebAssembly beside their own scripts.
  optimizeDeps: { exclude: ["mupdf", "onnxruntime-web"] },
  server: { port: 5174, strictPort: true },
});
