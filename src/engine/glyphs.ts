/**
 * Tell White's pieces from Black's by how one book prints them.
 *
 * A port of server/glyphs.py. Within one book a piece on a given square
 * shade is printed from just two glyphs, outlined for White and filled for
 * Black. Sorting a book's own examples into those two glyphs shows which is
 * which, and the rules of chess say whether the sorting can be trusted.
 * Only colour is decided here; the tile model decides the piece.
 */
import { crop, cv, fromMat, INTER, matchTemplate, resize, TM, toMat, type Image8 } from "./cv";
import { mean, mean32, percentileSorted, pyRound, variance } from "./np";

/** Raised whenever learning improves, so books taught by an earlier version learn again. */
export const VERSION = 2;
export const TILE = 64;
const TYPES = "KQRBNP";
const MIN_SAMPLES = 8;
const REACH = TILE / 16;
const AREA = TILE * TILE;
const f32 = Math.fround;

/** A board cut into 8x8 TILE-sized grayscale squares, stored as one 512x512 image. */
export type TileGrid = Uint8Array;

/** Cut a grayscale board crop into an 8x8 grid of TILE-sized squares. */
export function boardTiles(board: Image8): TileGrid {
  const side = TILE * 8;
  const shrink = board.height >= side && board.width >= side;
  return resize(board, side, side, shrink ? INTER.AREA : INTER.CUBIC).data;
}

/** One square of a tile grid, row 0 at the top of the diagram. */
export function tileAt(grid: TileGrid, row: number, column: number): Uint8Array {
  const tile = new Uint8Array(AREA);
  const side = TILE * 8;
  for (let y = 0; y < TILE; y++) {
    const from = (row * TILE + y) * side + column * TILE;
    tile.set(grid.subarray(from, from + TILE), y * TILE);
  }
  return tile;
}

const image = (data: Uint8Array, size = TILE): Image8 => ({ width: size, height: size, channels: 1, data });

/** Shift a tile by whole pixels onto the reference glyph. */
function align(tile: Uint8Array, reference: Uint8Array): Uint8Array {
  const c = cv();
  const margin = Math.floor(TILE / 12);
  const src = toMat(image(tile));
  const paddedMat = new c.Mat();
  c.copyMakeBorder(src, paddedMat, REACH, REACH, REACH, REACH, c.BORDER_REPLICATE);
  src.delete();
  const padded = fromMat(paddedMat);
  const span = TILE - margin + 2 * REACH - margin;
  const window = crop(padded, margin, margin, span, span);
  const template = crop(image(reference), margin, margin, TILE - 2 * margin, TILE - 2 * margin);
  const scores = matchTemplate(window, template, TM.CCOEFF_NORMED);
  let at = 0;
  const value = (i: number) => (Number.isFinite(scores.data[i]) ? scores.data[i] : Number.isNaN(scores.data[i]) ? 0 : Math.sign(scores.data[i]) * 3.4028234663852886e38);
  for (let i = 1; i < scores.data.length; i++) if (value(i) > value(at)) at = i;
  const dx = at % scores.width;
  const dy = Math.floor(at / scores.width);
  return crop(padded, dx, dy, TILE, TILE).data;
}

/** Per-pixel median of a stack of tiles, truncated to 8 bits as NumPy's astype does. */
function stackMedian(tiles: Uint8Array[]): Uint8Array {
  const result = new Uint8Array(AREA);
  const column = new Uint8Array(tiles.length);
  const n = tiles.length;
  for (let p = 0; p < AREA; p++) {
    for (let i = 0; i < n; i++) column[i] = tiles[i][p];
    column.sort();
    const middle = n >> 1;
    result[p] = n % 2 ? column[middle] : Math.floor((column[middle - 1] + column[middle]) / 2);
  }
  return result;
}

