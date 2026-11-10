import { test, expect, type Page } from "@playwright/test";
import { Chess } from "chess.js";
const fen = "4k3/8/8/8/8/8/4P3/4K3 w - - 0 1";
const bookId = "0123456789abcdef0123";
const svg = (text: string) =>
  "data:image/svg+xml," +
  encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="1000"><rect width="800" height="1000" fill="white"/><text x="80" y="440" font-size="20">${text}</text></svg>`,
  );
const image = svg("1. e4 (1. e3) Ke7");
function tree() {
  const game = new Chess(fen);
  game.move("e4");
  const firstFen = game.fen();
  game.move("Ke7");
  const secondFen = game.fen();
  const branch = new Chess(fen);
  branch.move("e3");
  return {
    startFen: fen,
    moves: [
      {
        token: "e4",
        san: "e4",
        uci: "e2e4",
        fen: firstFen,
        variations: [
          {
            startFen: fen,
            moves: [
              {
                token: "e3",
                san: "e3",
                uci: "e2e3",
                fen: branch.fen(),
                variations: [],
              },
            ],
          },
        ],
      },
      { token: "Ke7", san: "Ke7", uci: "e8e7", fen: secondFen, variations: [] },
    ],
    errors: [],
    transcript: "1. e4 (1. e3) Ke7",
    source: "local",
    draftId: "verified-draft",
  };
}
async function mockAPI(
  page: Page,
  initialSettings: {
    provider?: string;
    model?: string;
    hasApiKey?: boolean;
    hasCodexLogin?: boolean;
  } = {},
) {
  const links: any[] = [],
    calls: {
      path: string;
      method: string;
      body: any;
      session: string | undefined;
    }[] = [];
  let settings = {
    provider: "local",
    model: "gpt-6-luna",
    hasApiKey: false,
    hasCodexLogin: false,
    ...initialSettings,
  };
  await page.route("**/api/**", async (route) => {
    const request = route.request(),
      path = new URL(request.url()).pathname,
      method = request.method();
    const body =
      method === "POST" || method === "PUT" ? request.postDataJSON() : null;
    calls.push({
      path,
      method,
      body,
      session: request.headers()["x-chessleaf-session"],
    });
    const send = (json: unknown) => route.fulfill({ json });
    if (path === "/api/book" || path === `/api/books/${bookId}`)
      return send({
        id: bookId,
        title: "A Chessleaf test book",
        pageCount: 1,
        initialPage: 0,
      });
    if (path.endsWith("/pages/0"))
      return send({
        width: 800,
        height: 1000,
        imageUrl: image,
        boards: [
          {
            id: "diagram-1",
            rect: [100, 100, 200, 200],
            fen,
            originalUrl: svg("Original diagram"),
            backgroundUrl: svg("Empty board"),
            sprites: { wK: svg("K"), bK: svg("k"), wP: svg("P") },
            orientation: "white",
          },
        ],
      });
    if (path === "/api/ai/session")
      return send({ sessionToken: "test-pair-token" });
    if (path === "/api/ai/settings" && method === "GET") return send(settings);
    if (path === "/api/ai/settings" && method === "PUT") {
      settings = {
        ...settings,
        provider: body.provider,
        model: body.model,
        hasApiKey: settings.hasApiKey || !!body.apiKey,
      };
      return send(settings);
    }
    if (path.endsWith("/lines/interpret"))
      return send({
        ...tree(),
        source: body.mode === "model" ? settings.provider : "local",
      });
    if (path.endsWith("/lines") && method === "GET") return send({ links });
    if (path.endsWith("/lines") && method === "POST") {
      const interpretation = [...calls]
        .reverse()
        .find((call) => call.path.endsWith("/lines/interpret"))!.body;
      const link = {
        id: "saved-link",
        diagramId: interpretation.diagramId,
        boardPage: interpretation.boardPage,
        sourcePage: interpretation.sourcePage,
        rects: interpretation.rects,
        text: interpretation.text || tree().transcript,
        tree: tree(),
      };
      links.splice(0, links.length, link);
      return send(link);
    }
    if (path === "/api/ai/auth/start")
      return send({
        loginId: "login",
        userCode: "ABCD-EFGH",
        verificationUrl: "https://auth.openai.com/device",
        interval: 5,
        expiresAt: "2099-01-01T00:00:00Z",
      });
    if (path === "/api/ai/auth/poll") {
      settings.hasCodexLogin = true;
      return send({ status: "connected" });
    }
    if (path === "/api/ai/auth/disconnect") {
      settings.hasCodexLogin = false;
      return send({ status: "disconnected" });
    }
    return route.fulfill({
      status: 404,
      json: { detail: "Unknown mocked route" },
    });
  });
  return { calls, links };
}
async function openPassage(page: Page) {
  await page.goto("/");
  await expect(page.locator(".diagram")).toHaveCount(1);
  await page
    .getByRole("gridcell", { name: "e2 white pawn", exact: true })
    .click();
  await page.getByRole("button", { name: "Link passage", exact: true }).click();
}
async function crop(page: Page, rect: [number, number, number, number]) {
  const overlay = page.getByRole("group", {
    name: "Select a passage on the page",
    exact: true,
  });
  const box = await overlay.boundingBox();
  const x = box!.x + (rect[0] / 800) * box!.width,
    y = box!.y + (rect[1] / 1000) * box!.height;
  const endX = x + (rect[2] / 800) * box!.width,
    endY = y + (rect[3] / 1000) * box!.height;
  if (await page.evaluate(() => navigator.maxTouchPoints > 0)) {
    const client = await page.context().newCDPSession(page),
      scroll = await page.evaluate(() => scrollY);
    await client.send("Input.dispatchTouchEvent", {
      type: "touchStart",
      touchPoints: [{ x, y }],
    });
    for (let step = 1; step <= 5; step++)
      await client.send("Input.dispatchTouchEvent", {
        type: "touchMove",
        touchPoints: [
          { x: x + ((endX - x) * step) / 5, y: y + ((endY - y) * step) / 5 },
        ],
      });
    await client.send("Input.dispatchTouchEvent", {
      type: "touchEnd",
      touchPoints: [],
    });
    await client.detach();
    expect(await page.evaluate(() => scrollY)).toBe(scroll);
    return;
  }
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(endX, endY, { steps: 5 });
  await page.mouse.up();
}

test("crop, review, save and reopen a source-linked variation tree", async ({
  page,
}) => {
  const mock = await mockAPI(page);
  await openPassage(page);
  await crop(page, [70, 400, 290, 50]);
  await crop(page, [430, 400, 290, 50]);
  await expect(page.locator(".source-rectangle")).toHaveCount(2);
  await page
    .getByRole("button", { name: "Review passage", exact: true })
    .click();
  await expect(page.getByLabel("Passage text")).toHaveValue(
    "1. e4 (1. e3) Ke7",
  );
  await page.getByLabel("Passage text").fill("1. e4 (1. e3) Ke7");
  await page.getByRole("button", { name: "Read passage", exact: true }).click();
  await expect(page.locator(".passage-panel .move-list button")).toHaveCount(3);
  await page
    .locator(".passage-panel .move-list")
    .getByRole("button", { name: "e3", exact: true })
    .click();
  await expect(
    page.getByRole("gridcell", { name: "e3 white pawn", exact: true }),
  ).toBeAttached();
  await page.getByRole("button", { name: "Enlarge", exact: true }).click();
  const navigation = page.getByRole("group", {
    name: "Linked move navigation",
    exact: true,
  });
  await navigation.getByRole("button", { name: "Ke7", exact: true }).click();
  await expect(
    page.getByRole("gridcell", { name: "e7 black king", exact: true }),
  ).toBeVisible();
  await page.screenshot({
    path: `tmp/linking-${test.info().project.name}-expanded.png`,
  });
  await page
    .getByRole("button", { name: "Return to page", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Save passage link", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: "Passage link saved", exact: true }),
  ).toBeDisabled();
  expect(
    mock.calls.find(
      (call) => call.path.endsWith("/lines") && call.method === "POST",
    )?.body,
  ).toEqual({ draftId: "verified-draft" });
  const interpretation = mock.calls
    .filter((call) => call.path.endsWith("/lines/interpret"))
    .at(-1)!;
  expect(interpretation.body.rects).toHaveLength(2);
  expect(interpretation.body.mode).toBe("local");
  expect(mock.calls.some((call) => call.path.includes("/auth/"))).toBe(false);
  expect(
    mock.calls
      .filter((call) => call.path.endsWith("/lines/interpret"))
      .every((call) => call.body.mode === "local"),
  ).toBe(true);
  await page.reload();
  await expect(page.locator(".saved-source")).toHaveCount(2);
  await page.getByRole("button", { name: "Passage 1", exact: true }).click();
  await expect(page.locator(".passage-panel .move-list button")).toHaveCount(3);
  await page
    .locator(".passage-panel .move-list")
    .getByRole("button", { name: "Ke7", exact: true })
    .click();
  await expect(
    page.getByRole("gridcell", { name: "e7 black king", exact: true }),
  ).toBeAttached();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  await page.screenshot({
    path: `tmp/linking-${test.info().project.name}.png`,
    fullPage: true,
  });
});

test("model settings keep keys out of browser storage and model reading requires a click", async ({
  page,
}) => {
  const mock = await mockAPI(page);
  await page.goto("/");
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await page
    .getByLabel("Read passages with", { exact: true })
    .selectOption("api");
  await page
    .getByLabel("OpenAI API key", { exact: true })
    .fill("test-not-a-real-api-key");
  await page
    .getByRole("button", { name: "Save settings", exact: true })
    .click();
  await expect(page.getByRole("dialog").getByRole("status")).toContainText(
    "Settings saved.",
  );
  await expect(page.getByLabel("OpenAI API key", { exact: true })).toHaveValue(
    "",
  );
  expect(
    await page.evaluate(() =>
      JSON.stringify({ ...localStorage, ...sessionStorage }),
    ),
  ).not.toContain("test-not-a-real-api-key");
  expect(
    mock.calls.filter((call) => call.path.endsWith("/lines/interpret")),
  ).toHaveLength(0);
  await page.getByRole("button", { name: "Close settings" }).click();
  await page
    .getByRole("gridcell", { name: "e2 white pawn", exact: true })
    .click();
  await page.getByRole("button", { name: "Link passage", exact: true }).click();
  await page
    .getByRole("button", { name: "Review passage", exact: true })
    .click();
  await page.getByLabel("Passage text").fill("1. e4");
  await page
    .getByRole("button", { name: "Read passage with model", exact: true })
    .click();
  await expect(page.locator(".passage-result-heading")).toContainText(
    "OpenAI API",
  );
  const call = mock.calls.find((call) =>
    call.path.endsWith("/lines/interpret"),
  )!;
  expect(call.body.mode).toBe("model");
  expect(call.session).toBe("test-pair-token");
});

test("Codex sign-in starts and polls only when requested", async ({ page }) => {
  const mock = await mockAPI(page);
  await page.goto("/");
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await page
    .getByLabel("Read passages with", { exact: true })
    .selectOption("codex");
  expect(mock.calls.some((call) => call.path.includes("/auth/"))).toBe(false);
  await page
    .getByRole("button", { name: "Connect Codex", exact: true })
    .click();
  await expect(page.locator(".login-instructions code")).toHaveText(
    "ABCD-EFGH",
  );
  expect(
    mock.calls.filter((call) => call.path.endsWith("/auth/poll")),
  ).toHaveLength(0);
  await page
    .getByRole("button", { name: "Check sign-in", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: "Disconnect Codex", exact: true }),
  ).toBeVisible();
});

test("pairing fragments are removed from the address and stored only for the session", async ({
  page,
}) => {
  await mockAPI(page);
  await page.goto("/#connect=phone-session");
  await expect(page.locator(".diagram")).toHaveCount(1);
  expect(await page.evaluate(() => location.hash)).toBe("");
  expect(
    await page.evaluate(() => sessionStorage.getItem("chessleaf:session")),
  ).toBe("phone-session");
  expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain(
    "phone-session",
  );
});

test("source interpretation uses the printed position after exploring moves", async ({
  page,
}) => {
  const mock = await mockAPI(page);
  await page.goto("/");
  await page
    .getByRole("gridcell", { name: "e2 white pawn", exact: true })
    .click();
  await page.getByRole("gridcell", { name: "e4 empty", exact: true }).click();
  await page.getByRole("button", { name: "Link passage", exact: true }).click();
  await page
    .getByRole("button", { name: "Review passage", exact: true })
    .click();
  await page.getByLabel("Passage text").fill("1... Ke7");
  await page.getByRole("button", { name: "Read passage", exact: true }).click();
  await expect(page.locator(".passage-result")).toBeVisible();
  const call = mock.calls.find((call) =>
    call.path.endsWith("/lines/interpret"),
  )!;
  expect(call.body.fen.split(" ")[0]).toBe(fen.split(" ")[0]);
  expect(call.body.fen.split(" ")[1]).toBe("b");
});

test("editing a passage invalidates its verified draft and docked move tree", async ({
  page,
}) => {
  await mockAPI(page);
  await openPassage(page);
  await page
    .getByRole("button", { name: "Review passage", exact: true })
    .click();
  await page.getByLabel("Passage text").fill("1. e4");
  await page.getByRole("button", { name: "Read passage", exact: true }).click();
  await expect(
    page.getByRole("group", { name: "Linked move navigation", exact: true }),
  ).toBeVisible();
  await page.getByLabel("Passage text").fill("1. e3");
  await expect(
    page.getByRole("group", { name: "Linked move navigation", exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Save passage link", exact: true }),
  ).toBeDisabled();
});

test("a connected model reads crop images directly on the first review action", async ({
  page,
}) => {
  const mock = await mockAPI(page, { provider: "api", hasApiKey: true });
  await openPassage(page);
  await expect(
    page.getByRole("checkbox", { name: "Use gpt-6-luna", exact: true }),
  ).toBeChecked();
  await crop(page, [70, 400, 290, 50]);
  expect(
    mock.calls.filter((call) => call.path.endsWith("/lines/interpret")),
  ).toHaveLength(0);
  await page
    .getByRole("button", { name: "Review passage", exact: true })
    .click();
  await expect(page.locator(".passage-result-heading")).toContainText(
    "OpenAI API",
  );
  await expect(page.getByLabel("Passage text")).toHaveValue(
    "1. e4 (1. e3) Ke7",
  );
  await expect(
    page.getByRole("button", { name: "Save passage link", exact: true }),
  ).toBeEnabled();
  let calls = mock.calls.filter((call) =>
    call.path.endsWith("/lines/interpret"),
  );
  expect(calls).toHaveLength(1);
  expect(calls[0].body.mode).toBe("model");
  expect(calls[0].body.rects).toHaveLength(1);
  expect(calls[0].body).not.toHaveProperty("text");
  expect(calls[0].session).toBe("test-pair-token");
  await page
    .getByRole("button", { name: "Use local backup", exact: true })
    .click();
  await expect(page.locator(".passage-result-heading")).toContainText(
    "Local recognition",
  );
  calls = mock.calls.filter((call) => call.path.endsWith("/lines/interpret"));
  expect(calls).toHaveLength(2);
  expect(calls[1].body.mode).toBe("local");
  expect(calls[1].body).not.toHaveProperty("text");
  await page
    .getByRole("button", { name: "Read passage with model", exact: true })
    .click();
  await expect(page.locator(".passage-result-heading")).toContainText(
    "OpenAI API",
  );
  calls = mock.calls.filter((call) => call.path.endsWith("/lines/interpret"));
  expect(calls).toHaveLength(3);
  expect(calls[2].body.mode).toBe("model");
  expect(calls[2].body).not.toHaveProperty("text");
  await page
    .getByLabel("Passage text")
    .fill("Consider this alternative: 1. e3");
  await page
    .getByRole("button", { name: "Read passage with model", exact: true })
    .click();
  await expect(page.locator(".passage-result-heading")).toContainText(
    "OpenAI API",
  );
  calls = mock.calls.filter((call) => call.path.endsWith("/lines/interpret"));
  expect(calls).toHaveLength(4);
  expect(calls[3].body.text).toBe("Consider this alternative: 1. e3");
});
