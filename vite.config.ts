import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { engineAssets } from "./build/engineAssets";
export default defineConfig({
  plugins: [react(), engineAssets()],
  server: { proxy: { "/api": "http://127.0.0.1:8766" } },
});
