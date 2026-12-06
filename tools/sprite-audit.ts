/**
 * Check the movable piece pictures Chessleaf cuts from each book.
 *
 * For every book, read pages in the library's own background order, keep the
 * piece pictures the library would keep, and measure how much of its square
 * each piece covers. A white and a black piece of the same kind cover about
 * the same area in almost every font, so a large gap marks a broken cutout.
 * Each diagram's own cutouts are checked the same way, and so are the pieces
 * the library would show on it (its own complete cutouts, otherwise the best
 * from its page or the book).
 *
 *   npx tsx tools/sprite-audit.ts BOOKS_DIR OUT_DIR [--shard 0/4] [--pages 40] [--only colle,silman]
 *
 * Writes OUT_DIR/<shard>.json and OUT_DIR/<shard>.png (one row of the book's
 * kept pieces per book, over grey, white pieces first).
 */
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { encodePng, openBook, renderPage } from "../src/engine/book";
import { initCV, type Image8 } from "../src/engine/cv";
import { loadTileModel } from "../src/engine/model";
import { finishBoards, readPageWithTiles, recoverArt } from "../src/engine/recognition";
import { chooseSprites } from "../src/local/library";

const [booksDir, outDir, ...rest] = process.argv.slice(2);
const option = (name: string) => {
  const at = rest.indexOf(name);
  return at >= 0 ? rest[at + 1] : undefined;
};
const [shard, shards] = (option("--shard") ?? "0/1").split("/").map(Number);
const pageLimit = Number(option("--pages") ?? 40);
const only = option("--only")?.toLowerCase().split(",");
const KEYS = ["wK", "wQ", "wR", "wB", "wN", "wP", "bK", "bQ", "bR", "bB", "bN", "bP"];
const TILE = 64;

const coverage = (sprite: Image8) => {
  let on = 0;
  for (let i = 3; i < sprite.data.length; i += 4) if (sprite.data[i] > 127) on++;
  return on / (sprite.width * sprite.height);
};

/** White and black of a kind should cover similar areas; the ratio of the smaller to the larger. */
function balance(cover: Record<string, number>) {
  const result: Record<string, number> = {};
  for (const kind of "KQRBNP") {
    const w = cover["w" + kind];
    const b = cover["b" + kind];
    if (w !== undefined && b !== undefined && Math.max(w, b) > 0) result[kind] = Math.min(w, b) / Math.max(w, b);
  }
  return result;
}

function tileOver(sprite: Image8 | undefined): Uint8Array {
  const out = new Uint8Array(TILE * TILE * 3);
  for (let y = 0; y < TILE; y++) {
    for (let x = 0; x < TILE; x++) {
      const stripe = y % 8 < 2 ? 190 : 110;
      let rgb = [stripe, stripe, stripe];
      if (sprite) {
        const sx = Math.floor((x * sprite.width) / TILE);
        const sy = Math.floor((y * sprite.height) / TILE);
        const i = (sy * sprite.width + sx) * 4;
        const a = sprite.data[i + 3] / 255;
        rgb = rgb.map((v, k) => Math.round(sprite.data[i + k] * a + v * (1 - a)));
      } else if ((x + y) % 9 === 0) rgb = [200, 60, 60];
      out.set(rgb, (y * TILE + x) * 3);
    }
  }
  return out;
}

await initCV();
const model = await loadTileModel(new Uint8Array(readFileSync("node_modules/@scoriiu/fenshot/model/chess-tiles-v2.onnx")));
mkdirSync(outDir, { recursive: true });
const books = readdirSync(booksDir)
  .filter((name) => /\.(pdf|epub|mobi)$/i.test(name))
  .filter((name) => !only || only.some((part) => name.toLowerCase().includes(part)))
  .sort();
const report: Record<string, unknown>[] = [];
const rows: Uint8Array[] = [];

