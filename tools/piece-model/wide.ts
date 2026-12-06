/**
 * Re-render labelled boards with a wide margin (2.5 squares) from the books,
 * so a grid correction can be tested from the engine's frame.
 *
 *   npx tsx tools/piece-model/wide.ts BOOKS_DIR DATA_DIR LABELS_DIR OUT_DIR [--all]
 * Held-out books only, unless --all. Writes OUT_DIR/<book>/<id>.png and
 * OUT_DIR/wide.jsonl lines {book, id, inner: [x, y, w, h] fractions of the picture}.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import * as mupdf from "mupdf";
import { encodePng, openBook, renderPage, type RenderedPage } from "../../src/engine/book";
import { initCV, type Image8 } from "../../src/engine/cv";
import type { Rect } from "../../src/engine/recognition";

const [booksDir, dataDir, labelsDir, outDir, ...rest] = process.argv.slice(2);
const all = rest.includes("--all");
const slug = (name: string) =>
  name.replace(/\.[^.]+$/, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60);
const held = readFileSync("tools/piece-model/data.py", "utf8").match(/HOLDOUT = \[([^\]]*)\]/)![1].match(/"([^"]+)"/g)!.map((s) => s.slice(1, -1));
const isHeld = (id: string) => held.some((h) => id.slice(0, 40).startsWith(h.slice(0, 40)) || h.startsWith(id.slice(0, 40)));

/** A page region in colour at up to four times the page render, longest side about 900. */
function region(rendered: RenderedPage, box: Rect): { image: Image8; zoom: number; origin: [number, number] } {
  const [x, y, w, h] = box;
  const zoom = Math.max(1, Math.min(4, 900 / Math.max(w, h)));
  const s = rendered.scale * zoom;
  const [left, top] = rendered.bounds;
  const area: Rect = [
    Math.floor((left + x / rendered.scale) * s),
    Math.floor((top + y / rendered.scale) * s),
    Math.ceil((left + (x + w) / rendered.scale) * s),
    Math.ceil((top + (y + h) / rendered.scale) * s),
  ];
  const pixmap = new mupdf.Pixmap(mupdf.ColorSpace.DeviceRGB, area, false);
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
  return { image: { width, height, channels: 3, data }, zoom, origin: [area[0], area[1]] };
}

await initCV();
mkdirSync(outDir, { recursive: true });
const lines: string[] = [];
const files = new Map(readdirSync(booksDir).filter((n) => /\.(pdf|epub|mobi)$/i.test(n)).map((n) => [slug(n), n]));
for (const f of readdirSync(labelsDir).sort()) {
  const book = f.slice(0, -5);
  if (!all && !isHeld(book)) continue;
  const name = files.get(book);
  if (!name || !existsSync(join(dataDir, book, "boards.jsonl"))) continue;
  const labels = JSON.parse(readFileSync(join(labelsDir, f), "utf8")) as Record<string, string>;
  const recs = new Map(
    readFileSync(join(dataDir, book, "boards.jsonl"), "utf8").split("\n").filter((l) => l.trim()).map((l) => {
      const r = JSON.parse(l);
      return [r.id as string, r] as const;
    }),
  );
  const opened = openBook(new Uint8Array(readFileSync(join(booksDir, name))), name);
  mkdirSync(join(outDir, book), { recursive: true });
  const byPage = new Map<number, string[]>();
  for (const id of Object.keys(labels)) {
    const r = recs.get(id);
    if (!r) continue;
    if (!byPage.has(r.page)) byPage.set(r.page, []);
    byPage.get(r.page)!.push(id);
  }
  for (const [page, ids] of byPage) {
    const rendered = renderPage(opened, page);
    for (const id of ids) {
      const [x, y, w, h] = recs.get(id)!.rect as Rect;
      const m = Math.round((Math.max(w, h) / 8) * 2.5);
      const box: Rect = [Math.max(0, x - m), Math.max(0, y - m), 0, 0];
      box[2] = Math.min(rendered.rgb.width, x + w + m) - box[0];
      box[3] = Math.min(rendered.rgb.height, y + h + m) - box[1];
      const { image } = region(rendered, box);
      writeFileSync(join(outDir, book, `${id}.png`), encodePng(image));
      lines.push(JSON.stringify({ book, id, inner: [(x - box[0]) / box[2], (y - box[1]) / box[3], w / box[2], h / box[3]] }));
    }
    rendered.close();
  }
  console.log(book, Object.keys(labels).length);
}
writeFileSync(join(outDir, "wide.jsonl"), lines.join("\n") + "\n");