/** Pixels well inside the filled glyph: dark in nearly every example. */
function interior(aligned: Uint8Array[]): Uint8Array {
  const c = cv();
  const dark = new Uint8Array(AREA);
  const column = new Uint8Array(aligned.length);
  for (let p = 0; p < AREA; p++) {
    for (let i = 0; i < aligned.length; i++) column[i] = aligned[i][p];
    column.sort();
    dark[p] = percentileSorted(column, 15) < 90 ? 1 : 0;
  }
  const src = toMat(image(dark));
  const labels = new c.Mat();
  const stats = new c.Mat();
  const centroids = new c.Mat();
  const count = c.connectedComponentsWithStats(src, labels, stats, centroids);
  if (count > 1) {
    let largest = 1;
    const area = (k: number) => stats.intAt(k, c.CC_STAT_AREA);
    for (let k = 2; k < count; k++) if (area(k) > area(largest)) largest = k;
    const parts = labels.data32S as Int32Array;
    for (let p = 0; p < AREA; p++) src.data[p] = parts[p] === largest ? 1 : 0;
  }
  const eroded = new c.Mat();
  const kernel = c.Mat.ones(3, 3, c.CV_8U);
  c.erode(src, eroded, kernel, new c.Point(-1, -1), Math.max(1, Math.floor(TILE / 24)), c.BORDER_CONSTANT, c.morphologyDefaultBorderValue());
  for (const m of [src, labels, stats, centroids, kernel]) m.delete();
  return fromMat(eroded).data;
}

/** Share of the glyph's interior that is paper rather than ink (as a root). */
function light(tile: Uint8Array, mask: Uint8Array): number {
  const sorted = Uint8Array.from(tile).sort();
  const low = percentileSorted(sorted, 2);
  const high = percentileSorted(sorted, 98);
  const middle = high - low > 40 ? (low + high) / 2 : 128;
  let inside = 0;
  let paper = 0;
  for (let p = 0; p < AREA; p++) {
    if (!mask[p]) continue;
    inside++;
    if (tile[p] > middle) paper++;
  }
  return Math.sqrt(paper / inside);
}

/** A first guess at the outlined glyphs: the best split of interior lightness. */
function lighterHalf(values: number[]): { white: boolean[]; clear: boolean } | null {
  const ordered = Float64Array.from(values).sort();
  const n = ordered.length;
  const smallest = Math.max(3, pyRound(n * 0.08));
  let best: [number, number, number] | null = null;
  for (let index = smallest; index <= n - smallest; index++) {
    const low = ordered.subarray(0, index);
    const high = ordered.subarray(index);
    const spread = Math.sqrt((variance(low) * low.length + variance(high) * high.length) / n);
    const apart = (mean(high) - mean(low)) / (spread + 0.02);
    if (best === null || apart > best[0]) best = [apart, (low[low.length - 1] + high[0]) / 2, mean(high) - mean(low)];
  }
  if (best === null || best[0] < 2 || best[2] < 0.05) return null;
  const threshold = best[1];
  return { white: values.map((v) => v > threshold), clear: best[0] >= 3 && best[2] >= 0.1 };
}

/** How far a reading strays from what a chess position can hold. */
export function oddness(labels: string[]): number {
  let total = 0;
  for (const white of [true, false]) {
    const count = (kind: string) => labels.filter((l) => l === (white ? kind : kind.toLowerCase())).length;
    total +=
      Math.abs(count("K") - 1) +
      Math.max(0, count("Q") - 1) +
      Math.max(0, count("R") - 2) +
      Math.max(0, count("N") - 2) +
      Math.max(0, count("P") - 8);
    const bishop = white ? "B" : "b";
    for (const tone of [0, 1]) {
      let same = 0;
      for (let i = 0; i < 64; i++) if (labels[i] === bishop && ((i >> 3) + (i & 7)) % 2 === tone) same++;
      total += Math.max(0, same - 1);
    }
  }
  return total;
}

