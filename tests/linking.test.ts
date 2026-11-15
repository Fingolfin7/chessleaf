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
  savedAnalysis: Record<string, unknown> = {},
  readings: {
    interpret?: (body: any) => unknown;
    revise?: (body: any, board: Record<string, any>) => unknown;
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
  let board: Record<string, any> = {
    id: "diagram-1",
    rect: [100, 100, 200, 200],
    fen,
    originalUrl: svg("Original diagram"),
    backgroundUrl: svg("Empty board"),
    sprites: { wK: svg("K"), bK: svg("k"), wP: svg("P"), bP: svg("p") },
    orientation: "white",
    rows: ["1111k111", ...Array(5).fill("11111111"), "1111P111", "1111K111"],
    uncertain: ["e2"],
    needsReview: true,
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
    if (path === "/api/library/config")
      return send({ hosted: false, authenticated: false });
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
        boards: [board],
      });
    if (path.endsWith("/analysis") && method === "GET")
      return send({ analysis: savedAnalysis });
    if (path.includes("/analysis/") && method === "PUT") return send(body);
    if (path.includes("/diagrams/") && method === "PUT") {
      const fields = board.fen.split(" ");
      if (body.turn) fields[1] = body.turn;
      if (body.rows) {
        fields[0] = body.rows
          .map((row: string) => row.replace(/1+/g, (run) => String(run.length)))
          .join("/");
        board = {
          ...board,
          rows: body.rows,
          corrected: true,
          needsReview: false,
          uncertain: [],
        };
      }
      board = { ...board, fen: fields.join(" ") };
      return send(board);
    }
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
    if (path.endsWith("/lines/revise") && readings.revise)
      return send(readings.revise(body, board));
    if (path.endsWith("/lines/interpret") && readings.interpret)
      return send(readings.interpret(body));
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

