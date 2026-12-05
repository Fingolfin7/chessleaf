/**
 * Cut every piece out of a set of diagrams with the engine's own method
 * (alignedTemplate + cutPiece, as recoverArt does), given the true labels,
 * and save the cut-outs as one 512x512 mask per diagram.
 *
 *   npx tsx tools/piece-model/cutouts.ts LIST.jsonl OUT_DIR
 * LIST lines: {"key", "image" (grid picture, any size, exactly the 8x8 squares), "labels" (64, image order)}
 * Writes OUT_DIR/<key>.png (grayscale alpha) and OUT_DIR/scores.jsonl.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import * as mupdf from "mupdf";
import { encodePng } from "../../src/engine/book";
import { crop, initCV, INTER, resize, type Image8 } from "../../src/engine/cv";
import { alignedTemplate, cutPiece } from "../../src/engine/recognition";

const [list, outDir] = process.argv.slice(2);
mkdirSync(outDir, { recursive: true });
await initCV();

function load(path: string): Image8 {
  const image = new mupdf.Image(new Uint8Array(readFileSync(path)));
  const pixmap = image.toPixmap();
  const rgb = pixmap.getColorSpace()?.getNumberOfComponents() === 3 ? pixmap : pixmap.convertToColorSpace(mupdf.ColorSpace.DeviceRGB);
  const width = rgb.getWidth();
  const height = rgb.getHeight();
  const n = rgb.getNumberOfComponents() + (rgb.getAlpha() ? 1 : 0);
  const stride = rgb.getStride();
  const pixels = rgb.getPixels();
  const data = new Uint8Array(width * height * 3);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) for (let k = 0; k < 3; k++) data[(y * width + x) * 3 + k] = pixels[y * stride + x * n + k];
  return { width, height, channels: 3, data };
}

const scores: string[] = [];
const S = 64;
for (const line of readFileSync(list, "utf8").split("\n")) {
  if (!line.trim()) continue;
  const { key, image, labels } = JSON.parse(line) as { key: string; image: string; labels: string };
  const board = resize(load(image), S * 8, S * 8, INTER.CUBIC);
  const tile = (r: number, c: number) => crop(board, c * S, r * S, S, S);
  const empties: [Image8[], Image8[]] = [[], []];
  for (let r = 0; r < 8; r++) for (let c = 0; c < 8; c++) if (labels[r * 8 + c] === "1") empties[(r + c) % 2].push(tile(r, c));
  const mask = new Uint8Array(S * 8 * S * 8);
  const quality: number[] = [];
  for (let r = 0; r < 8; r++) {
    for (let c = 0; c < 8; c++) {
      if (labels[r * 8 + c] === "1") continue;
      const piece = tile(r, c);
      const { alpha, quality: q } = cutPiece(piece, alignedTemplate(piece, empties[(r + c) % 2]));
      quality.push(Number(q.toFixed(3)));
      for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) mask[(r * S + y) * S * 8 + c * S + x] = alpha.data[y * S + x];
    }
  }
  writeFileSync(join(outDir, `${key}.png`), encodePng({ width: S * 8, height: S * 8, channels: 1, data: mask }));
  scores.push(JSON.stringify({ key, quality }));
}
writeFileSync(join(outDir, "scores.jsonl"), scores.join("\n") + "\n");
console.log(scores.length, "diagrams cut");