export type GlyphGroup = {
  reference: Uint8Array;
  mask: Uint8Array;
  axis: Float32Array;
  offset: number;
  spread: number;
};
export type GlyphFacts = { changed: number; better: number; worse: number; count: number };
export type GlyphModel = Record<string, GlyphGroup & Partial<GlyphFacts>>;

/** Dot product of float32 vectors, accumulated in double and rounded once. */
function dot(a: Float32Array, b: Float32Array, offset = 0): number {
  let sum = 0;
  for (let i = 0; i < b.length; i++) sum += a[offset + i] * b[i];
  return f32(sum);
}

/** Sort one piece's examples into its two glyphs. */
function fit(tiles: Uint8Array[]): (GlyphGroup & { isWhite: boolean[] }) | null {
  let reference = stackMedian(tiles);
  let aligned: Uint8Array[] = [];
  for (let i = 0; i < 2; i++) {
    aligned = tiles.map((tile) => align(tile, reference));
    reference = stackMedian(aligned);
  }
  const mask = interior(aligned);
  const inside: number[] = [];
  for (let p = 0; p < AREA; p++) if (mask[p]) inside.push(p);
  if (inside.length < AREA * 0.04) return null;
  const guess = lighterHalf(aligned.map((tile) => light(tile, mask)));
  if (guess === null) return null;
  let white = guess.white;
  const n = aligned.length;
  const m = inside.length;
  const pixels = new Float32Array(n * m);
  aligned.forEach((tile, i) => inside.forEach((p, k) => (pixels[i * m + k] = f32(tile[p] / 255))));
  const averageOf = (members: boolean[]) => {
    const result = new Float32Array(m);
    let count = 0;
    for (let i = 0; i < n; i++) {
      if (!members[i]) continue;
      count++;
      for (let k = 0; k < m; k++) result[k] = f32(result[k] + pixels[i * m + k]);
    }
    for (let k = 0; k < m; k++) result[k] = f32(result[k] / count);
    return result;
  };
  let outlined = new Float32Array(m);
  let filled = new Float32Array(m);
  let axis = new Float32Array(m);
  let offset = 0;
  const scoresFor = () => Array.from({ length: n }, (_, i) => f32(dot(pixels, axis, i * m) - offset));
  for (let round = 0; round < 10; round++) {
    const whites = white.filter(Boolean).length;
    if (whites < 3 || n - whites < 3) return null;
    outlined = averageOf(white);
    filled = averageOf(white.map((w) => !w));
    axis = outlined.map((v, k) => f32(v - filled[k]));
    offset = f32(dot(outlined, outlined) - dot(filled, filled)) / 2;
    const again = scoresFor().map((s) => s > 0);
    if (again.every((v, i) => v === white[i])) break;
    white = again;
  }
  if (mean32(outlined) < mean32(filled)) {
    axis = axis.map((v) => -v);
    offset = -offset;
    white = white.map((w) => !w);
  }
  const scores = scoresFor();
  const ofWhite = scores.filter((_, i) => white[i]);
  const ofBlack = scores.filter((_, i) => !white[i]);
  const apart = f32(mean32(ofWhite) - mean32(ofBlack));
  if (!guess.clear) {
    // Two real glyphs leave a margin between their examples; noise does not.
    if (f32(Math.min(...ofWhite) - Math.max(...ofBlack)) < 0.25 * apart) return null;
  }
  return { reference, mask, axis, offset, spread: apart, isWhite: white };
}

/** Each sampled diagram's tile grid and the tile model's reading (image order). */
export type GlyphSample = { tiles: TileGrid; read: string[] };

