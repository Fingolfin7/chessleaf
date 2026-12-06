/**
 * Pages of the held-out books with the boards the engine found outlined, to
 * count diagrams it missed or framed wrongly (the "failed loads").
 *
 *   npx tsx tools/piece-model/misses.ts BOOKS_DIR DATA_DIR OUT_DIR [--per-book 8]
 * Uses DATA_DIR/<book>/boards.jsonl from harvest.ts and the same page order,
 * so only pages the harvest read are drawn. Writes OUT_DIR/<book>__p<N>.png
 * thumbnails (found boards in red) and OUT_DIR/pages.jsonl.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { encodePng, openBook, renderPage } from "../../src/engine/book";
import { initCV, INTER, resize } from "../../src/engine/cv";

// As harvest.ts names book folders.
const slug = (name: string) =>
  name.replace(/\.[^.]+$/, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60);

const [booksDir, dataDir, outDir, ...rest] = process.argv.slice(2);
const perBook = Number(rest[rest.indexOf("--per-book") + 1] ?? 8) || 8;
const held = readFileSync("tools/piece-model/data.py", "utf8").match(/HOLDOUT = \[([^\]]*)\]/)![1].match(/"([^"]+)"/g)!.map((s) => s.slice(1, -1));
mkdirSync(outDir, { recursive: true });
await initCV();
const lines: string[] = [];
for (const name of readdirSync(booksDir).filter((n) => /\.(pdf|epub|mobi)$/i.test(n)).sort()) {
  const id = slug(name);
  if (!held.some((h) => id.slice(0, 40).startsWith(h.slice(0, 40)) || h.startsWith(id.slice(0, 40)))) continue;
  const file = join(dataDir, id, "boards.jsonl");
  if (!existsSync(file)) continue;
  const found = new Map<number, number[][]>();
  for (const l of readFileSync(file, "utf8").split("\n")) {
    if (!l.trim()) continue;
    const r = JSON.parse(l);
    if (!found.has(r.page)) found.set(r.page, []);
    found.get(r.page)!.push(r.rect);
  }
  const book = openBook(new Uint8Array(readFileSync(join(booksDir, name))), name);
  const count = book.pageCount;
  const order = [...new Set(Array.from({ length: count }, (_, step) => Math.floor((((step + 1) * 0.6180339887) % 1) * count)))].slice(0, 150);
  // A spread of read pages, the first few of the harvest order skipped (covers, contents).
  const chosen = order.filter((_, k) => k % Math.max(1, Math.floor(order.length / perBook)) === 3).slice(0, perBook);
  for (const index of chosen) {
    const page = renderPage(book, index);
    const img = page.rgb;
    const rects = found.get(index) ?? [];
    for (const [x, y, w, h] of rects) {
      for (let t = 0; t < 3; t++) {
        for (let i = x - t; i <= x + w + t; i++) for (const j of [y - t, y + h + t]) paint(i, j);
        for (let j = y - t; j <= y + h + t; j++) for (const i of [x - t, x + w + t]) paint(i, j);
      }
    }
    function paint(i: number, j: number) {
      if (i < 0 || j < 0 || i >= img.width || j >= img.height) return;
      const o = (j * img.width + i) * 3;
      img.data[o] = 230;
      img.data[o + 1] = 0;
      img.data[o + 2] = 0;
    }
    const f = 420 / img.width;
    const small = resize(img, 420, Math.round(img.height * f), INTER.AREA);
    writeFileSync(join(outDir, `${id.slice(0, 30)}__p${index}.png`), encodePng(small));
    lines.push(JSON.stringify({ book: id, page: index, found: rects.length }));
    page.close();
  }
  console.log(id, chosen.length);
}
writeFileSync(join(outDir, "pages.jsonl"), lines.join("\n") + "\n");
