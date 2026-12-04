import { defineConfig, devices } from "@playwright/test";
// Agents working in separate checkouts shift the port so they never share a server.
const port = 5175 + Number(process.env.CHESSLEAF_PORT_OFFSET ?? 0);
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
    command: `npm run dev -- --host 127.0.0.1 --port ${port}`,
    url: `http://127.0.0.1:${port}`,
    reuseExistingServer: false,
  },
});
