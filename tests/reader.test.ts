import { test, expect } from "@playwright/test";
import { spawnSync } from "node:child_process";
test.skip(
  !process.env.CHESSLEAF_TEST_BOOK,
  "Set CHESSLEAF_TEST_BOOK to the local Dvoretsky test PDF.",
);
test("actual scanned diagrams retain their art and support moves, captures, undo and enlargement", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1 })).toContainText(
    "Endgame",
  );
  await expect(page.locator(".diagram")).toHaveCount(3);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBeTruthy();
  const board = page.getByRole("region", { name: "Diagram 2", exact: true });
  const square = (n: string) =>
    board.getByRole("gridcell", { name: new RegExp("^" + n + " ") });
  const original = await board
    .locator(".chessleaf-board-image")
    .getAttribute("src");
  await square("f1").click();
  await square("f2").click();
  await expect(square("f2")).toHaveAccessibleName("f2 white king");
  await expect(board.locator(".chessleaf-board-image")).not.toHaveAttribute(
    "src",
    original!,
  );
  await page.getByRole("button", { name: "Enlarge", exact: true }).click();
  await expect(board).toHaveClass(/is-expanded/);
  const box = await board.boundingBox();
  expect(box!.width).toBeGreaterThan(300);
  await page.screenshot({
    path: `tmp/reader-${test.info().project.name}-expanded.png`,
  });
  await expect(square("f2")).toHaveAccessibleName("f2 white king");
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(square("f1")).toHaveAccessibleName("f1 white king");
  await expect(board.locator(".chessleaf-board-image")).toHaveAttribute(
    "src",
    original!,
  );
  await page.getByRole("button", { name: "Return to page" }).click();
  await page
    .getByRole("button", { name: "Follow a line", exact: true })
    .click();
  await page.getByLabel("Follow the book’s moves").fill("1. ♔f2! ♚d7 2. ♔g3");
  await page.getByRole("button", { name: "Read moves", exact: true }).click();
  await expect(page.locator(".move-list button")).toHaveCount(3);
  await page.locator(".move-list button").last().click();
  await expect(square("g3")).toHaveAccessibleName("g3 white king");
  await page.getByRole("button", { name: "Reset", exact: true }).click();
  await expect(board.locator(".chessleaf-board-image")).toHaveAttribute(
    "src",
    original!,
  );
  // Third printed position: interpose the rook, then capture it with Black's rook.
  const third = page.getByRole("region", { name: "Diagram 3", exact: true });
  await third
    .getByRole("gridcell", { name: "a4 white rook", exact: true })
    .click();
  await third.getByRole("gridcell", { name: "f4 empty", exact: true }).click();
  await third
    .getByRole("gridcell", { name: "f5 black rook", exact: true })
    .click();
  await third
    .getByRole("gridcell", { name: "f4 white rook", exact: true })
    .click();
  await expect(
    third.getByRole("gridcell", { name: "f4 black rook", exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Reset", exact: true }).click();
  await expect(
    third.getByRole("gridcell", { name: "a4 white rook", exact: true }),
  ).toBeVisible();
  await page.screenshot({
    path: `tmp/reader-${test.info().project.name}.png`,
    fullPage: true,
  });
  expect(errors).toEqual([]);
});
test("page navigation persists progress and invalid imports explain recovery", async ({
  page,
}) => {
  await page.goto("/");
  await expect(page.locator(".diagram")).toHaveCount(3);
  await page.getByRole("button", { name: "Next page", exact: true }).click();
  await expect(page.getByLabel("Page number")).toHaveValue("20");
  await expect(page.locator(".loading")).toBeHidden({ timeout: 30000 });
  await page.reload();
  await expect(page.getByLabel("Page number")).toHaveValue("20");
  await expect(page.locator(".loading")).toBeHidden({ timeout: 30000 });
  await page.getByLabel("Page number").fill("2.5");
  await page.getByLabel("Page number").press("Enter");
  await expect(page.getByLabel("Page number")).toHaveValue("20");
  await page
    .locator("input[type=file]")
    .setInputFiles({
      name: "broken.pdf",
      mimeType: "application/pdf",
      buffer: Buffer.from("not a PDF"),
    });
  await expect(page.getByRole("alert")).toContainText(
    "Could not read this book",
  );
  await expect(page.getByRole("button", { name: "Open a book" })).toBeEnabled();
});
test("late notation responses cannot replace a different diagram", async ({
  page,
}) => {
  await page.goto("/");
  await expect(page.locator(".diagram")).toHaveCount(3);
  const second = page.getByRole("region", { name: "Diagram 2", exact: true });
  await second
    .getByRole("gridcell", { name: "f1 white king", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Follow a line", exact: true })
    .click();
  await page.getByLabel("Follow the book’s moves").fill("Kf2");
  let release!: () => void, arrived!: () => void;
  const gate = new Promise<void>((r) => (release = r)),
    requested = new Promise<void>((r) => (arrived = r));
  await page.route("**/api/notation", async (route) => {
    arrived();
    await gate;
    await route.fulfill({
      json: {
        moves: [
          { san: "Kf2", uci: "f1f2", token: "Kf2", fen: "", variations: [] },
        ],
        errors: [],
      },
    });
  });
  await page.getByRole("button", { name: "Read moves", exact: true }).click();
  await requested;
  const third = page.getByRole("region", { name: "Diagram 3", exact: true });
  await third
    .getByRole("gridcell", { name: "f3 white king", exact: true })
    .focus();
  await page.keyboard.press("Enter");
  const response = page.waitForResponse("**/api/notation");
  release();
  await response;
  await expect(page.locator(".move-list button")).toHaveCount(0);
  await expect(
    third.getByRole("gridcell", { name: "f3 white king", exact: true }),
  ).toBeVisible();
});
test("uploaded books reopen after refresh", async ({ page }) => {
  const python =
    process.platform === "win32"
      ? ".venv/Scripts/python.exe"
      : ".venv/bin/python";
  const result = spawnSync(python, [
    "-c",
    "import pymupdf,sys; d=pymupdf.open(); p=d.new_page(); p.insert_text((72,72),'Chessleaf upload test'); d.set_metadata({'title':'Chessleaf upload test'}); sys.stdout.buffer.write(d.tobytes())",
  ]);
  expect(result.status).toBe(0);
  await page.goto("/");
  await expect(page.locator(".diagram")).toHaveCount(3);
  await page
    .locator("input[type=file]")
    .setInputFiles({
      name: "test-book.pdf",
      mimeType: "application/pdf",
      buffer: result.stdout,
    });
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(
    "Chessleaf upload test",
  );
  await expect(page.locator(".loading")).toBeHidden({ timeout: 30000 });
  await page.reload();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(
    "Chessleaf upload test",
  );
  await expect(page.getByLabel("Page number")).toHaveValue("1");
});
