import { test, expect, type Page } from "@playwright/test";
import { Chess } from "chess.js";
import { Engine, parseInfo } from "../src/engine";
import { enginePosition, unplayablePosition } from "../src/enginePosition";

const whiteMate = "7k/5Q2/6K1/8/8/8/8/8 w - - 0 1";
const blackMate = "8/8/8/8/8/6k1/5q2/7K b - - 0 1";
const equal = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
const blackAhead = "4k3/8/8/8/8/8/8/3QK3 b - - 0 1";
const evaluation = (page: Page) =>
  page.getByLabel("Evaluation from White's point of view", { exact: true });
const row = (page: Page) =>
  page.getByRole("group", { name: "Engine second opinion" });
const toggle = (page: Page) =>
  page.getByRole("button", { name: "Engine analysis", exact: true });
async function open(page: Page, fen = equal, limits = "") {
  await page.goto(
    `/tests/board-harness.html?fen=${encodeURIComponent(fen)}${limits}`,
  );
}
async function position(page: Page, fen: string) {
  await page.getByLabel("Engine test position", { exact: true }).fill(fen);
  await page
    .getByRole("button", { name: "Use engine position", exact: true })
    .click();
}
async function done(page: Page) {
  await expect(row(page)).toHaveAttribute("data-phase", "done", {
    timeout: 20_000,
  });
}
async function instrument(page: Page) {
  await page.addInitScript(() => {
    const traffic = { commands: [] as string[], terminated: 0, workers: 0 };
    (window as any).engineTraffic = traffic;
    const Original = window.Worker;
    window.Worker = class extends Original {
      constructor(url: string | URL, options?: WorkerOptions) {
        super(url, options);
        traffic.workers++;
      }
      postMessage(message: any) {
        traffic.commands.push(String(message));
        super.postMessage(message);
        if (String(message).startsWith("go ")) (window as any).onEngineGo?.();
      }
      terminate() {
        traffic.terminated++;
        super.terminate();
      }
    };
  });
}
const traffic = (page: Page) =>
  page.evaluate(
    () =>
      (window as any).engineTraffic as {
        commands: string[];
        terminated: number;
        workers: number;
      },
  );

test("off means no engine code, WASM requests, or workers, including after navigation", async ({
  page,
}) => {
  const requests: string[] = [];
  page.on("request", (request) => {
    if (/\/engine\/|\/src\/engine\.ts/.test(request.url()))
      requests.push(request.url());
  });
  await instrument(page);
  await open(page);
  await expect(toggle(page)).toHaveAttribute("aria-pressed", "false");
  await position(page, whiteMate);
  await page.getByRole("button", { name: "Enlarge", exact: true }).click();
  await expect(page.locator(".engine-evaluation-bar")).toHaveCount(0);
  await expect(evaluation(page)).toHaveCount(0);
  expect((await traffic(page)).workers).toBe(0);
  expect(requests).toEqual([]);
});

