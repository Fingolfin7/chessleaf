/**
 * Collect printed diagrams from the test library for the piece model.
 *
 * For every book, read pages in a spread-out order with the current engine,
 * and save each diagram it finds: the page render (colour) and the sharper
 * colour render, both with half a square of margin around the board, and
 * the engine's reading before and after the book's glyphs are learned.
 *
 *   npx tsx tools/piece-model/harvest.ts BOOKS_DIR OUT_DIR [--shard 0/4] [--pages 150] [--only colle,silman]
 *
 * Writes OUT_DIR/<book slug>/boards.jsonl and two PNGs per diagram. Book
 * pictures are private: OUT_DIR must stay out of git.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import * as mupdf from "mupdf";
import { encodePng, openBook, renderPage, type RenderedPage } from "../../src/engine/book";
import { crop, initCV, type Image8 } from "../../src/engine/cv";
import { learnGlyphs, type GlyphSample } from "../../src/engine/glyphs";
import { loadTileModel } from "../../src/engine/model";
import { finishBoards, readPageWithTiles, type PageReading, type Rect } from "../../src/engine/recognition";

const [booksDir, outDir, ...rest] = process.argv.slice(2);
const option = (name: string) => {
  const at = rest.indexOf(name);
  return at >= 0 ? rest[at + 1] : undefined;
};
const [shard, shards] = (option("--shard") ?? "0/1").split("/").map(Number);
const pageLimit = Number(option("--pages") ?? 150);
const only = option("--only")?.toLowerCase().split(",");

export const slug = (name: string) =>
  name
    .replace(/\.[^.]+$/, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 60);

/** The page region in colour at up to four times the page render (as ``detail``, but RGB). */
function sharpRgb(rendered: RenderedPage, rect: Rect): Image8 | null {
  const [x, y, w, h] = rect;
  const zoom = Math.min(4, 768 / Math.max(w, h));
  if (zoom <= 1.2) return null;
  const s = rendered.scale * zoom;
  const [left, top] = rendered.bounds;
  const box: Rect = [
    Math.floor((left + x / rendered.scale) * s),
    Math.floor((top + y / rendered.scale) * s),
    Math.ceil((left + (x + w) / rendered.scale) * s),
    Math.ceil((top + (y + h) / rendered.scale) * s),
  ];
  const pixmap = new mupdf.Pixmap(mupdf.ColorSpace.DeviceRGB, box, false);
  pixmap.clear(255);
  const device = new mupdf.DrawDevice(mupdf.Matrix.scale(s, s), pixmap);
  rendered.page.run(device, mupdf.Matrix.identity);
  device.close();
  device.destroy();
  const width = pixmap.getWidth();
  const height = pixmap.getHeight();
  const stride = pixmap.getStride();
  const pixels = pixmap.getPixels();
  const data = new Uint8Array(width * height * 3);
  for (let row = 0; row < height; row++) data.set(pixels.subarray(row * stride, row * stride + width * 3), row * width * 3);
  pixmap.destroy();
  return { width, height, channels: 3, data };
}

await initCV();
const model = await loadTileModel(new Uint8Array(readFileSync("node_modules/@scoriiu/fenshot/model/chess-tiles-v2.onnx")));
const books = readdirSync(booksDir)
  .filter((name) => /\.(pdf|epub|mobi)$/i.test(name))
  .filter((name) => !only || only.some((part) => name.toLowerCase().includes(part)))
  .sort();

for (const [number, name] of books.entries()) {
  if (number % shards !== shard) continue;
  const dir = join(outDir, slug(name));
  if (existsSync(join(dir, "boards.jsonl"))) continue;
  mkdirSync(dir, { recursive: true });
  const started = performance.now();
  try {
    const book = openBook(new Uint8Array(readFileSync(join(booksDir, name))), name);
    const count = book.pageCount;
    const order = [...new Set(Array.from({ length: count }, (_, step) => Math.floor((((step + 1) * 0.6180339887) % 1) * count)))];
    const pages: { index: number; reading: PageReading }[] = [];
    const samples: GlyphSample[] = [];
    const records: Record<string, unknown>[] = [];
    for (const index of order.slice(0, pageLimit)) {
      const rendered = renderPage(book, index);
      let reading: PageReading;
      try {
        reading = await readPageWithTiles(rendered.rgb, { model, detail: rendered.detail, stretches: rendered.stretches });
      } catch {
        rendered.close();
        continue;
      }
      pages.push({ index, reading });
      const { boards, unread } = finishBoards(reading, null);
      for (const board of [...boards, ...unread]) {
        if (samples.length < 32 && board.meanConfidence >= 0.75) samples.push({ tiles: board.tiles, read: board.read });
      }
      reading.boards.forEach((raw, k) => {
        const [x, y, w, h] = raw.rect;
        const m = Math.round(Math.max(w, h) / 16);
        const outer: Rect = [Math.max(0, x - m), Math.max(0, y - m), 0, 0];
        outer[2] = Math.min(rendered.rgb.width, x + w + m) - outer[0];
        outer[3] = Math.min(rendered.rgb.height, y + h + m) - outer[1];
        const id = `p${index}-b${k}`;
        const rgb = crop(rendered.rgb, ...outer);
        writeFileSync(join(dir, `${id}.page.png`), encodePng(rgb));
        writeFileSync(join(dir, `${id}.png`), encodePng(sharpRgb(rendered, outer) ?? rgb));
        records.push({
          id,
          page: index,
          rect: raw.rect,
          outer,
          // The board inside each saved picture, as fractions of that picture.
          inner: [(x - outer[0]) / outer[2], (y - outer[1]) / outer[3], w / outer[2], h / outer[3]],
          correlation: raw.correlation,
          raw: raw.labels.join(""),
          rawConfidence: Array.from(raw.confidences, (v) => Number(v.toFixed(4))),
        });
      });
      rendered.close();
    }
    // The book's glyphs, learned as the app learns them, then every board finished with them.
    const glyphs = samples.length >= 6 ? learnGlyphs(samples) : {};
    let at = 0;
    for (const { reading } of pages) {
      const plain = finishBoards(reading, null);
      const taught = finishBoards(reading, glyphs);
      const byRect = (list: typeof plain.boards) => new Map(list.map((b) => [b.rect.join(","), b]));
      const [plainMap, plainUnread, taughtMap, taughtUnread] = [byRect(plain.boards), byRect(plain.unread), byRect(taught.boards), byRect(taught.unread)];
      for (const raw of reading.boards) {
        const key = raw.rect.join(",");
        const p = plainMap.get(key) ?? plainUnread.get(key);
        const t = taughtMap.get(key) ?? taughtUnread.get(key);
        Object.assign(records[at++], {
          plain: p ? { fen: p.fen, labels: p.labels.join(""), review: p.needsReview, unread: !!p.unread, orientation: p.orientation } : null,
          final: t
            ? { fen: t.fen, labels: t.labels.join(""), review: t.needsReview, unread: !!t.unread, orientation: t.orientation, mean: t.meanConfidence, min: t.confidence }
            : null,
        });
      }
    }
    writeFileSync(join(dir, "boards.jsonl"), records.map((r) => JSON.stringify(r)).join("\n") + "\n");
    writeFileSync(join(dir, "book.json"), JSON.stringify({ name, pages: count, read: pages.length, boards: records.length, glyphs: Object.keys(glyphs) }));
    console.log(`${name}: ${records.length} boards from ${pages.length} pages in ${((performance.now() - started) / 1000).toFixed(0)}s`);
  } catch (error) {
    console.log(`${name}: failed ${(error as Error).message}`);
  }
}
