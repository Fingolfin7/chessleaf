import { test, expect } from "@playwright/test";

test.skip(
  !process.env.CHESSLEAF_TEST_BOOK,
  "Supply the private test PDF through CHESSLEAF_TEST_BOOK.",
);

test("real local passage links survive reload and replay on the scanned artwork", async ({
  page,
  request,
}) => {
  const errors: string[] = [];
  const interpretations: {
    mode: string;
    text?: string;
    rects: number[][];
    fen: string;
  }[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("request", (req) => {
    if (new URL(req.url()).pathname.endsWith("/lines/interpret"))
      interpretations.push(req.postDataJSON());
  });
  const book = await (await request.get("/api/book")).json();
  expect(book.id).toBeTruthy();
  const previousLinks = await (
    await request.get(`/api/books/${book.id}/lines?sourcePage=18`)
  ).json();
  await page.goto("/");
  await expect(page.locator(".diagram")).toHaveCount(3, { timeout: 120_000 });
  await expect(page.getByLabel("Page number")).toHaveValue("19");
  const board = page.getByRole("region", { name: "Diagram 2", exact: true });
  await board
    .getByRole("gridcell", { name: "f1 white king", exact: true })
    .click();
  await page.getByRole("button", { name: "Link passage", exact: true }).click();
  // Enter text first: the real local endpoint can parse it without running OCR.
  const line = "1. Kf2 Kd7 2. Kg3";
  await page.getByLabel("Passage text").fill(line);
  await page
    .locator(".book-page")
    .evaluate((element) => element.scrollIntoView({ block: "start" }));
  const selection = page.getByRole("group", {
    name: "Select a passage on the page",
    exact: true,
  });
  const bounds = await selection.boundingBox();
  expect(bounds).not.toBeNull();
  const start = {
    x: bounds!.x + bounds!.width * 0.075,
    y: bounds!.y + bounds!.height * 0.365,
  };
  const end = {
    x: bounds!.x + bounds!.width * 0.46,
    y: bounds!.y + bounds!.height * 0.43,
  };
  if (await page.evaluate(() => navigator.maxTouchPoints > 0)) {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchStart",
      touchPoints: [start],
    });
    for (let step = 1; step <= 6; step++)
      await cdp.send("Input.dispatchTouchEvent", {
        type: "touchMove",
        touchPoints: [
          {
            x: start.x + ((end.x - start.x) * step) / 6,
            y: start.y + ((end.y - start.y) * step) / 6,
          },
        ],
      });
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchEnd",
      touchPoints: [],
    });
    await cdp.detach();
  } else {
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    await page.mouse.move(end.x, end.y, { steps: 6 });
    await page.mouse.up();
  }
  await expect(page.locator(".source-rectangle")).toHaveCount(1);
  await page
    .getByRole("button", { name: "Review passage", exact: true })
    .click();
  await expect(page.locator(".passage-panel .move-list button")).toHaveCount(3);
  await expect(page.getByLabel("Passage text")).toHaveValue(line);
  expect(interpretations).toHaveLength(1);
  expect(interpretations[0].mode).toBe("local");
  expect(interpretations[0].text).toBe(line);
  expect(interpretations[0].rects).toHaveLength(1);
  const savedResponse = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname.endsWith("/lines") &&
      response.request().method() === "POST",
  );
  await page
    .getByRole("button", { name: "Save passage link", exact: true })
    .click();
  const response = await savedResponse;
  expect(response.ok()).toBe(true);
  const saved = await response.json();
  expect(saved.tree.startFen).toBe(interpretations[0].fen);
  await expect(
    page.getByRole("button", { name: "Passage link saved", exact: true }),
  ).toBeDisabled();
  await page.reload();
  await expect(page.locator(".saved-source")).toHaveCount(
    previousLinks.links.length + 1,
  );
  await page.locator(".saved-source").last().click();
  await expect(page.locator(".passage-panel .move-list button")).toHaveCount(3);
  await page.getByRole("button", { name: "Enlarge", exact: true }).click();
  const moves = page.getByRole("group", {
    name: "Linked move navigation",
    exact: true,
  });
  await moves.getByRole("button", { name: "Kf2", exact: true }).click();
  await expect(
    board.getByRole("gridcell", { name: "f2 white king", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Undo", exact: true }),
  ).toBeEnabled();
  await expect(page.locator(".study-summary")).not.toContainText("not legal");
  await moves.getByRole("button", { name: "Kg3", exact: true }).click();
  await expect(
    board.getByRole("gridcell", { name: "g3 white king", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Undo", exact: true }),
  ).toBeEnabled();
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(
    board.getByRole("gridcell", { name: "f2 white king", exact: true }),
  ).toBeVisible();
  await moves.getByRole("button", { name: "Kg3", exact: true }).click();
  await expect(
    board.getByRole("gridcell", { name: "g3 white king", exact: true }),
  ).toBeVisible();
  await expect(page.locator(".study-summary")).not.toContainText("not legal");
  await expect(page.getByRole("alert")).toHaveCount(0);
  expect(errors).toEqual([]);
  await page.screenshot({
    path: `tmp/live-linked-${test.info().project.name}.png`,
  });
});
