import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { engineAssets } from "./build/engineAssets";
export default defineConfig({
  plugins: [react(), engineAssets()],
  // The web reader uses a server; the on-device library is only in the app.
  resolve: { alias: [{ find: /^\.\/local$/, replacement: fileURLToPath(new URL("./src/local/stub.ts", import.meta.url)) }] },
  server: { proxy: { "/api": "http://127.0.0.1:8766" } },
});