for (const [number, name] of books.entries()) {
  if (number % shards !== shard) continue;
  const started = performance.now();
  try {
    const book = openBook(new Uint8Array(readFileSync(join(booksDir, name))), name);
    const count = book.pageCount;
    const order = [...new Set(Array.from({ length: Math.min(80, count) }, (_, step) => Math.floor((((step + 1) * 0.6180339887) % 1) * count)))];
    const pool: Record<string, { sprite: Image8; score: number; from: string }> = {};
    const own = { boards: 0, sprites: 0, unbalanced: 0, examples: [] as string[] };
    const images = new Map<string, Image8>();
    type Scored = { sprites: Record<string, string>; scores: Record<string, number> };
    const pages_: { index: number; boards: Scored[] }[] = [];
    let pages = 0;
    for (const index of order) {
      if (pages >= pageLimit) break;
      pages++;
      const rendered = renderPage(book, index);
      const reading = await readPageWithTiles(rendered.rgb, { model, detail: rendered.detail, stretches: rendered.stretches });
      const { boards } = finishBoards(reading, null);
      const scoredBoards: Scored[] = [];
      pages_.push({ index, boards: scoredBoards });
      for (const [k, board] of boards.entries()) {
        const art = recoverArt(rendered.rgb, board.rect, board.labels);
        const ids = Object.fromEntries(Object.keys(art.sprites).map((key) => [key, `p${index}-b${k}-${key}`]));
        for (const [key, sprite] of Object.entries(art.sprites)) images.set(ids[key], sprite);
        scoredBoards.push({ sprites: ids, scores: art.scores });
        own.boards++;
        const cover = Object.fromEntries(Object.entries(art.sprites).map(([key, sprite]) => [key, coverage(sprite)]));
        own.sprites += Object.keys(cover).length;
        const odd = Object.entries(balance(cover)).filter(([, ratio]) => ratio < 0.6);
        if (odd.length) {
          own.unbalanced++;
          if (own.examples.length < 5) own.examples.push(`p${index}-b${k} ${odd.map(([kind, r]) => `${kind}:${r.toFixed(2)}`).join(" ")}`);
        }
        if (board.needsReview) continue;
        for (const [key, sprite] of Object.entries(art.sprites)) {
          const score = art.scores[key] ?? 0;
          if (!(key in pool) || score > pool[key].score) pool[key] = { sprite, score, from: `p${index}-b${k}` };
        }
      }
      rendered.close?.();
      if (KEYS.every((key) => key in pool) && pages >= 12) break;
    }
    const cover = Object.fromEntries(KEYS.filter((key) => key in pool).map((key) => [key, Number(coverage(pool[key].sprite).toFixed(3))]));
    const ratios = balance(cover);
    const broken = Object.entries(ratios).filter(([, r]) => r < 0.6).map(([kind]) => kind);
    // What each diagram would show, with the book's pieces as finally learned.
    const shown = { unbalanced: 0, examples: [] as string[] };
    const shared: Scored = { sprites: {}, scores: {} };
    for (const [key, entry] of Object.entries(pool)) {
      shared.sprites[key] = `pool-${key}`;
      shared.scores[key] = entry.score;
      images.set(`pool-${key}`, entry.sprite);
    }
    for (const page of pages_) {
      for (const [k, board] of page.boards.entries()) {
        const onPage = chooseSprites(board, page.boards.filter((_, j) => j !== k));
        const chosen = chooseSprites(onPage, [shared]).sprites;
        const cover = Object.fromEntries(Object.entries(chosen).map(([key, id]) => [key, coverage(images.get(id)!)]));
        const odd = Object.entries(balance(cover)).filter(([, ratio]) => ratio < 0.6);
        if (odd.length) {
          shown.unbalanced++;
          if (shown.examples.length < 5) shown.examples.push(`p${page.index}-b${k} ${odd.map(([kind, r]) => `${kind}:${r.toFixed(2)}`).join(" ")}`);
        }
      }
    }
    report.push({
      book: name,
      pages,
      missing: KEYS.filter((key) => !(key in pool)),
      coverage: cover,
      balance: Object.fromEntries(Object.entries(ratios).map(([k, v]) => [k, Number(v.toFixed(2))])),
      broken,
      own,
      shown,
      seconds: Math.round((performance.now() - started) / 1000),
    });
    const row = new Uint8Array(TILE * TILE * KEYS.length * 3);
    KEYS.forEach((key, column) => {
      const tile = tileOver(pool[key]?.sprite);
      for (let y = 0; y < TILE; y++) row.set(tile.subarray(y * TILE * 3, (y + 1) * TILE * 3), (y * TILE * KEYS.length + column * TILE) * 3);
    });
    rows.push(row);
    console.log(`[${number + 1}/${books.length}] ${name}: broken ${broken.join("") || "-"}, own unbalanced ${own.unbalanced}/${own.boards}, shown unbalanced ${shown.unbalanced}`);
  } catch (error) {
    report.push({ book: name, error: String(error) });
    console.log(`[${number + 1}/${books.length}] ${name}: ${error}`);
  }
}

const width = TILE * KEYS.length;
const gap = 4;
const height = rows.length * (TILE + gap);
const montage = new Uint8Array(width * Math.max(1, height) * 3).fill(255);
rows.forEach((row, n) => montage.set(row, n * (TILE + gap) * width * 3));
writeFileSync(join(outDir, `${shard}.png`), encodePng({ width, height: Math.max(1, height), channels: 3, data: montage }));
writeFileSync(join(outDir, `${shard}.json`), JSON.stringify(report, null, 1));
