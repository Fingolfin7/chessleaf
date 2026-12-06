/**
 * Every book, read as the app reads it, next to the old engine: a check for
 * failed loads beyond the hand-labelled boards. Pages are taken in the
 * harvest's spread-out order until a book has given enough pages with
 * diagrams.
 *
 *   npx tsx tools/piece-model/sweep.ts BOOKS_DIR MODEL.onnx OUT_DIR [--pages 8] [--look 60] [--only colle,silman]
 * Writes OUT_DIR/sweep.jsonl, one line per board either reader kept:
 * {book, page, rect, model: {labels, unread, kingless, review, mean} | null,
 *  old: {...} | null}, plus OUT_DIR/<book>__p<page>-<k>.png crops of the
 * model's frames, and one {book, error} line for a book that would not open.
 */
import { mkdirSync, readdirSync, readFileSync, writeFileSync, appendFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { encodePng, openBook, renderPage } from "../../src/engine/book";
import { loadBoardModel } from "../../src/engine/boardModel";
import { initCV, type Image8 } from "../../src/engine/cv";
import { loadTileModel } from "../../src/engine/model";
import { finishBoards, overlap, readPage, readPageWithTiles, type Board, type Rect } from "../../src/engine/recognition";

const [booksDir, modelPath, outDir, ...rest] = process.argv.slice(2);
const option = (name: string) => (rest.includes(name) ? rest[rest.indexOf(name) + 1] : undefined);
const wantPages = Number(option("--pages") ?? 8);
const lookLimit = Number(option("--look") ?? 60);
const only = option("--only")?.split(",");
const slug = (name: string) =>
  name.replace(/\.[^.]+$/, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60);

mkdirSync(outDir, { recursive: true });
const out = join(outDir, "sweep.jsonl");
const done = new Set(existsSync(out) ? readFileSync(out, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l).book as string) : []);
await initCV();
const model = await loadBoardModel(new Uint8Array(readFileSync(modelPath)));
const tiles = await loadTileModel(new Uint8Array(readFileSync("node_modules/@scoriiu/fenshot/model/chess-tiles-v2.onnx")));
const summary = (b: Board | undefined) =>
  b ? { labels: b.labels.join(""), unread: !!b.unread, kingless: !!b.kingless, review: b.needsReview, mean: Number(b.meanConfidence.toFixed(3)) } : null;

for (const name of readdirSync(booksDir).filter((n) => /\.(pdf|epub|mobi)$/i.test(n)).sort()) {
  const book = slug(name);
  if (done.has(book) || (only && !only.some((part) => book.includes(part)))) continue;
  const started = performance.now();
  const lines: string[] = [];
  try {
    const opened = openBook(new Uint8Array(readFileSync(join(booksDir, name))), name);
    const count = opened.pageCount;
    const order = [...new Set(Array.from({ length: count }, (_, step) => Math.floor((((step + 1) * 0.6180339887) % 1) * count)))];
    let pagesWithBoards = 0;
    for (const index of order.slice(0, lookLimit)) {
      if (pagesWithBoards >= wantPages) break;
      const page = renderPage(opened, index);
      try {
        const reading = await readPage(page.rgb, { model, draw: page.square, stretches: page.stretches });
        if (!reading.candidateCount) continue;
        pagesWithBoards++;
        const mine = finishBoards(reading, null);
        const old = finishBoards(await readPageWithTiles(page.rgb, { model: tiles, detail: page.detail, stretches: page.stretches }), null);
        const modelBoards = [...mine.boards, ...mine.unread];
        const oldBoards = [...old.boards, ...old.unread];
        const used = new Set<Board>();
        modelBoards.forEach((b, k) => {
          const twin = oldBoards.find((o) => overlap(o.rect, b.rect) > 0.3);
          if (twin) used.add(twin);
          const crop: Image8 = page.square(b.rect, 256);
          writeFileSync(join(outDir, `${book}__p${index}-${k}.png`), encodePng(crop));
          lines.push(JSON.stringify({ book, page: index, k, rect: b.rect, model: summary(b), old: summary(twin) }));
        });
        for (const o of oldBoards) {
          if (used.has(o)) continue;
          lines.push(JSON.stringify({ book, page: index, rect: o.rect as Rect, model: null, old: summary(o) }));
        }
      } finally {
        page.close();
      }
    }
    opened.document.destroy();
    if (!lines.length) lines.push(JSON.stringify({ book, page: null, none: true }));
  } catch (error) {
    lines.push(JSON.stringify({ book, error: String(error) }));
  }
  appendFileSync(out, lines.join("\n") + "\n");
  console.log(book, `${((performance.now() - started) / 1000).toFixed(0)}s, ${lines.length} lines`);
}
