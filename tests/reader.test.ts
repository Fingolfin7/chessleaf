import { test, expect } from "@playwright/test";
import { PDFDocument } from "mupdf";

test("actual scanned diagrams retain their art and support moves, captures, undo and enlargement", async ({
  page,
}) => {
  const book = process.env.CHESSLEAF_TEST_BOOK;
  test.skip(!book, "Set CHESSLEAF_TEST_BOOK to the local Dvoretsky test PDF.");
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("/");
  await expect(page.getByRole("button", { name: "Choose a book" })).toBeVisible();
  await page.locator("input[type=file]").setInputFiles(book!);
  await expect(page.getByRole("heading", { level: 1 })).toContainText(
    "Endgame",
    { timeout: 30000 },
  );
  await page.getByLabel("Page number").fill("19");
  await page.getByLabel("Page number").press("Enter");
  await expect(page.locator(".diagram")).toHaveCount(3, { timeout: 30000 });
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
  expect(errors).toEqual([]);
});
test("imported books and reading progress survive reload in OPFS", async ({
  page,
}) => {
  const book = new PDFDocument();
  for (let index = 0; index < 2; index++) {
    book.insertPage(-1, book.addPage([0, 0, 300, 400], 0, {}, ""));
  }
  const pdf = book.saveToBuffer("");
  const bytes = Buffer.from(pdf.asUint8Array());
  pdf.destroy();
  book.destroy();

  await page.goto("/");
  await expect(page.getByRole("button", { name: "Choose a book" })).toBeVisible();
  await page.locator("input[type=file]").setInputFiles({
    name: "Chessleaf upload test.pdf",
    mimeType: "application/pdf",
    buffer: bytes,
  });
  const title = page.getByRole("heading", { level: 1 });
  await expect(title).toHaveText("Chessleaf upload test", { timeout: 30000 });
  const renderedPage = page.locator(".book-page:not(.is-loading)");
  await expect(renderedPage).toBeVisible({ timeout: 30000 });
  await page.getByRole("button", { name: "Next page", exact: true }).click();
  await expect(page.getByLabel("Page number")).toHaveValue("2");
  await expect(renderedPage).toBeVisible({ timeout: 30000 });
  await expect.poll(() => page.evaluate(async () => {
    const response = await fetch("/api/books");
    const { books } = await response.json();
    return books[0]?.initialPage;
  })).toBe(1);
  await page.reload();
  await expect(title).toHaveText("Chessleaf upload test");
  await expect(page.getByLabel("Page number")).toHaveValue("2");
  await expect(renderedPage).toBeVisible({ timeout: 30000 });
  await page.getByLabel("Page number").fill("2.5");
  await page.getByLabel("Page number").press("Enter");
  await expect(page.getByLabel("Page number")).toHaveValue("2");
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
test("a book is searched for its pieces once, and can be removed", async ({
  page,
}) => {
  const book = new PDFDocument();
  for (let index = 0; index < 2; index++) {
    book.insertPage(-1, book.addPage([0, 0, 300, 400], 0, {}, ""));
  }
  const pdf = book.saveToBuffer("");
  const bytes = Buffer.from(pdf.asUint8Array());
  pdf.destroy();
  book.destroy();

  await page.goto("/");
  await expect(page.getByRole("button", { name: "Choose a book" })).toBeVisible();
  await page.locator("input[type=file]").setInputFiles({
    name: "Blank.pdf",
    mimeType: "application/pdf",
    buffer: bytes,
  });
  const notice = page.getByRole("region", { name: "Book pieces" });
  await expect(notice).toContainText("No readable diagrams were found", {
    timeout: 30000,
  });
  await page.reload();
  await expect(page.locator(".book-page:not(.is-loading)")).toBeVisible({
    timeout: 30000,
  });
  await expect(notice).toBeHidden();

  await page.getByRole("button", { name: "Your books" }).click();
  const remove = page.getByRole("button", { name: "Remove Blank" });
  await remove.click();
  await page.getByRole("button", { name: "Cancel" }).click();
  await remove.click();
  await page.getByRole("button", { name: "Remove from Chessleaf only" }).click();
  await expect(remove).toBeHidden();
  await page.getByRole("button", { name: "Close" }).click();
  await page.reload();
  await expect(page.getByRole("button", { name: "Choose a book" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Your books" })).toBeHidden();
});
test("AI settings can save and clear a device key without a provider request", async ({ page }) => {
  const providerRequests: string[] = [];
  await page.route(/^https:\/\/(?:api\.openai\.com|auth\.openai\.com|chatgpt\.com)\//, (route) => {
    providerRequests.push(route.request().url());
    return route.abort();
  });
  await page.goto("/");
  const settings = page.getByRole("button", { name: "Settings", exact: true });
  await settings.click();
  const provider = page.getByLabel("Read passages with");
  const key = page.getByLabel("OpenAI API key", { exact: true });
  await provider.selectOption("api");
  await key.fill("fake-test-key");
  await page.getByRole("button", { name: "Save settings" }).click();
  await expect(page.getByText("Settings saved.")).toBeVisible();
  await page.reload();
  await settings.click();
  await expect(provider).toHaveValue("api");
  await expect(key).toBeEmpty();
  await page.getByRole("button", { name: "Remove API key" }).click();
  await expect(page.getByText("API key removed.")).toBeVisible();
  expect(providerRequests).toEqual([]);
});
