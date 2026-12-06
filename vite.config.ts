import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { engineAssets } from "./build/engineAssets";

export default defineConfig({
  plugins: [react(), engineAssets()],
  build: { target: "es2022", chunkSizeWarningLimit: 30000 },
  worker: { format: "es" },
  // MuPDF and ONNX Runtime find their WebAssembly beside their own scripts.
  optimizeDeps: { exclude: ["mupdf", "onnxruntime-web"] },
  // tmp/ holds hundreds of thousands of training files; watching it stalls the dev server.
  server: { port: 5174, strictPort: true, watch: { ignored: ["**/tmp/**", "**/models/**"] } },
});
