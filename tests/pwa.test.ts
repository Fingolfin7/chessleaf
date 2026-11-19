import { chromium, expect, test, type Page } from "@playwright/test";
import { readFile, writeFile, copyFile, unlink, mkdir } from "node:fs/promises";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

async function controlled(page: Page) {
  await page.goto("/");
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.reload();
  await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller));
}

test("production manifest, icons, worker and Chrome installability", async ({
  page,
  request,
}, testInfo) => {
  await page.goto("/leaf.svg");
  await page.evaluate(() => caches.open("chessleaf-obsolete"));
  await controlled(page);
  expect(await page.evaluate(() => caches.keys())).not.toContain(
    "chessleaf-obsolete",
  );
  const href = await page.locator('link[rel="manifest"]').getAttribute("href");
  expect(href).toBe("/manifest.webmanifest");
  const manifest = await (await request.get(href!)).json();
  expect(manifest).toMatchObject({
    name: "Chessleaf",
    display: "standalone",
    start_url: "/",
    scope: "/",
    theme_color: "#285e60",
    background_color: "#edf1f3",
  });
  expect(manifest.icons.map((icon: { sizes: string }) => icon.sizes)).toEqual([
    "192x192",
    "512x512",
    "512x512",
  ]);
  for (const icon of manifest.icons) {
    const response = await request.get(icon.src);
    expect(response.ok()).toBeTruthy();
    expect(response.headers()["content-type"]).toBe("image/png");
    const data = await response.body();
    expect(`${data.readUInt32BE(16)}x${data.readUInt32BE(20)}`).toBe(
      icon.sizes,
    );
  }
  expect((await request.get("/apple-touch-icon.png")).ok()).toBeTruthy();
  for (const path of ["/", "/index.html", "/sw.js"]) {
    expect((await request.get(path)).headers()["cache-control"]).toBe(
      "no-cache",
    );
  }
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Page.enable");
  const result = await cdp.send("Page.getInstallabilityErrors");
  await testInfo.attach("chrome-installability.json", {
    body: JSON.stringify(result, null, 2),
    contentType: "application/json",
  });
  expect(
    result.installabilityErrors.filter(
      (error) => error.errorId !== "in-incognito",
    ),
  ).toEqual([]);
  // Playwright's default contexts are incognito. A disposable regular profile
  // checks the actual browser criteria without touching the owner's profile.
  const profile = await mkdtemp(join(tmpdir(), "chessleaf-installability-"));
  const regular = await chromium.launchPersistentContext(profile, {
    channel: "chrome",
    headless: true,
    baseURL: new URL(page.url()).origin,
    viewport: testInfo.project.use.viewport,
  });
  try {
    const installedPage = await regular.newPage();
    await controlled(installedPage);
    const session = await regular.newCDPSession(installedPage);
    await session.send("Page.enable");
    const regularResult = await session.send("Page.getInstallabilityErrors");
    await testInfo.attach("chrome-regular-installability.json", {
      body: JSON.stringify(regularResult, null, 2),
      contentType: "application/json",
    });
    expect(regularResult.installabilityErrors).toEqual([]);
  } finally {
    await regular.close();
    await rm(profile, { recursive: true, force: true });
  }
});

test("install action follows the browser prompt and hides once installed", async ({
  page,
}) => {
  await controlled(page);
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await page.evaluate(() => {
    const event = new Event("beforeinstallprompt", { cancelable: true });
    Object.assign(event, {
      prompt: async () => {
        document.body.dataset.installPrompted = "yes";
      },
      userChoice: Promise.resolve({ outcome: "accepted" }),
    });
    window.dispatchEvent(event);
  });
  await page
    .getByRole("button", { name: "Install Chessleaf", exact: true })
    .click();
  expect(await page.locator("body").getAttribute("data-install-prompted")).toBe(
    "yes",
  );
  await page.evaluate(() => window.dispatchEvent(new Event("appinstalled")));
  await expect(
    page.getByRole("button", { name: "Install Chessleaf", exact: true }),
  ).toHaveCount(0);
});

