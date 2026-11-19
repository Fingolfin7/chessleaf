import { test, expect, type Page } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { resolve } from "node:path";

const password = "Jasmine!clockwork!roof!2471";
const python =
  process.env.CHESSLEAF_PYTHON ??
  resolve(
    process.platform === "win32"
      ? ".venv/Scripts/python.exe"
      : ".venv/bin/python",
  );
const document = () =>
  execFileSync(python, [
    "-c",
    "import sys,pymupdf; d=pymupdf.open(); d.new_page().insert_text((40,40),'An original account test study'); d.new_page().insert_text((40,40),'The second page'); d.set_metadata({'title':'A private test study'}); sys.stdout.buffer.write(d.tobytes())",
  ]);

async function signup(page: Page, username: string) {
  await page.goto("/api/accounts/signup/");
  await page.locator('input[name="username"]').fill(username);
  await page.locator('input[name="email"]').fill(`${username}@example.test`);
  await page.locator('input[name="password1"]').fill(password);
  await page.locator('input[name="password2"]').fill(password);
  await page
    .getByRole("button", { name: "Create account", exact: true })
    .click();
  await expect(page.getByRole("button", { name: /Open a book/ })).toBeVisible();
  return (await (await page.request.get("/api/library/config")).json()).user;
}

test("account forms, shared reading position and separate libraries after account switching", async ({
  page,
  browser,
}, info) => {
  const first = `reader${info.project.name}${Date.now()}`;
  const owner = await signup(page, first);
  await expect(
    page.getByText("A private test study", { exact: true }),
  ).toHaveCount(0);
  await page
    .locator('input[type="file"]')
    .setInputFiles({
      name: "A private test study.pdf",
      mimeType: "application/pdf",
      buffer: document(),
    });
  await expect(page.getByLabel("Page number")).toHaveValue("1");
  const saved = page.waitForResponse(
    (response) =>
      response.url().endsWith("/progress") &&
      response.request().method() === "PUT" &&
      response.ok(),
  );
  await page.getByRole("button", { name: "Next page", exact: true }).click();
  await saved;
  await expect(page.getByLabel("Page number")).toHaveValue("2");
  await page.getByRole("button", { name: "Download page 2", exact: true }).click();
  await expect(page.getByText("Saved offline: page 2")).toBeVisible();
  await page.context().setOffline(true);
  await page.reload();
  await expect(page.getByRole("img", { name: "Page 2 of A private test study" })).toBeVisible();
  await page.context().setOffline(false);
  await page.getByRole("button", { name: "Reconnect" }).click();
  await expect(page.getByRole("button", { name: "Settings", exact: true })).toBeVisible();
  const otherContext = await browser.newContext({
    baseURL: new URL(page.url()).origin,
  });
  try {
    const other = await otherContext.newPage();
    await other.goto("/");
    await expect(other).toHaveURL(/\/api\/accounts\/login\/$/);
    await other.getByLabel(/Email or username/i).fill(`${first}@example.test`);
    await other.locator('input[name="password"]').fill(password);
    await other.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(other.getByLabel("Page number")).toHaveValue("2");
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    await expect(page.getByText(first, { exact: true })).toBeVisible();
    await page
      .getByRole("button", { name: "Sign out of library", exact: true })
      .click();
    await expect(page).toHaveURL(/\/api\/accounts\/login\/$/);
    await page.context().setOffline(true);
    await page.goto("/");
    await expect(page.getByRole("heading", { name: "Chessleaf can't reach your library." })).toBeVisible();
    await expect(page.getByText("A private test study", { exact: true })).toHaveCount(0);
    await page.context().setOffline(false);
    const second = await signup(page, `${first}b`);
    expect(second.id).not.toBe(owner.id);
    expect(
      (
        await (
          await page.request.get("/api/books", {
            headers: { "X-Chessleaf-Account": second.id },
          })
        ).json()
      ).books,
    ).toEqual([]);
    await expect(
      page.getByText("A private test study", { exact: true }),
    ).toHaveCount(0);
    await expect(page.getByLabel("Page number")).toHaveCount(0);
    await expect(other.getByLabel("Page number")).toHaveValue("2");
    expect(
      await page.evaluate(
        (id) => localStorage.getItem(`chessleaf:account:${id}:lastBook`),
        owner.id,
      ),
    ).toBeTruthy();
    expect(
      await page.evaluate(
        (id) => localStorage.getItem(`chessleaf:account:${id}:lastBook`),
        second.id,
      ),
    ).toBeNull();
    const names = await page.evaluate(async () => {
      const result: string[] = [];
      for (const cache of await caches.keys())
        for (const request of await (await caches.open(cache)).keys())
          result.push(new URL(request.url).pathname);
      return result;
    });
    expect(
      names.filter(
        (name) => name.startsWith("/api/accounts/") || name.startsWith("/api/"),
      ),
    ).toEqual([]);
  } finally {
    await otherContext.close();
  }
});
