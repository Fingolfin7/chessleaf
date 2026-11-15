import { defineConfig, devices } from "@playwright/test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const python =
  process.env.CHESSLEAF_PYTHON ??
  resolve(
    process.platform === "win32"
      ? ".venv/Scripts/python.exe"
      : ".venv/bin/python",
  );
const port = 8774 + Number(process.env.CHESSLEAF_PORT_OFFSET ?? 0);
export default defineConfig({
  testDir: "./tests",
  testMatch: "accounts.test.ts",
  workers: 1,
  timeout: 120000,
  use: { baseURL: `http://127.0.0.1:${port}`, channel: "chrome" },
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
    reuseExistingServer: false,
    timeout: 60000,
    env: {
      CHESSLEAF_ACCOUNTS: "1",
      CHESSLEAF_HOSTED: "",
      DATABASE_URL: "",
      CHESSLEAF_DATA_DIR: mkdtempSync(join(tmpdir(), "chessleaf-accounts-")),
      CHESSLEAF_ART_SCAN: "0",
      CHESSLEAF_DEMO_BOOK: "",
      GOOGLE_OAUTH_CLIENT_ID: "",
      GOOGLE_OAUTH_CLIENT_SECRET: "",
      GITHUB_OAUTH_CLIENT_ID: "",
      GITHUB_OAUTH_CLIENT_SECRET: "",
    },
  },
});