test("API stays on the network, cached shell explains offline and retries", async ({
  page,
  context,
}) => {
  await controlled(page);
  const response = page.waitForResponse((response) =>
    response.url().endsWith("/api/health"),
  );
  expect(
    await page.evaluate(async () => (await fetch("/api/health")).ok),
  ).toBeTruthy();
  expect((await response).fromServiceWorker()).toBeFalsy();
  expect(
    await page.evaluate(async () => {
      const keys = await Promise.all(
        (await caches.keys()).map(async (name) =>
          (await (await caches.open(name)).keys()).map(
            (request) => request.url,
          ),
        ),
      );
      return keys
        .flat()
        .filter((url) => new URL(url).pathname.startsWith("/api/"));
    }),
  ).toEqual([]);
  // Even an unrelated cache cannot trick the worker into returning private data.
  await page.evaluate(async () => {
    const cache = await caches.open("poison-test");
    for (const url of [
      "/api/health",
      "/api/private/worker.js",
      "/api/private/engine.wasm",
    ]) {
      await cache.put(url, new Response("private stale data"));
    }
  });
  await context.setOffline(true);
  for (const url of [
    "/api/health",
    "/api/private/worker.js",
    "/api/private/engine.wasm",
  ]) {
    expect(
      await page.evaluate(async (url) => {
        try {
          await fetch(url);
          return "cached";
        } catch {
          return "network-failed";
        }
      }, url),
    ).toBe("network-failed");
  }
  await page.reload();
  await expect(
    page.getByRole("heading", { name: "Chessleaf can't reach your library." }),
  ).toBeVisible();
  await expect(
    page.getByText(/Check your internet connection and retry/),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Retry", exact: true }),
  ).toBeVisible();
  await context.setOffline(false);
  await page.getByRole("button", { name: "Retry", exact: true }).click();
  await expect(
    page.getByRole("link", { name: "Chessleaf home" }),
  ).toBeVisible();
});

test("a downloaded range opens cold offline with its playable diagrams", async ({
  page,
  context,
}) => {
  const book = {
    id: "offline-study",
    title: "An original offline study",
    pageCount: 13,
  };
  const prefix = `/api/books/${book.id}`;
  let failedImage = -1;
  const image =
    '<svg xmlns="http://www.w3.org/2000/svg" width="480" height="640"><rect width="480" height="640" fill="#e3ecec"/></svg>';
  await context.route(/\/api\/books?(?:\/|$)/, async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/api/books")
      return route.fulfill({ json: { books: [book] } });
    if (path === "/api/book" || path === prefix)
      return route.fulfill({ json: book });
    const match = path.match(/\/pages\/(\d+)(\/image)?$/);
    if (match?.[2] && Number(match[1]) === failedImage)
      return route.fulfill({ status: 503 });
    if (match?.[2] || path.includes("/assets/"))
      return route.fulfill({ contentType: "image/svg+xml", body: image });
    if (match)
      return route.fulfill({
        json: {
          width: 480,
          height: 640,
          imageUrl: `${prefix}/pages/${match[1]}/image`,
          boards: [
            {
              id: "printed-board",
              rect: [60, 100, 360, 360],
              fen: "4k3/8/8/8/8/3p4/4P3/4K3 w - - 0 1",
              originalUrl: `${prefix}/assets/original.png`,
              backgroundUrl: `${prefix}/assets/background.png`,
              sprites: Object.fromEntries(
                ["wK", "wP", "bK", "bP"].map((key) => [
                  key,
                  `${prefix}/assets/${key}.png`,
                ]),
              ),
            },
          ],
        },
      });
    if (path.endsWith("/lines")) return route.fulfill({ json: { links: [] } });
    if (path.endsWith("/artwork"))
      return route.fulfill({ json: { scanning: true } });
    return route.fulfill({ json: {} });
  });
  await controlled(page);
  await page.getByRole("button", { name: "Next page" }).click();
  await page.getByRole("button", { name: "Download pages 2–11" }).click();
  await expect(page.getByText("Saved offline: pages 2–11")).toBeVisible();

  // An interrupted replacement leaves the previous range intact.
  failedImage = 11;
  await page.getByRole("button", { name: "Next page" }).click();
  await page.getByRole("button", { name: "Download pages 3–12" }).click();
  await expect(page.getByRole("alert")).toContainText(
    "Couldn't download the images for page 12",
  );
  await expect(page.getByText("Saved offline: pages 2–11")).toBeVisible();

  await page.close();
  await context.unrouteAll({ behavior: "wait" });
  await context.setOffline(true);
  const offline = await context.newPage();
  await offline.goto("/");
  await expect(
    offline.getByRole("heading", { name: book.title }),
  ).toBeVisible();
  await expect(offline.getByLabel("Page number")).toHaveValue("2");
  await expect(
    offline.getByRole("button", { name: "Previous page" }),
  ).toBeDisabled();
  const pageImage = offline.getByRole("img", {
    name: `Page 2 of ${book.title}`,
  });
  await expect
    .poll(() =>
      pageImage.evaluate((image: HTMLImageElement) => image.naturalWidth),
    )
    .toBe(480);
  await offline.getByRole("button", { name: "Explore diagram 1" }).click();
  await offline.getByRole("gridcell", { name: "e2 white pawn" }).click();
  await offline.getByRole("gridcell", { name: /^e4 / }).click();
  await expect(
    offline.getByRole("gridcell", { name: "e4 white pawn" }),
  ).toBeVisible();
  await offline.getByRole("button", { name: "Undo" }).click();
  await expect(
    offline.getByRole("gridcell", { name: "e2 white pawn" }),
  ).toBeVisible();
  await offline.getByRole("button", { name: "Return to page" }).click();
  await offline.getByRole("button", { name: "Next page" }).click();
  await expect(
    offline.getByRole("img", { name: `Page 3 of ${book.title}` }),
  ).toBeVisible();
  await offline.reload();
  await expect(
    offline.getByRole("img", { name: `Page 3 of ${book.title}` }),
  ).toBeVisible();
  await offline.getByRole("button", { name: "Remove download" }).click();
  await expect(
    offline.getByRole("heading", {
      name: "Chessleaf can't reach your library.",
    }),
  ).toBeVisible();
});