test("source interpretation uses the printed position and the diagram's side to move", async ({
  page,
}) => {
  const mock = await mockAPI(page);
  await page.goto("/");
  await page
    .getByRole("gridcell", { name: "e2 white pawn", exact: true })
    .click();
  await page.getByRole("gridcell", { name: "e4 empty", exact: true }).click();
  // Exploring does not change who moves first in the printed diagram.
  await page.getByLabel("Side to move in the diagram").selectOption("b");
  // The save follows the choice; wait for it rather than expect it at once.
  await expect
    .poll(
      () =>
        mock.calls.find((call) => call.path.endsWith("/diagrams/diagram-1"))
          ?.body,
    )
    .toEqual({ turn: "b" });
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

test("moves made by hand are saved as analysis with variations", async ({
  page,
}) => {
  const mock = await mockAPI(page);
  await page.goto("/");
  await page
    .getByRole("gridcell", { name: "e2 white pawn", exact: true })
    .click();
  await page.getByRole("gridcell", { name: "e4 empty", exact: true }).click();
  const own = page.getByRole("group", { name: "Your analysis" });
  await expect(
    own.getByRole("button", { name: "e4", exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await page
    .getByRole("gridcell", { name: "e2 white pawn", exact: true })
    .click();
  await page.getByRole("gridcell", { name: "e3 empty", exact: true }).click();
  await expect(own.locator(".variation")).toContainText("e3");
  const saves = () =>
    mock.calls.filter(
      (call) => call.method === "PUT" && call.path.includes("/analysis/"),
    );
  await expect.poll(() => saves().length).toBe(2);
  const last = saves()[1].body;
  expect(last.rootFen).toBe(fen);
  expect(last.nodes.map((node: any) => [node.parent, node.uci])).toEqual([
    [null, "e2e4"],
    [null, "e2e3"],
  ]);
  // Going back to a saved move replays it from the printed diagram.
  await own.getByRole("button", { name: "e4", exact: true }).click();
  await expect(
    page.getByRole("gridcell", { name: "e4 white pawn", exact: true }),
  ).toBeVisible();
  await own.getByRole("button", { name: "Remove e4", exact: true }).click();
  await expect(
    own.getByRole("button", { name: "e4", exact: true }),
  ).toHaveCount(0);
  await expect.poll(() => saves().at(-1)!.body.nodes.length).toBe(1);
});

test("engine moves use the reader's saved tree and stay separate from the enlarged diagram", async ({
  page,
}, testInfo) => {
  const mock = await mockAPI(page);
  await page.goto("/");
  await page
    .getByRole("gridcell", { name: "e2 white pawn", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Engine analysis", exact: true })
    .click();
  const suggestion = page.getByRole("button", { name: /^Play engine move / });
  await expect(suggestion).toBeVisible({ timeout: 20_000 });
  await expect(page.locator(".engine-evaluation-bar")).toHaveCount(0);
  // Stop the search so the clicked SAN cannot change between reading and playing it.
  await expect(
    page.getByRole("group", { name: "Engine second opinion" }),
  ).toHaveAttribute("data-phase", "done", { timeout: 20_000 });
  const san = await suggestion.innerText();
  const game = new Chess(fen);
  const move = game.move(san);
  await suggestion.click();
  await expect
    .poll(
      () =>
        mock.calls.find(
          (call) => call.method === "PUT" && call.path.includes("/analysis/"),
        )?.body.nodes[0]?.uci,
    )
    .toBe(move.lan);
  const own = page.getByRole("group", { name: "Your analysis" });
  await expect(
    own.getByRole("button", { name: san, exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Enlarge", exact: true }).click();
  await expect(page.locator(".engine-evaluation-bar")).toBeVisible({
    timeout: 20_000,
  });
  await expect
    .poll(async () => {
      const board = await page.locator(".diagram.is-expanded").boundingBox();
      const bar = await page.locator(".study-bar").boundingBox();
      return board!.y + board!.height < bar!.y;
    })
    .toBe(true);
  const board = await page.locator(".diagram.is-expanded").boundingBox();
  const evalBar = await page.locator(".engine-evaluation-bar").boundingBox();
  expect(evalBar!.x + evalBar!.width).toBeLessThan(board!.x);
  expect(evalBar!.x).toBeGreaterThanOrEqual(0);
  await page.screenshot({ path: testInfo.outputPath("engine-reader.png") });
  expect(
    mock.calls.filter(
      (call) => call.path.includes("/ai/") && call.method === "POST",
    ),
  ).toEqual([]);
});

test("saved analysis is offered again when the page is reopened", async ({
  page,
}) => {
  const game = new Chess(fen);
  game.move("e4");
  await mockAPI(
    page,
    {},
    {
      "diagram-1": {
        w: {
          rootFen: fen,
          current: "a",
          nodes: [
            { id: "a", parent: null, uci: "e2e4", san: "e4", fen: game.fen() },
          ],
        },
      },
    },
  );
  await page.goto("/");
  await page
    .getByRole("gridcell", { name: "e2 white pawn", exact: true })
    .click();
  const own = page.getByRole("group", { name: "Your analysis" });
  await own.getByRole("button", { name: "e4", exact: true }).click();
  await expect(
    page.getByRole("gridcell", { name: "e4 white pawn", exact: true }),
  ).toBeVisible();
});

test("removing a transposition removes the path actually played", async ({
  page,
}) => {
  const nodes = [
    ["Kf2", "Ke7", "Ke3", "Ke8"],
    ["Kd2", "Ke7", "Ke3", "Ke8"],
  ].flatMap((line, branch) => {
    const game = new Chess(fen);
    return line.map((san, i) => {
      const move = game.move(san);
      return {
        id: `${branch}-${i}`,
        parent: i ? `${branch}-${i - 1}` : null,
        uci: move.lan,
        san,
        fen: game.fen(),
      };
    });
  });
  expect(nodes[3].fen).toBe(nodes[7].fen);
  const mock = await mockAPI(
    page,
    {},
    { "diagram-1": { w: { rootFen: fen, current: null, nodes } } },
  );
  await page.goto("/");
  await page
    .getByRole("gridcell", { name: "e2 white pawn", exact: true })
    .click();
  const own = page.getByRole("group", { name: "Your analysis" });
  await own
    .locator(".variation")
    .getByRole("button", { name: "Ke8", exact: true })
    .click();
  await own.getByRole("button", { name: "Remove Ke8", exact: true }).click();
  await expect(
    own.locator(".variation").getByRole("button", { name: "Ke8", exact: true }),
  ).toHaveCount(0);
  await expect(
    own.getByRole("button", { name: "Ke8", exact: true }),
  ).toHaveCount(1);
  await expect
    .poll(() =>
      mock.calls
        .find(
          (call) => call.method === "PUT" && call.path.includes("/analysis/"),
        )
        ?.body.nodes.map((node: { id: string }) => node.id),
    )
    .toEqual(nodes.slice(0, -1).map((node) => node.id));
});

test("failed analysis saves persist across reload and can be retried", async ({
  page,
}) => {
  await mockAPI(page);
  let fail = true;
  await page.route("**/analysis/diagram-1", (route) =>
    fail
      ? route.fulfill({ status: 503, json: { detail: "Offline" } })
      : route.fulfill({ json: route.request().postDataJSON() }),
  );
  await page.goto("/");
  await page
    .getByRole("gridcell", { name: "e2 white pawn", exact: true })
    .click();
  await page.getByRole("gridcell", { name: "e4 empty", exact: true }).click();
  const retry = page.getByRole("button", { name: "Retry analysis save" });
  await expect(retry).toBeVisible();
  await page.reload();
  await expect(retry).toBeVisible();
  await page
    .getByRole("gridcell", { name: "e2 white pawn", exact: true })
    .click();
  await expect(
    page
      .getByRole("group", { name: "Your analysis" })
      .getByRole("button", { name: "e4", exact: true }),
  ).toBeVisible();
  fail = false;
  await retry.click();
  await expect(retry).toHaveCount(0);
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          Object.keys(localStorage).filter((key) =>
            key.startsWith("chessleaf:analysis-save:"),
          ).length,
      ),
    )
    .toBe(0);
});

test("queued saves stay with their account and only the legacy owner imports old saves", async ({
  page,
}) => {
  await mockAPI(page);
  let user = "1",
    legacyOwner = false;
  const writes: string[] = [];
  await page.route("**/api/library/config", (route) =>
    route.fulfill({
      json: {
        hosted: true,
        authenticated: true,
        accounts: true,
        legacyOwner,
        user: {
          id: user,
          username: `reader${user}`,
          name: `reader${user}`,
          email: `reader${user}@example.test`,
        },
      },
    }),
  );
  await page.route("**/analysis/diagram-1", (route) => {
    writes.push(route.request().headers()["x-chessleaf-account"]);
    return route.fulfill({ status: 503, json: { detail: "Offline" } });
  });
  await page.goto("/");
  await page
    .getByRole("gridcell", { name: "e2 white pawn", exact: true })
    .click();
  await page.getByRole("gridcell", { name: "e4 empty", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Retry analysis save" }),
  ).toBeVisible();
  const legacy = await page.evaluate(() => {
    const key = Object.keys(localStorage).find((key) =>
      key.startsWith("chessleaf:account:1:analysis-save:"),
    )!;
    const value = localStorage.getItem(key)!;
    const old = key.replace("chessleaf:account:1:", "chessleaf:");
    localStorage.setItem(old, value);
    return { key: old, value };
  });
  writes.length = 0;
  user = "2";
  await page.reload();
  await page
    .getByRole("gridcell", { name: "e2 white pawn", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: "Retry analysis save" }),
  ).toHaveCount(0);
  expect(writes).toEqual([]);
  expect(
    await page.evaluate((key) => localStorage.getItem(key), legacy.key),
  ).toBe(legacy.value);
  user = "1";
  legacyOwner = true;
  await page.evaluate(() => {
    for (const key of Object.keys(localStorage))
      if (key.startsWith("chessleaf:account:1:analysis-save:"))
        localStorage.removeItem(key);
  });
  await page.reload();
  await expect(
    page.getByRole("button", { name: "Retry analysis save" }),
  ).toBeVisible();
  await expect.poll(() => writes).toEqual(["1"]);
  expect(
    await page.evaluate((key) => localStorage.getItem(key), legacy.key),
  ).toBeNull();
});

test("a saved passage from an older position must be read again", async ({
  page,
}) => {
  const mock = await mockAPI(page);
  mock.links.push({
    id: "previous-passage",
    diagramId: "diagram-1",
    boardPage: 0,
    sourcePage: 0,
    rects: [],
    text: "1. e4",
    tree: { ...tree(), startFen: fen.replace(" w ", " b ") },
  });
  await page.goto("/");
  await page
    .getByRole("button", { name: "Passage 1 · Review needed", exact: true })
    .click();
  await expect(
    page.getByText("The diagram’s starting position changed.", {
      exact: false,
    }),
  ).toBeVisible();
  await expect(page.locator(".passage-panel .move-list button")).toHaveCount(0);
  await expect(page.getByLabel("Passage text")).toHaveValue("1. e4");
  await page.getByRole("button", { name: "Read passage", exact: true }).click();
  expect(
    mock.calls.find((call) => call.path.endsWith("/lines/interpret"))?.body.fen,
  ).toBe(fen);
  await page
    .getByRole("button", { name: "Save passage link", exact: true })
    .click();
  expect(
    mock.calls.find(
      (call) => call.path.endsWith("/lines") && call.method === "POST",
    )?.body.replaceId,
  ).toBe("previous-passage");
});

test("a misread diagram is corrected over the print and saved", async ({
  page,
}) => {
  const mock = await mockAPI(page);
  await page.goto("/");
  await page
    .getByRole("gridcell", { name: "e2 white pawn", exact: true })
    .click();
  await expect(page.locator(".study-summary")).toContainText(
    "Check the reading",
  );
  await page
    .getByRole("button", { name: "Correct position", exact: true })
    .click();
  const editor = page.getByRole("dialog", { name: "Correct diagram 1" });
  await expect(
    editor.getByRole("gridcell", { name: "e2 white pawn", exact: true }),
  ).toHaveClass(/is-uncertain/);
  // Picking up a piece from the board makes it the piece being placed.
  await editor
    .getByRole("gridcell", { name: "e2 white pawn", exact: true })
    .click();
  await editor.getByRole("gridcell", { name: "d2 empty", exact: true }).click();
  await editor
    .getByRole("gridcell", { name: "e2 white pawn", exact: true })
    .click();
  await expect(
    editor.getByRole("gridcell", { name: "d2 white pawn", exact: true }),
  ).toHaveClass(/is-changed/);
  await editor
    .getByRole("button", { name: "Save position", exact: true })
    .click();
  await expect(editor).toHaveCount(0);
  const call = mock.calls.find(
    (item) =>
      item.method === "PUT" && item.path.endsWith("/diagrams/diagram-1"),
  )!;
  expect(call.body.rows[6]).toBe("111P1111");
  expect(call.body.orientation).toBe("white");
  await expect(page.locator(".study-summary")).toContainText("Position saved");
  await expect(page.locator(".study-summary")).not.toContainText(
    "Check the reading",
  );
  await page
    .getByRole("gridcell", { name: "d2 white pawn", exact: true })
    .click();
  await page.getByRole("gridcell", { name: "d4 empty", exact: true }).click();
  await expect(
    page.getByRole("gridcell", { name: "d4 white pawn", exact: true }),
  ).toBeVisible();
});

test("a provider chosen while saved settings are still loading is kept", async ({
  page,
}) => {
  await mockAPI(page);
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  // Registered last, so it answers the settings request before the mock does.
  await page.route("**/api/ai/settings", async (route) => {
    await held;
    await route.fulfill({
      json: {
        provider: "local",
        model: "gpt-6-luna",
        hasApiKey: false,
        hasCodexLogin: false,
      },
    });
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await page
    .getByLabel("Read passages with", { exact: true })
    .selectOption("codex");
  release();
  await expect(
    page.getByRole("button", { name: "Connect Codex", exact: true }),
  ).toBeEnabled();
  await expect(
    page.getByLabel("Read passages with", { exact: true }),
  ).toHaveValue("codex");
});

/** The mocked reading, with each move placed where the transcript prints it. */
function placedTree(extra: Record<string, unknown> = {}) {
  const value: any = tree();
  value.transcript = "1. e4 (1. e3) Ke7 2. Kx9";
  value.moves[0].offset = 3;
  value.moves[0].printCheck = "agrees";
  value.moves[0].variations[0].moves[0].offset = 10;
  value.moves[0].variations[0].moves[0].printCheck = "agrees";
  value.moves[1].offset = 14;
  value.moves[1].printCheck = "check";
  value.errors = [
    {
      code: "illegal_move",
      message: "This move is not legal from its proposed parent position.",
      token: "Kx9",
      quote: "Kx9",
      offset: 21,
    },
  ];
  value.crossCheck = { source: "book", checked: 3, agrees: 2 };
  value.branches = [];
  return { ...value, ...extra };
}
async function readTwoAreas(page: Page) {
  await openPassage(page);
  await crop(page, [70, 400, 290, 50]);
  await crop(page, [430, 400, 290, 50]);
  await page
    .getByRole("button", { name: "Review passage", exact: true })
    .click();
}

test("the reading is shown beside the print and follows the board", async ({
  page,
}) => {
  await mockAPI(page, {}, {}, { interpret: () => placedTree() });
  await readTwoAreas(page);
  const reading = page.locator(".transcript-review");
  await expect(reading).toBeVisible();
  await expect(
    reading.locator(".transcript-text .transcript-move"),
  ).toHaveCount(3);
  await expect(
    reading.locator(".transcript-text .transcript-failed"),
  ).toHaveText(["Kx9"]);
  await expect(
    reading.getByRole("button", {
      name: "Ke7, check against the print",
      exact: true,
    }),
  ).toBeVisible();
  await expect(reading).toContainText("The book’s own text has 2 of 3 moves.");
  // The print is beside the reading on a desktop and above it on a phone.
  const print = await page.locator(".passage-compare .crop-list").boundingBox(),
    text = await reading.boundingBox();
  if (test.info().project.name === "desktop") {
    expect(text!.x).toBeGreaterThan(print!.x + print!.width - 1);
  } else {
    expect(text!.y).toBeGreaterThan(print!.y + print!.height - 1);
  }
  // Selecting a move in the reading plays it on the board.
  await reading.getByRole("button", { name: "e3", exact: true }).click();
  await expect(
    page.getByRole("gridcell", { name: "e3 white pawn", exact: true }),
  ).toBeAttached();
  await expect(
    reading.getByRole("button", { name: "e3", exact: true }),
  ).toHaveAttribute("aria-current", "step");
  // Stepping through the line marks the move in the reading.
  await page
    .getByRole("group", { name: "Linked move navigation", exact: true })
    .getByRole("button", { name: "Ke7", exact: true })
    .click();
  await expect(
    reading.getByRole("button", {
      name: "Ke7, check against the print",
      exact: true,
    }),
  ).toHaveAttribute("aria-current", "step");
  await expect(
    reading.getByRole("button", { name: "e3", exact: true }),
  ).not.toHaveAttribute("aria-current", "step");
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  await page.screenshot({
    path: `tmp/review-${test.info().project.name}.png`,
    fullPage: true,
  });
  // Editing the text still invalidates the reading.
  await page.getByLabel("Passage text").fill("1. e4 Ke7");
  await expect(reading).toHaveCount(0);
});

test("a suggested variation start is confirmed or moved by choosing a start", async ({
  page,
}) => {
  const branch = (status: string, current: string | null) => ({
    id: "m:v1",
    status,
    message:
      status === "suggested"
        ? "The model attached this variation where it cannot be played."
        : "You chose where this variation starts.",
    label: "1. e3",
    offset: 7,
    starts: [
      {
        key: "root",
        label: "from the diagram",
        agrees: true,
        current: current === "root",
      },
      {
        key: "m:a",
        label: "after 1 e4",
        agrees: false,
        current: current === "m:a",
      },
    ],
  });
  const suggested = () => {
    const value = placedTree({ branches: [branch("suggested", "root")] });
    value.moves[0].variations[0].moves[0].placement = "suggested";
    return value;
  };
  const mock = await mockAPI(
    page,
    {},
    {},
    {
      interpret: suggested,
      revise: (body) =>
        placedTree({
          draftId: `revised-${body.start}`,
          branches: [
            body.start === "none"
              ? { ...branch("omitted", null), message: "Left out." }
              : branch("chosen", body.start),
          ],
        }),
    },
  );
  await readTwoAreas(page);
  const starts = page.getByRole("region", { name: "Variation starts" });
  await expect(starts).toContainText("Suggested start");
  await expect(
    page
      .locator(".transcript-review")
      .getByRole("button", { name: "e3, suggested variation start" }),
  ).toBeVisible();
  const save = page.getByRole("button", {
    name: "Save passage link",
    exact: true,
  });
  await expect(save).toBeDisabled();
  await starts
    .getByRole("button", { name: "Keep this start", exact: true })
    .click();
  await expect(starts).toContainText("Start you chose");
  await expect(save).toBeEnabled();
  // Move it by hand, then leave it out.
  const select = starts.getByLabel("Start of variation 1. e3", { exact: true });
  await select.selectOption("m:a");
  await expect(select).toHaveValue("m:a");
  await select.selectOption("none");
  await expect(starts).toContainText("Left out");
  const revisions = mock.calls.filter((call) =>
    call.path.endsWith("/lines/revise"),
  );
  // The client names only the draft, the variation and an offered start.
  expect(revisions.map((call) => call.body)).toEqual([
    { draftId: "verified-draft", branch: "m:v1", start: "root" },
    { draftId: "revised-root", branch: "m:v1", start: "m:a" },
    { draftId: "revised-m:a", branch: "m:v1", start: "none" },
  ]);
  await save.click();
  await expect(
    page.getByRole("button", { name: "Passage link saved", exact: true }),
  ).toBeDisabled();
  expect(
    mock.calls.find(
      (call) => call.path.endsWith("/lines") && call.method === "POST",
    )?.body,
  ).toEqual({ draftId: "revised-none" });
});

test("a suggested diagram correction is saved only after confirming, then the passage is checked again", async ({
  page,
}) => {
  // The reading says a black pawn stands on a7, which recognition missed.
  const rows = [
    "1111k111",
    "p1111111",
    ...Array(4).fill("11111111"),
    "1111P111",
    "1111K111",
  ];
  const mock = await mockAPI(
    page,
    {},
    {},
    {
      interpret: () => ({
        startFen: fen,
        moves: [],
        errors: [
          {
            code: "illegal",
            message: "No legal move matches this position.",
            token: "a5",
            offset: 0,
          },
        ],
        transcript: "a5 e4",
        source: "local",
        draftId: "first-draft",
        branches: [],
        repair: {
          status: "suggest",
          verified: 0,
          total: 2,
          options: [
            {
              kind: "square",
              moves: 2,
              message:
                "This passage plays if there is a black pawn on a7; it was read as empty.",
              square: "a7",
              rows,
              orientation: "white",
              turn: "b",
            },
          ],
        },
      }),
      revise: (body, board) => {
        const game = new Chess(board.fen);
        game.move("a5");
        return {
          startFen: board.fen,
          moves: [
            {
              token: "a5",
              san: "a5",
              uci: "a7a5",
              fen: game.fen(),
              offset: 0,
              variations: [],
            },
          ],
          errors: [],
          transcript: "a5 e4",
          source: "local",
          draftId: "rechecked-draft",
          branches: [],
          warnings: ["Checked again from the corrected position."],
        };
      },
    },
  );
  await openPassage(page);
  await page
    .getByRole("button", { name: "Review passage", exact: true })
    .click();
  await page.getByLabel("Passage text").fill("a5 e4");
  await page.getByRole("button", { name: "Read passage", exact: true }).click();
  const repair = page.getByRole("region", { name: "Diagram correction" });
  await expect(repair).toContainText("black pawn on a7");
  // The editor opens with the suggestion filled in; closing it saves nothing.
  await repair
    .getByRole("button", { name: "Check in the editor", exact: true })
    .click();
  const editor = page.getByRole("dialog", { name: "Correct diagram 1" });
  await expect(
    editor.getByRole("gridcell", { name: "a7 black pawn", exact: true }),
  ).toHaveClass(/is-changed/);
  await editor.getByRole("button", { name: "Cancel", exact: true }).click();
  await repair
    .getByRole("button", { name: "Correct the diagram", exact: true })
    .click();
  await repair.getByRole("button", { name: "Cancel", exact: true }).click();
  expect(mock.calls.some((call) => call.method === "PUT")).toBe(false);
  await repair
    .getByRole("button", { name: "Correct the diagram", exact: true })
    .click();
  await expect(repair).toContainText("Save this correction to diagram 1?");
  await repair
    .getByRole("button", { name: "Save correction", exact: true })
    .click();
  await expect(page.locator(".passage-panel .move-list button")).toHaveText([
    "a5",
  ]);
  await expect(repair).toHaveCount(0);
  const put = mock.calls.find((call) => call.method === "PUT")!;
  expect(put.path).toContain("/diagrams/diagram-1");
  expect(put.body).toEqual({ rows, orientation: "white", turn: "b" });
  expect(
    mock.calls.filter((call) => call.path.endsWith("/lines/revise"))[0].body,
  ).toEqual({ draftId: "first-draft" });
  // No second reading was requested, from a model or otherwise.
  expect(
    mock.calls.filter((call) => call.path.endsWith("/lines/interpret")),
  ).toHaveLength(1);
  await page
    .locator(".passage-panel .move-list")
    .getByRole("button", { name: "a5", exact: true })
    .click();
  await expect(
    page.getByRole("gridcell", { name: "a5 black pawn", exact: true }),
  ).toBeAttached();
});
