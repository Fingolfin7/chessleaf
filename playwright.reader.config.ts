import { defineConfig, devices } from "@playwright/test";
import { resolve } from "node:path";

const python =
  process.env.CHESSLEAF_PYTHON ??
  resolve(
    process.platform === "win32"
      ? ".venv/Scripts/python.exe"
      : ".venv/bin/python",
  );
// Agents working in separate checkouts shift the port so they never share a server.
const port = 8770 + Number(process.env.CHESSLEAF_PORT_OFFSET ?? 0);
export default defineConfig({
  testDir: "./tests",
  testMatch: "reader.test.ts",
  fullyParallel: false,
  timeout: 60000,
  use: {
    baseURL: `http://127.0.0.1:${port}`,
    channel: "chrome",
  },
  projects: [
    { name: "desktop", use: { viewport: { width: 1440, height: 1050 } } },
    {
      name: "pixel",
      use: { ...devices["Pixel 7"], defaultBrowserType: "chromium" },
    },
  ],
  webServer: {
    command: `"${python}" -m uvicorn server.app:app --host 127.0.0.1 --port ${port}`,
    url: `http://127.0.0.1:${port}/api/health`,
    // Never the reader's own running app: moves played here are saved as analysis.
    reuseExistingServer: false,
    timeout: 60_000,
    env: {
      CHESSLEAF_DATA_DIR: resolve(".chessleaf/reader-checks"),
      CHESSLEAF_DEMO_BOOK: process.env.CHESSLEAF_TEST_BOOK ?? "",
      CHESSLEAF_DEMO_PAGE: "18",
    },
  },
});