test("engine workers and WASM cache only after first use", async ({
  page,
  context,
}) => {
  const directory = resolve("dist/engine");
  await mkdir(directory, { recursive: true });
  await writeFile(
    resolve(directory, "pwa-test-worker.js"),
    "self.onmessage=()=>postMessage('ready');",
  );
  await writeFile(
    resolve(directory, "pwa-test.wasm"),
    new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]),
  );
  try {
    await controlled(page);
    const cached = () =>
      page.evaluate(async () => {
        const requests = await Promise.all(
          (await caches.keys()).map(async (key) =>
            (await (await caches.open(key)).keys()).map(
              (request) => request.url,
            ),
          ),
        );
        return requests.flat().filter((url) => url.includes("/engine/"));
      });
    expect(await cached()).toEqual([]);
    await page.evaluate(async () => {
      await fetch("/engine/pwa-test-worker.js");
      await WebAssembly.compileStreaming(fetch("/engine/pwa-test.wasm"));
    });
    expect(await cached()).toHaveLength(2);
    await context.setOffline(true);
    expect(
      await page.evaluate(async () => {
        const worker = await fetch("/engine/pwa-test-worker.js");
        await WebAssembly.compileStreaming(fetch("/engine/pwa-test.wasm"));
        return worker.ok;
      }),
    ).toBeTruthy();
  } finally {
    await context.setOffline(false);
    await unlink(resolve(directory, "pwa-test-worker.js"));
    await unlink(resolve(directory, "pwa-test.wasm"));
  }
});

test("an existing worker survives rebuilt HTML and deleted old hashes", async ({
  page,
  context,
}) => {
  await controlled(page);
  const indexPath = resolve("dist/index.html");
  const original = await readFile(indexPath, "utf8");
  const oldAsset = original.match(/src="(\/assets\/[^"']+\.js)"/)![1];
  const newAsset = oldAsset.replace(/\.js$/, "-pwa-rebuild.js");
  const oldPath = resolve("dist" + oldAsset);
  const newPath = resolve("dist" + newAsset);
  const contents = await readFile(oldPath);
  try {
    await copyFile(oldPath, newPath);
    // Change both the entry URL and the encoded static-import graph.
    const changed = original
      .replaceAll(oldAsset, newAsset)
      .replaceAll(encodeURIComponent(oldAsset), encodeURIComponent(newAsset));
    await writeFile(indexPath, changed);
    await unlink(oldPath);
    await page.reload();
    await expect(
      page.getByRole("link", { name: "Chessleaf home" }),
    ).toBeVisible();
    expect(await page.locator(`script[src="${newAsset}"]`).count()).toBe(1);
    await context.setOffline(true);
    await page.reload();
    await expect(
      page.getByRole("heading", {
        name: "Chessleaf can't reach your library.",
      }),
    ).toBeVisible();
    expect(await page.locator(`script[src="${newAsset}"]`).count()).toBe(1);
  } finally {
    await context.setOffline(false);
    await writeFile(oldPath, contents);
    await writeFile(indexPath, original);
    await unlink(newPath);
  }
});