/** Find how this book divides White from Black, for each piece and square shade. */
export function learnGlyphs(boards: GlyphSample[]): GlyphModel {
  const model: GlyphModel = {};
  for (const kind of TYPES) {
    for (const shade of [0, 1]) {
      const where: [number, number, number][] = [];
      boards.forEach(({ read }, index) => {
        for (let row = 0; row < 8; row++) {
          for (let column = 0; column < 8; column++) {
            if (read[row * 8 + column].toUpperCase() === kind && (row + column) % 2 === shade) where.push([index, row, column]);
          }
        }
      });
      if (where.length < MIN_SAMPLES) continue;
      const group = fit(where.map(([index, row, column]) => tileAt(boards[index].tiles, row, column)));
      if (group === null) continue;
      const revised = new Map<number, string[]>();
      let changed = 0;
      where.forEach(([index, row, column], i) => {
        const label = group.isWhite[i] ? kind : kind.toLowerCase();
        if (boards[index].read[row * 8 + column] !== label) {
          if (!revised.has(index)) revised.set(index, [...boards[index].read]);
          revised.get(index)![row * 8 + column] = label;
          changed++;
        }
      });
      const shift = [...revised].map(([index, labels]) => oddness(boards[index].read) - oddness(labels));
      const better = shift.filter((v) => v > 0).length;
      const worse = shift.filter((v) => v < 0).length;
      // One sound position can look odd, so a single gain proves nothing,
      // and a true division makes almost no position worse.
      if (better >= 2 && worse <= pyRound(better * 0.1) && shift.reduce((a, b) => a + b, 0) >= 2) {
        const { isWhite: _, ...kept } = group;
        model[kind + String(shade)] = { ...kept, changed, better, worse, count: where.length };
      }
    }
  }
  return model;
}

/** Re-read the colour of each piece on one board from the book's glyphs. */
export function applyGlyphs(
  model: GlyphModel,
  tiles: TileGrid,
  labels: string[],
  confidences: Float32Array,
  kinds?: Float32Array,
): { labels: string[]; confidences: Float32Array } {
  const result = [...labels];
  const sure = new Float32Array(confidences);
  for (let row = 0; row < 8; row++) {
    for (let column = 0; column < 8; column++) {
      const label = result[row * 8 + column];
      const group = label !== "1" ? model[label.toUpperCase() + String((row + column) % 2)] : undefined;
      if (!group) continue;
      const aligned = align(tileAt(tiles, row, column), group.reference);
      const values: number[] = [];
      for (let p = 0; p < AREA; p++) if (group.mask[p]) values.push(f32(aligned[p] / 255));
      const score = dot(Float32Array.from(values), group.axis) - group.offset;
      const decided = score > 0 ? label.toUpperCase() : label.toLowerCase();
      const square = (7 - row) * 8 + column;
      if (decided !== label) {
        result[row * 8 + column] = decided;
        if (kinds) sure[square] = kinds[square];
      }
      // A glyph midway between the two is a damaged print; have it checked.
      if (Math.abs(score) < 0.12 * group.spread) sure[square] = Math.min(sure[square], f32(0.6));
    }
  }
  return { labels: result, confidences: sure };
}

/** A model as plain JSON, for storage beside the book. */
export function serializeGlyphs(model: GlyphModel): string {
  const encode = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
  return JSON.stringify(
    Object.fromEntries(
      Object.entries(model).map(([key, group]) => [
        key,
        {
          ...group,
          reference: encode(group.reference),
          mask: encode(group.mask),
          axis: encode(new Uint8Array(group.axis.buffer, group.axis.byteOffset, group.axis.byteLength)),
        },
      ]),
    ),
  );
}

export function deserializeGlyphs(text: string): GlyphModel {
  const decode = (value: string) => Uint8Array.from(atob(value), (ch) => ch.charCodeAt(0));
  try {
    const raw = JSON.parse(text) as Record<string, Record<string, unknown>>;
    return Object.fromEntries(
      Object.entries(raw).map(([key, group]) => {
        const axisBytes = decode(group.axis as string);
        return [
          key,
          {
            ...(group as object),
            reference: decode(group.reference as string),
            mask: decode(group.mask as string),
            axis: new Float32Array(axisBytes.buffer, axisBytes.byteOffset, axisBytes.byteLength / 4),
          } as GlyphGroup,
        ];
      }),
    );
  } catch {
    return {};
  }
}
