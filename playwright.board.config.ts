import { defineConfig } from "@playwright/test";
// Agents working in separate checkouts shift the port so they never share a server.
const port = 5173 + Number(process.env.CHESSLEAF_PORT_OFFSET ?? 0);
export default defineConfig({
  testDir: "./tests",
  testMatch: ["board.test.ts", "engine.test.ts"],
  fullyParallel: false,
  timeout: 60_000,
  use: {
    baseURL: `http://127.0.0.1:${port}`,
    browserName: "chromium",
    channel: "chrome",
  },
  webServer: {
    command: `npm run dev -- --host 127.0.0.1 --port ${port}`,
    url: `http://127.0.0.1:${port}/tests/board-harness.html`,
    reuseExistingServer: true,
  },
});
