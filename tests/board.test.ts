import { test, expect, type Page } from "@playwright/test";

test.use({ hasTouch: true });
test.beforeEach(async ({ page }) => {
  await page.goto("/tests/board-harness.html");
});
const square = (page: Page, name: string) =>
  page.getByRole("gridcell", { name: new RegExp("^" + name + " ") });
const status = async (page: Page) =>
  JSON.parse(await page.getByLabel("Board status").innerText());

test("tap moves legally, refuses an illegal move, and resets the exact scan", async ({
  page,
}) => {
  const original = await page
    .locator(".chessleaf-board-image")
    .getAttribute("src");
  await square(page, "e2").tap();
  await square(page, "e4").tap();
  await expect(square(page, "e4")).toHaveAccessibleName("e4 white pawn");
  await expect.poll(async () => (await status(page)).moves).toEqual(["e4"]);
  expect(
    await page.locator(".chessleaf-board-image").getAttribute("src"),
  ).not.toBe(original);
  await square(page, "d3").tap();
  await square(page, "d6").tap();
  await expect.poll(async () => (await status(page)).moves).toEqual(["e4"]);
  await page.getByRole("button", { name: "Reset", exact: true }).click();
  await expect(page.locator(".chessleaf-board-image")).toHaveAttribute(
    "src",
    original!,
  );
  await expect(square(page, "e2")).toHaveAccessibleName("e2 white pawn");
});

test("drag moves immediately and undo restores the original image", async ({
  page,
}) => {
  const from = await square(page, "e2").boundingBox(),
    to = await square(page, "e4").boundingBox();
  await page.mouse.move(from!.x + from!.width / 2, from!.y + from!.height / 2);
  await page.mouse.down();
  await page.mouse.move(to!.x + to!.width / 2, to!.y + to!.height / 2, {
    steps: 8,
  });
  await expect(page.locator(".chessleaf-drag-piece")).toBeVisible();
  await page.mouse.up();
  await expect(square(page, "e4")).toHaveAccessibleName("e4 white pawn");
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect.poll(async () => (await status(page)).canUndo).toBe(false);
  await expect(square(page, "e2")).toHaveAccessibleName("e2 white pawn");
});

test("keyboard plays captures and UCI API plays moves", async ({ page }) => {
  await square(page, "e2").focus();
  await page.keyboard.press("Enter");
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("Enter");
  await expect(square(page, "d3")).toHaveAccessibleName("d3 white pawn");
  await expect.poll(async () => (await status(page)).moves).toEqual(["exd3"]);
  await page.getByRole("button", { name: "Reset", exact: true }).click();
  await page.getByRole("button", { name: "Play UCI", exact: true }).click();
  await expect.poll(async () => (await status(page)).moves).toEqual(["e4"]);
});

test("promotion uses book sprites and requires an explicit choice", async ({
  page,
}) => {
  await page
    .getByRole("button", { name: "Promotion position", exact: true })
    .click();
  await square(page, "a7").tap();
  await square(page, "a8").tap();
  await expect(page.getByRole("dialog")).toBeVisible();
  await page
    .getByRole("button", { name: "Promote to rook", exact: true })
    .click();
  await expect(square(page, "a8")).toHaveAccessibleName("a8 white rook");
  await expect(page.getByRole("dialog")).toBeHidden();
});

test("missing artwork blocks a move without changing the original diagram", async ({
  page,
}) => {
  await page
    .getByRole("button", { name: "Missing artwork", exact: true })
    .click();
  await square(page, "e2").tap();
  await square(page, "e4").tap();
  await expect(square(page, "e2")).toHaveAccessibleName("e2 white pawn");
  await expect.poll(async () => (await status(page)).moves).toEqual([]);
  await expect
    .poll(async () => (await status(page)).message)
    .toContain("artwork");
});

test("changing side after moving keeps the reconstructed position visible", async ({
  page,
}) => {
  const original = await page
    .locator(".chessleaf-board-image")
    .getAttribute("src");
  await page.getByRole("button", { name: "Play UCI", exact: true }).click();
  await page
    .getByRole("button", { name: "Black to move", exact: true })
    .click();
  expect(
    await page.locator(".chessleaf-board-image").getAttribute("src"),
  ).not.toBe(original);
  await expect(square(page, "e4")).toHaveAccessibleName("e4 white pawn");
});

test("loading a parsed position updates artwork and invalid positions preserve it", async ({
  page,
}) => {
  await page
    .getByRole("button", { name: "Load position", exact: true })
    .click();
  await expect(square(page, "e4")).toHaveAccessibleName("e4 white pawn");
  const fen = "4k3/8/8/8/4P3/3p4/8/4K3 b - - 0 1";
  await expect.poll(async () => (await status(page)).fen).toBe(fen);
  await page
    .getByRole("button", { name: "Load invalid position", exact: true })
    .click();
  await expect.poll(async () => (await status(page)).fen).toBe(fen);
  await expect
    .poll(async () => (await status(page)).message)
    .toContain("could not be loaded");
});

test("flipped orientation preserves coordinates for tap moves", async ({
  page,
}) => {
  await page.getByRole("button", { name: "Flip", exact: true }).click();
  await expect(page.getByRole("gridcell").first()).toHaveAccessibleName(
    "h1 empty",
  );
  await square(page, "e2").tap();
  await square(page, "e4").tap();
  await expect(square(page, "e4")).toHaveAccessibleName("e4 white pawn");
});

test("castling moves both original pieces and en passant removes the captured pawn", async ({
  page,
}) => {
  await page
    .getByRole("button", { name: "Castling position", exact: true })
    .click();
  await square(page, "e1").tap();
  await square(page, "g1").tap();
  await expect(square(page, "f1")).toHaveAccessibleName("f1 white rook");
  await expect(square(page, "g1")).toHaveAccessibleName("g1 white king");
  await page
    .getByRole("button", { name: "En passant position", exact: true })
    .click();
  await square(page, "e5").tap();
  await square(page, "d6").tap();
  await expect(square(page, "d6")).toHaveAccessibleName("d6 white pawn");
  await expect(square(page, "d5")).toHaveAccessibleName("d5 empty");
});

test("mobile finger dragging moves a piece without scrolling the page", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const from = await square(page, "e2").boundingBox(),
    to = await square(page, "e4").boundingBox();
  const client = await page.context().newCDPSession(page);
  const start = { x: from!.x + from!.width / 2, y: from!.y + from!.height / 2 };
  const end = { x: to!.x + to!.width / 2, y: to!.y + to!.height / 2 };
  const scroll = await page.evaluate(() => window.scrollY);
  await client.send("Input.dispatchTouchEvent", {
    type: "touchStart",
    touchPoints: [{ ...start, radiusX: 4, radiusY: 4, force: 1 }],
  });
  for (let step = 1; step <= 8; step++) {
    await client.send("Input.dispatchTouchEvent", {
      type: "touchMove",
      touchPoints: [
        {
          x: start.x + ((end.x - start.x) * step) / 8,
          y: start.y + ((end.y - start.y) * step) / 8,
          radiusX: 4,
          radiusY: 4,
          force: 1,
        },
      ],
    });
  }
  await client.send("Input.dispatchTouchEvent", {
    type: "touchEnd",
    touchPoints: [],
  });
  await expect(square(page, "e4")).toHaveAccessibleName("e4 white pawn");
  expect(await page.evaluate(() => window.scrollY)).toBe(scroll);
  await client.detach();
});