test("real lite engine finds White's mate in one and plays it into reader analysis", async ({
  page,
}) => {
  await open(page, whiteMate);
  await toggle(page).click();
  await done(page);
  await expect(evaluation(page)).toHaveText("#1");
  await expect(page.locator(".engine-evaluation-bar")).toHaveCount(0);
  await page.getByRole("button", { name: "Enlarge", exact: true }).click();
  const bar = page.locator(".engine-evaluation-bar");
  await expect(bar).toBeVisible();
  await expect(bar.locator("span")).toHaveAttribute("style", "height: 100%;");
  await page.getByRole("button", { name: "Flip", exact: true }).click();
  await expect(bar).toHaveClass(/is-flipped/);
  const move = page.getByRole("button", { name: /^Play engine move / });
  const san = await move.innerText();
  const game = new Chess(whiteMate);
  const legal = game.move(san);
  expect(legal.san).toMatch(/#$/);
  expect(game.isCheckmate()).toBe(true);
  await move.click();
  await expect
    .poll(
      async () =>
        JSON.parse(await page.getByLabel("Saved reader analysis").innerText())
          .nodes[0]?.uci,
    )
    .toBe(legal.lan);
  await expect(row(page)).toContainText("Checkmate. White wins.");
  await expect(evaluation(page)).toHaveCount(0);
});

test("real lite engine gives a small evaluation for a quiet equal position", async ({
  page,
}) => {
  await open(page);
  await toggle(page).click();
  await done(page);
  expect(Math.abs(Number(await evaluation(page).innerText()))).toBeLessThan(
    0.8,
  );
  await expect(
    page.getByLabel("Engine best line", { exact: true }),
  ).toBeVisible();
  const moves = (
    await page.getByLabel("Engine best line", { exact: true }).innerText()
  )
    .trim()
    .split(/\s+/);
  expect(moves.length).toBeLessThanOrEqual(6);
  const game = new Chess(equal);
  for (const san of moves) expect(game.move(san)).toBeTruthy();
});

test("Black-to-move centipawn and mate scores are displayed from White's side", async ({
  page,
}) => {
  await open(page, blackAhead);
  await toggle(page).click();
  await done(page);
  expect(Number(await evaluation(page).innerText())).toBeGreaterThan(3);
  await position(page, blackMate);
  await done(page);
  await expect(evaluation(page)).toHaveText("#-1");
  const san = await page
    .getByRole("button", { name: /^Play engine move / })
    .innerText();
  const game = new Chess(blackMate);
  game.move(san);
  expect(game.isCheckmate()).toBe(true);
});

test("navigation during a real search clears the result and searches only the new position", async ({
  page,
}) => {
  await instrument(page);
  await open(page, equal, "&depth=22&movetime=1600");
  await page
    .getByLabel("Engine test position", { exact: true })
    .fill(blackMate);
  // Switch in the same task as the first go command, independent of runner speed.
  await page.evaluate(() => {
    (window as any).onEngineGo = () => {
      (window as any).onEngineGo = undefined;
      Array.from(document.querySelectorAll("button"))
        .find((button) => button.textContent === "Use engine position")!
        .click();
    };
  });
  await toggle(page).click();
  await done(page);
  await expect(evaluation(page)).toHaveText("#-1");
  const commands = (await traffic(page)).commands;
  expect(commands).toContain("stop");
  expect((await traffic(page)).workers).toBe(1);
  expect(
    commands.filter((command) => command.startsWith("position ")).at(-1),
  ).toBe(`position fen ${blackMate}`);
  const game = new Chess(blackMate);
  game.move(
    await page.getByRole("button", { name: /^Play engine move / }).innerText(),
  );
  expect(game.isCheckmate()).toBe(true);
});

test("unplayable and terminal diagrams never load a worker or start a search", async ({
  page,
}) => {
  await instrument(page);
  await open(page, "8/8/8/8/8/8/8/4K3 w - - 0 1");
  await toggle(page).click();
  const invalid = [
    "8/8/8/8/8/8/8/4K3 w - - 0 1", // Missing king.
    "P3k3/8/8/8/8/8/8/4K3 w - - 0 1", // Pawn on a back rank.
    "4k3/8/8/8/8/8/4R3/4K3 w - - 0 1", // The other king is in check.
    "4k3/8/8/8/8/PPPPPPPP/PPPPPPPP/RNBQKBNR w - - 0 1", // Too many pieces.
  ];
  for (const fen of invalid) {
    await position(page, fen);
    await expect(row(page)).toContainText(unplayablePosition);
    await expect(evaluation(page)).toHaveCount(0);
  }
  await position(page, "7k/6Q1/5K2/8/8/8/8/8 b - - 0 1");
  await expect(row(page)).toContainText("Checkmate. White wins.");
  await position(page, "7k/5Q2/6K1/8/8/8/8/8 b - - 0 1");
  await expect(row(page)).toContainText("Stalemate. Draw.");
  expect((await traffic(page)).workers).toBe(0);
  expect((await traffic(page)).commands).toEqual([]);
});

test("toggle preference persists and turning off or deselecting terminates the worker", async ({
  page,
}) => {
  await instrument(page);
  await open(page);
  await toggle(page).click();
  await done(page);
  await page
    .getByRole("button", { name: "Deselect diagram", exact: true })
    .click();
  await expect.poll(async () => (await traffic(page)).terminated).toBe(1);
  await page
    .getByRole("button", { name: "Select diagram", exact: true })
    .click();
  await done(page);
  await toggle(page).click();
  await expect.poll(async () => (await traffic(page)).terminated).toBe(2);
  await expect(evaluation(page)).toHaveCount(0);
  await page.reload();
  await expect(toggle(page)).toHaveAttribute("aria-pressed", "false");
  expect((await traffic(page)).workers).toBe(0);
  await toggle(page).click();
  await done(page);
  await page.reload();
  await expect(toggle(page)).toHaveAttribute("aria-pressed", "true");
  await done(page);
});

test("hidden tabs pause the engine, then resume the selected position", async ({
  page,
}) => {
  await instrument(page);
  await open(page);
  await toggle(page).click();
  await done(page);
  await page.evaluate(() => {
    Object.defineProperty(document, "hidden", {
      configurable: true,
      value: true,
    });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await expect(row(page)).toHaveAttribute("data-phase", "paused");
  await expect.poll(async () => (await traffic(page)).terminated).toBe(1);
  await position(page, blackMate);
  expect((await traffic(page)).workers).toBe(1);
  await page.evaluate(() => {
    Object.defineProperty(document, "hidden", {
      configurable: true,
      value: false,
    });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await done(page);
  await expect(evaluation(page)).toHaveText("#-1");
});

test("engine load failure and unavailable localStorage leave the board usable", async ({
  page,
}) => {
  await page.addInitScript(() => {
    Storage.prototype.getItem = () => {
      throw new Error("Storage unavailable");
    };
    Storage.prototype.setItem = () => {
      throw new Error("Storage unavailable");
    };
    window.Worker = class {
      constructor() {
        throw new Error("Engine unavailable");
      }
    } as any;
  });
  await open(page);
  await toggle(page).click();
  await expect(row(page)).toContainText("The engine couldn't load or finish.");
  await page.getByRole("button", { name: "Play UCI", exact: true }).click();
  await expect(
    page.getByRole("gridcell", { name: "e4 white pawn", exact: true }),
  ).toBeVisible();
  await toggle(page).click();
  await expect(row(page)).not.toContainText("couldn't");
});

test("info parser ignores bounds, other PVs and illegal moves, and converts signs", () => {
  expect(
    parseInfo("info depth 8 score cp 123 pv e1f1 e8f8", blackAhead),
  ).toBeNull();
  expect(
    parseInfo("info depth 8 score cp -123 pv e8f8", blackAhead)?.score,
  ).toEqual({ kind: "cp", value: 123 });
  expect(
    parseInfo("info depth 8 score mate 1 pv f2e1", blackMate)?.score,
  ).toEqual({ kind: "mate", value: -1 });
  expect(
    parseInfo("info depth 8 score mate -2 pv e8f8", blackAhead)?.score,
  ).toEqual({ kind: "mate", value: 2 });
  expect(
    parseInfo("info depth 8 score cp 12 lowerbound pv e2e4", equal),
  ).toBeNull();
  expect(
    parseInfo("info depth 8 multipv 2 score cp 12 pv e2e4", equal),
  ).toBeNull();
  expect(parseInfo("info string loading network", equal)).toBeNull();
  expect(
    enginePosition("4k3/pppppppp/8/8/8/8/PPPPPPPP/QQQ1K3 w - - 0 1").message,
  ).toBe(unplayablePosition);
});

test("UCI controller fences stale info until bestmove, coalesces navigation and caps effort", async () => {
  const commands: string[] = [];
  const states: any[] = [];
  const worker = {
    postMessage: (command: string) => commands.push(command),
    terminate: () => {},
    onmessage: null as any,
    onerror: null as any,
    onmessageerror: null as any,
  };
  const engine = new Engine(
    (state) => states.push(state),
    { depth: 99, movetime: 99_000, debounce: 10 },
    () => worker,
  );
  const receive = (data: string) => worker.onmessage({ data });
  try {
    engine.analyse(equal);
    receive("uciok");
    receive("readyok");
    await expect
      .poll(
        () => commands.filter((command) => command.startsWith("go ")).length,
      )
      .toBe(1);
    expect(commands).toContain("setoption name MultiPV value 1");
    expect(commands).toContain("go depth 22 movetime 8000");
    receive("info depth 8 score cp 15 pv e2e4");
    engine.analyse(whiteMate);
    engine.analyse(blackMate);
    const count = states.length;
    receive("info depth 20 score cp 900 pv e2e4");
    expect(states).toHaveLength(count);
    expect(commands.filter((command) => command === "stop")).toHaveLength(1);
    expect(
      commands.filter((command) => command.startsWith("position ")),
    ).toEqual([`position fen ${equal}`]);
    receive("bestmove e2e4");
    await expect
      .poll(
        () => commands.filter((command) => command.startsWith("go ")).length,
      )
      .toBe(2);
    expect(commands).toContain(`position fen ${blackMate}`);
    expect(commands).not.toContain(`position fen ${whiteMate}`);
    receive("info depth 8 score mate 1 pv f2e1");
    receive("bestmove f2e1");
    expect(states.at(-1).info.score).toEqual({ kind: "mate", value: -1 });
    expect(states.at(-1).phase).toBe("done");
  } finally {
    engine.terminate();
  }
});
