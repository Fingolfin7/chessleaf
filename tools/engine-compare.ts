/**
 * Read the pages tools/engine_reference.py read, with the TypeScript engine,
 * and record the same facts for tools/engine-report.ts to compare.
 *
 *   npx tsx tools/engine-compare.ts BOOKS_DIR tmp/engine-compare/python tmp/engine-compare/ts [--shard 0/4]
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { openBook, renderPage } from "../src/engine/book";
import { initCV, type Image8 } from "../src/engine/cv";
import { learnGlyphs, type GlyphSample } from "../src/engine/glyphs";
import { loadTileModel } from "../src/engine/model";
import { finishBoards, readPage, recoverArt, type Board, type PageReading, type Rect } from "../src/engine/recognition";

const [booksDir, referenceDir, outputDir, ...rest] = process.argv.slice(2);
const shardArg = rest.indexOf("--shard");
const [shard, shards] = shardArg >= 0 ? rest[shardArg + 1].split("/").map(Number) : [0, 1];
const GLYPH_BOARDS = 32;

const sha1 = (data: Uint8Array) => createHash("sha1").update(data).digest("hex");
/** Python keeps a tile grid as (8, 8, 64, 64): square by square. */
function tileMajor(grid: Uint8Array): Uint8Array {
  const out = new Uint8Array(grid.length);
  let k = 0;
  for (let r = 0; r < 8; r++) for (let c = 0; c < 8; c++) for (let y = 0; y < 64; y++) for (let x = 0; x < 64; x++) out[k++] = grid[(r * 64 + y) * 512 + c * 64 + x];
  return out;
}
const ART_PAGES = 3;
const rows = (labels: string[]) => Array.from({ length: 8 }, (_, r) => labels.slice(r * 8, r * 8 + 8).join("")).join("/");
const round = (value: number, digits = 5) => Number(value.toFixed(digits));

function summary(board: Board) {
  return {
    rect: board.rect,
    rows: rows(board.labels),
    fen: board.fen,
    orientation: board.orientation,
    turnSource: board.turnSource,
    needsReview: board.needsReview,
    unread: Boolean(board.unread),
    uncertain: board.uncertain,
    confidence: round(board.confidence),
    meanConfidence: round(board.meanConfidence),
  };
}

await initCV();
const model = await loadTileModel(readFileSync("node_modules/@scoriiu/fenshot/model/chess-tiles-v2.onnx"));
mkdirSync(outputDir, { recursive: true });
const references = readdirSync(referenceDir).filter((name) => name.endsWith(".json")).sort();

for (const [number, name] of references.entries()) {
  if (number % shards !== shard) continue;
  const target = join(outputDir, name);
  if (existsSync(target)) continue;
  const reference = JSON.parse(readFileSync(join(referenceDir, name), "utf8"));
  if (reference.error) {
    writeFileSync(target, JSON.stringify({ book: reference.book, skipped: reference.error }));
    continue;
  }
  const started = performance.now();
  let result: object;
  try {
    const book = openBook(new Uint8Array(readFileSync(join(booksDir, reference.book))), reference.book);
    const pages: Record<string, unknown>[] = [];
    const held: PageReading[] = [];
    const samples: GlyphSample[] = [];
    for (const { index } of reference.pages as { index: number }[]) {
      const began = performance.now();
      const rendered = renderPage(book, index);
      const details: unknown[] = [];
      const detail = (rect: Rect) => {
        const crop = rendered.detail(rect);
        details.push(crop ? [crop.width, crop.height, sha1(crop.data)] : null);
        return crop;
      };
      const reading = await readPage(rendered.rgb, { model, detail, stretches: rendered.stretches });
      const { boards, unread } = finishBoards(reading, null);
      for (const board of [...boards, ...unread]) {
        if (samples.length < GLYPH_BOARDS && board.meanConfidence >= 0.75) samples.push({ tiles: board.tiles, read: board.read });
      }
      const art = boards.map((board, k) => {
        const recovered = recoverArt(rendered.rgb, board.rect, board.labels);
        if (pages.length < ART_PAGES) {
          const folder = join(outputDir, "art", name.replace(".json", ""));
          mkdirSync(folder, { recursive: true });
          const dump = (part: string, image: Image8) => writeFileSync(join(folder, `p${index}-b${k}-${part}.bin`), image.data);
          dump("original", recovered.original);
          dump("background", recovered.background);
          for (const [key, image] of Object.entries(recovered.sprites)) dump(key, image);
        }
        const hash = (image: Image8) => sha1(image.data);
        return {
          original: hash(recovered.original),
          background: hash(recovered.background),
          sprites: Object.fromEntries(Object.entries(recovered.sprites).sort().map(([key, image]) => [key, hash(image)])),
          scores: Object.fromEntries(Object.entries(recovered.scores).sort().map(([key, value]) => [key, round(value, 4)])),
        };
      });
      pages.push({
        index,
        width: rendered.rgb.width,
        height: rendered.rgb.height,
        scale: rendered.scale,
        render: sha1(rendered.rgb.data),
        stretches: rendered.stretches,
        candidates: reading.candidateCount,
        raw: reading.boards.map((board) => ({
          rect: board.rect,
          read: rows(board.labels),
          confidences: Array.from(board.confidences, (v) => round(v)),
          correlation: round(board.correlation),
          tiles: sha1(tileMajor(board.tiles)),
        })),
        details,
        pass1: [...boards, ...unread].map(summary),
        art,
        seconds: round((performance.now() - began) / 1000, 3),
      });
      held.push(reading);
      rendered.close();
    }
    const glyphs = samples.length >= 6 ? learnGlyphs(samples) : {};
    pages.forEach((page, i) => {
      const { boards, unread } = finishBoards(held[i], glyphs);
      page.pass2 = [...boards, ...unread].map(summary);
    });
    result = {
      book: reference.book,
      pageCount: book.pageCount,
      samples: samples.length,
      glyphs: Object.fromEntries(
        Object.entries(glyphs)
          .sort()
          .map(([key, group]) => [
            key,
            { offset: round(group.offset), spread: round(group.spread), changed: group.changed, better: group.better, worse: group.worse, count: group.count },
          ]),
      ),
      pages,
      seconds: round((performance.now() - started) / 1000, 1),
    };
    book.document.destroy();
  } catch (error) {
    result = { book: reference.book, error: String((error as Error)?.stack ?? error) };
  }
  writeFileSync(target, JSON.stringify(result));
  console.log(`[${number + 1}/${references.length}] ${(result as { seconds?: number }).seconds ?? "-"}s ${reference.book}`);
}
