/**
 * Recognise printed diagrams and recover movable artwork from their pixels.
 *
 * A port of server/recognition.py. Tile model: @scoriiu/fenshot, MIT.
 * See THIRD_PARTY_NOTICES.md.
 */
import { isCheck, isValid } from "./chessRules";
import { labelsToFen, positionFen } from "./fen";
export { labelsToFen, positionFen } from "./fen";
import {
  crop,
  cv,
  fromMat,
  gray as grayImage,
  integral as integralOf,
  INTER,
  matchTemplate,
  resize,
  scaleBy,
  TM,
  toGray,
  toMat,
  type Image8,
  type Integral,
} from "./cv";
import { readBoard, type BoardModel } from "./boardModel";
import { applyGlyphs, boardTiles, type GlyphModel, type TileGrid } from "./glyphs";
import { argmax, mean, mean32, median, pyRound } from "./np";
import { WHOLE_CUTOUT } from "./protocol";

export const LABELS = "1KQRBNPkqrbnp";
export type Rect = [number, number, number, number];
/** 64 labels in image order: row 0 is the top of the printed diagram. */
export type Labels = string[];

/** Runs the tile model on ``n`` tiles of 32x32 floats; returns n x 13 probabilities. */
export type TileClassifier = (tiles: Float32Array, count: number) => Promise<Float32Array>;

const f32 = Math.fround;

/** Render at 144 dpi, but give small-format pages enough pixels to read. */
export function pageScale(width: number, height: number): number {
  const longest = Math.max(width, height, 1);
  return Math.min(2400 / longest, Math.max(2, 1200 / longest));
}

const parity = (r: number, c: number) => (r + c) % 2;

/** Find rectangular printed board borders; verify checkerboard alternation. */
export function boardCandidates(gray: Image8): Rect[] {
  const c = cv();
  const { width: w, height: h } = gray;
  const ink = grayImage(w, h);
  for (let i = 0; i < gray.data.length; i++) ink.data[i] = gray.data[i] > 140 ? 0 : 255;
  const src = toMat(ink);
  const contours = new c.MatVector();
  const hierarchy = new c.Mat();
  c.findContours(src, contours, hierarchy, c.RETR_LIST, c.CHAIN_APPROX_SIMPLE);
  const boxes: Rect[] = [];
  for (let i = 0; i < contours.size(); i++) {
    const contour = contours.get(i);
    const box = c.boundingRect(contour);
    const area = c.contourArea(contour);
    contour.delete();
    const [x, y, bw, bh] = [box.x, box.y, box.width, box.height];
    if (bw < Math.max(88, w * 0.09) || bh < 88 || !(0.96 < bw / bh && bw / bh < 1.04)) continue;
    if (bw > Math.min(w, h) * 0.95) continue;
    if (area < bw * bh * 0.88) continue;
    const small = resize(crop(gray, x + 2, y + 2, bw - 4, bh - 4), 256, 256, INTER.AREA);
    const light: number[] = [];
    const dark: number[] = [];
    for (let r = 0; r < 8; r++) {
      for (let f = 0; f < 8; f++) {
        let sum = 0;
        for (let yy = r * 32 + 5; yy < r * 32 + 27; yy++) {
          for (let xx = f * 32 + 5; xx < f * 32 + 27; xx++) sum += small.data[yy * 256 + xx];
        }
        (parity(r, f) === 0 ? light : dark).push(sum / (22 * 22));
      }
    }
    if (Math.abs(mean(light) - mean(dark)) < 12) continue;
    boxes.push([x, y, bw, bh]);
  }
  src.delete();
  contours.delete();
  hierarchy.delete();
  // An outer border also contains many smaller square contours. Keep largest.
  const kept: Rect[] = [];
  const bySize = boxes.map((b, i) => ({ b, i })).sort((a, b) => b.b[2] * b.b[3] - a.b[2] * a.b[3] || a.i - b.i);
  for (const { b } of bySize) {
    const [x, y, bw, bh] = b;
    if (kept.some(([a, cc, kw, kh]) => x >= a - 3 && y >= cc - 3 && x + bw <= a + kw + 3 && y + bh <= cc + kh + 3)) continue;
    kept.push(b);
  }
  return kept.sort((a, b) => a[1] - b[1] || a[0] - b[0]);
}

const TEMPLATE_SQUARE = 4;
const TEMPLATE: Image8 = (() => {
  const side = 8 * TEMPLATE_SQUARE;
  const image = grayImage(side, side);
  for (let y = 0; y < side; y++) {
    for (let x = 0; x < side; x++) {
      image.data[y * side + x] = parity(Math.floor(y / TEMPLATE_SQUARE), Math.floor(x / TEMPLATE_SQUARE)) === 0 ? 255 : 0;
    }
  }
  return image;
})();

type Proposal = [number, number, number, number, number];

function compareTuplesDescending(a: number[], b: number[]): number {
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return b[i] - a[i];
  return 0;
}

/** Find 8x8 light/dark alternation at any size, with or without a border. */
export function patternCandidates(gray: Image8, minSide: number): Proposal[] {
  const { width: w, height: h } = gray;
  const side = TEMPLATE.width;
  // Squares are compared at four pixels each, so half resolution loses nothing.
  const base = minSide >= side * 2 ? scaleBy(gray, 0.5, INTER.AREA) : gray;
  const found: Proposal[] = [];
  let size = minSide;
  while (size <= Math.min(w, h)) {
    const factor = side / size;
    const small = resize(base, Math.max(side, pyRound(w * factor)), Math.max(side, pyRound(h * factor)), INTER.AREA);
    // Solid black pieces would otherwise outweigh pale or hatched squares.
    for (let i = 0; i < small.data.length; i++) if (small.data[i] < 150) small.data[i] = 150;
    const response = matchTemplate(small, TEMPLATE, TM.CCOEFF_NORMED);
    const data = response.data;
    for (let i = 0; i < data.length; i++) {
      const v = data[i];
      if (!Number.isFinite(v) || v > 1.001) data[i] = 0;
    }
    for (let round = 0; round < 48; round++) {
      let best = 0;
      for (let i = 1; i < data.length; i++) if (data[i] > data[best]) best = i;
      const value = data[best];
      if (value < 0.3) break;
      const px = best % response.width;
      const py = Math.floor(best / response.width);
      found.push([value, pyRound(px / factor), pyRound(py / factor), pyRound(size), pyRound(size)]);
      const half = Math.floor(side / 2);
      for (let y = Math.max(0, py - half); y <= Math.min(response.height - 1, py + half); y++) {
        for (let x = Math.max(0, px - half); x <= Math.min(response.width - 1, px + half); x++) data[y * response.width + x] = -1;
      }
    }
    size *= 1.04;
  }
  const kept: Proposal[] = [];
  for (const item of [...found].sort(compareTuplesDescending)) {
    const rect = item.slice(1) as Rect;
    // A weaker match sharing half a board is the same diagram, misaligned.
    if (kept.every((other) => overlap(rect, other.slice(1) as Rect) < 0.25)) kept.push(item);
  }
  return kept;
}

export function overlap(a: Rect, b: Rect): number {
  const [ax, ay, aw, ah] = a;
  const [bx, by, bw, bh] = b;
  const iw = Math.min(ax + aw, bx + bw) - Math.max(ax, bx);
  const ih = Math.min(ay + ah, by + bh) - Math.max(ay, by);
  if (iw <= 0 || ih <= 0) return 0;
  return (iw * ih) / (aw * ah + bw * bh - iw * ih);
}

/** A view of the summed-area table, optionally transposed. */
type View = { rows: number; cols: number; at: (r: number, c: number) => number };

function view(table: Integral, transposed: boolean): View {
  const { rows, cols, data } = table;
  return transposed
    ? { rows: cols, cols: rows, at: (r, c) => data[c * cols + r] }
    : { rows, cols, at: (r, c) => data[r * cols + c] };
}

/** Signed light/dark transition strength along one axis of ``table``. */
function axisProfile(table: View, start: number, length: number, across: number, span: number, reach: number): [Float64Array, number] {
  const limit = table.cols - 1;
  const low = Math.max(0, across - reach);
  const high = Math.min(limit, across + span + reach);
  const width = Math.max(2, pyRound((span / 8) * 0.2));
  const n = high - low + 1;
  const total = new Float64Array(n);
  const cumulative = new Float64Array(n);
  for (let band = 0; band < 8; band++) {
    let top = pyRound(start + ((band + 0.15) * length) / 8);
    let bottom = pyRound(start + ((band + 0.85) * length) / 8);
    top = Math.max(0, Math.min(table.rows - 2, top));
    bottom = Math.max(top + 1, Math.min(table.rows - 1, bottom));
    for (let i = 0; i < n; i++) cumulative[i] = (table.at(bottom, low + i) - table.at(top, low + i)) / (bottom - top);
    const sign = band % 2 === 0 ? 1 : -1;
    for (let i = 0; i < n; i++) {
      const right = cumulative[Math.min(i + width, n - 1)] - cumulative[i];
      const left = cumulative[i] - cumulative[Math.max(i - width, 0)];
      total[i] += (sign * (right - left)) / width;
    }
  }
  return [total, low];
}

function fitAxis(profile: Float64Array, origin: number, start: number, span: number, reach: number): [number, number, number] {
  let best = -Infinity;
  let bestStart = start - reach;
  let bestSpan = Math.max(16, span - 2 * reach);
  let first = true;
  for (let s = Math.max(16, span - 2 * reach); s <= span + 2 * reach; s++) {
    const offsets = [1, 2, 3, 4, 5, 6, 7].map((line) => pyRound((line * s) / 8));
    for (let st = start - reach; st <= start + reach; st++) {
      const firstIndex = st - origin + offsets[0];
      const lastIndex = st - origin + offsets[6];
      let score = -Infinity;
      if (firstIndex >= 0 && lastIndex < profile.length) {
        score = 0;
        for (let k = 0; k < 7; k++) {
          const index = Math.min(Math.max(st - origin + offsets[k], 0), profile.length - 1);
          score += profile[index] * ((k + 1) % 2 === 0 ? 1 : -1);
        }
      }
      if (first || score > best) {
        best = score;
        bestStart = st;
        bestSpan = s;
        first = false;
      }
    }
  }
  return [bestStart, bestSpan, best];
}

/** Snap an approximate board rectangle to the printed square boundaries. */
export function refineGrid(gray: Image8, rect: Rect, table?: Integral): Rect {
  const sums = table ?? integralOf(gray);
  let [x, y, w, h] = rect;
  for (let i = 0; i < 2; i++) {
    let reach = Math.max(3, pyRound(w * 0.05));
    let [profile, origin] = axisProfile(view(sums, false), y, h, x, w, reach * 3);
    [x, w] = fitAxis(profile, origin, x, w, reach);
    reach = Math.max(3, pyRound(h * 0.05));
    [profile, origin] = axisProfile(view(sums, true), x, w, y, h, reach * 3);
    [y, h] = fitAxis(profile, origin, y, h, reach);
  }
  return [x, y, w, h];
}

/** Correlation and contrast of square colours, sampled at square corners. */
export function gridQuality(gray: Image8, rect: Rect, table?: Integral): [number, number] {
  const sums = table ?? integralOf(gray);
  const [x, y, w, h] = rect;
  const { width, height } = gray;
  if (x < 0 || y < 0 || x + w > width || y + h > height || w < 32 || h < 32) return [0, 0];
  const at = (r: number, c: number) => sums.data[r * sums.cols + c];
  const values = new Float64Array(64);
  const sw = w / 8;
  const sh = h / 8;
  const pw = Math.max(2, pyRound(sw * 0.16));
  const ph = Math.max(2, pyRound(sh * 0.16));
  for (let r = 0; r < 8; r++) {
    for (let c = 0; c < 8; c++) {
      const samples: number[] = [];
      for (const fy of [0.1, 0.9]) {
        for (const fx of [0.1, 0.9]) {
          let left = pyRound(x + (c + fx) * sw - (fx > 0.5 ? pw : 0));
          let top = pyRound(y + (r + fy) * sh - (fy > 0.5 ? ph : 0));
          left = Math.max(0, Math.min(width - pw, left));
          top = Math.max(0, Math.min(height - ph, top));
          samples.push((at(top + ph, left + pw) - at(top, left + pw) - at(top + ph, left) + at(top, left)) / (pw * ph));
        }
      }
      values[r * 8 + c] = median(samples);
    }
  }
  const light: number[] = [];
  const dark: number[] = [];
  for (let i = 0; i < 64; i++) (parity(i >> 3, i & 7) === 0 ? light : dark).push(values[i]);
  const contrast = mean(light) - mean(dark);
  const average = mean(values);
  const deviations = values.map((v) => (v - average) ** 2);
  const spread = Math.sqrt(mean(deviations));
  if (spread < 1e-6) return [0, contrast];
  const signed = values.map((v, i) => (v - average) * (parity(i >> 3, i & 7) === 0 ? 1 : -1));
  const correlation = mean(signed) / spread;
  // Every rank and file of a real board alternates. One weak line is allowed.
  const lines: number[] = [];
  for (let c = 0; c < 8; c++) {
    let sum = 0;
    for (let r = 0; r < 8; r++) sum += signed[r * 8 + c];
    lines.push(sum / 8);
  }
  for (let r = 0; r < 8; r++) lines.push(mean(signed.subarray(r * 8, r * 8 + 8)));
  lines.sort((a, b) => a - b);
  if (contrast > 0 && lines[1] * 2 < contrast * 0.1) return [Math.min(correlation, 0), contrast];
  return [correlation, contrast];
}

/** Refine a rectangle, then step off any two-square misalignment. */
function settle(gray: Image8, start: Rect, table: Integral): [Rect, number, number] {
  let rect = refineGrid(gray, start, table);
  let [correlation, contrast] = gridQuality(gray, rect, table);
  for (let i = 0; i < 3; i++) {
    const [x, y, w, h] = rect;
    let best: [Rect, number, number] | null = null;
    for (const [dx, dy] of [[-2, 0], [2, 0], [0, -2], [0, 2]]) {
      const shifted = refineGrid(gray, [x + pyRound((dx * w) / 8), y + pyRound((dy * h) / 8), w, h], table);
      const [value, other] = gridQuality(gray, shifted, table);
      if (value > correlation + 0.04 && (best === null || value > best[1])) best = [shifted, value, other];
    }
    if (best === null) break;
    [rect, correlation, contrast] = best;
  }
  return [rect, correlation, contrast];
}

export type Candidate = { rect: Rect; alternates: Rect[]; correlation: number };

const same = (a: Rect, b: Rect) => a.every((v, i) => v === b[i]);

/** Square-grid rectangle of every printed diagram, with alternates to try. */
export function findBoards(gray: Image8): Candidate[] {
  const minSide = Math.max(88, gray.width * 0.08);
  const table = integralOf(gray);
  const outlined = boardCandidates(gray);
  const proposals: Proposal[] = [...outlined.map((box) => [2.0, ...box] as Proposal), ...patternCandidates(gray, minSide)];
  const accepted: [number, Rect][] = [];
  for (const [coarse, x, y, bw, bh] of proposals) {
    let [rect, correlation, contrast] = settle(gray, [x, y, bw, bh], table);
    if (correlation < 0.55 || contrast < 8 || !(0.9 < rect[2] / rect[3] && rect[2] / rect[3] < 1.1)) {
      if (coarse < 2) continue;
      // A bordered board already passed the outline checks; keep it.
      rect = [x, y, bw, bh];
      correlation = 0.55;
    }
    accepted.push([correlation, rect]);
  }
  const kept: Rect[] = [];
  for (const [, rect] of [...accepted].sort((a, b) => b[0] - a[0])) {
    if (kept.every((other) => overlap(rect, other) < 0.3)) kept.push(rect);
  }
  const quality = new Map<string, number>();
  for (const [correlation, rect] of accepted) quality.set(rect.join(","), correlation);
  return kept
    .sort((a, b) => a[1] - b[1] || a[0] - b[0])
    .map((rect) => ({
      rect,
      alternates: outlined.filter((box) => overlap(rect, box) > 0.7 && !same(box, rect)),
      correlation: quality.get(rect.join(","))!,
    }));
}

export type Reading = { labels: Labels; confidences: Float32Array; kinds: Float32Array };

/** The tile model's reading of one board crop. Confidences run a1..h8. */
export async function classify(board: Image8, model: TileClassifier): Promise<Reading> {
  const scaled = resize(board, 256, 256, INTER.LINEAR);
  const tiles = new Float32Array(64 * 1024);
  // Input is a1..h8, whereas image rows run rank 8..1.
  for (let r = 0; r < 8; r++) {
    for (let f = 0; f < 8; f++) {
      const offset = (r * 8 + f) * 1024;
      for (let y = 0; y < 32; y++) {
        const row = ((7 - r) * 32 + y) * 256 + f * 32;
        for (let x = 0; x < 32; x++) tiles[offset + y * 32 + x] = f32(scaled.data[row + x] / 255);
      }
    }
  }
  const probs = await model(tiles, 64);
  const indexes = new Array<number>(64);
  const confidences = new Float32Array(64);
  const kinds = new Float32Array(64);
  for (let i = 0; i < 64; i++) {
    const row = i * 13;
    const index = argmax(probs, row, 13);
    indexes[i] = index;
    confidences[i] = probs[row + index];
    let kind = 0;
    for (let k = 0; k < 6; k++) kind = Math.max(kind, f32(probs[row + 1 + k] + probs[row + 7 + k]));
    // How sure the model is of the piece itself, whichever side it belongs to.
    kinds[i] = Math.min(index === 0 ? confidences[i] : kind, 1);
  }
  const labels: Labels = new Array(64);
  for (let row = 0; row < 8; row++) for (let f = 0; f < 8; f++) labels[row * 8 + f] = LABELS[indexes[(7 - row) * 8 + f]];
  return { labels, confidences, kinds };
}

const kingsPresent = (labels: Labels) =>
  labels.filter((l) => l === "K").length === 1 && labels.filter((l) => l === "k").length === 1;

type Read = { score: number; rect: Rect } & Reading;

async function readPosition(gray: Image8, rect: Rect, alternates: Rect[], model: TileClassifier): Promise<Read | null> {
  const { width: pageW, height: pageH } = gray;
  const reads: Read[] = [];
  // Printed border thickness and resampling can shift the apparent grid.
  const plans: [Rect, number[]][] = [[rect, [0, 1, 2, -1, 3]], ...alternates.map((other) => [other, [2, 3, 1, 0, 4]] as [Rect, number[]])];
  for (const [base, insets] of plans) {
    // The printed outline is only a second opinion for a doubtful reading.
    if (base !== rect && reads.length && Math.max(...reads.map((r) => r.score)) >= 1.05) break;
    const [x, y, w, h] = base;
    for (const inset of insets) {
      const [a, b, c, d] = [x + inset, y + inset, w - inset * 2, h - inset * 2];
      if (a < 0 || b < 0 || a + c > pageW || b + d > pageH || c < 32 || d < 32) continue;
      const reading = await classify(crop(gray, a, b, c, d), model);
      const score = mean32(reading.confidences) + (kingsPresent(reading.labels) ? 0.15 : 0);
      reads.push({ score, rect: [a, b, c, d], ...reading });
    }
  }
  if (!reads.length) return null;
  let best = reads[0];
  for (const read of reads) if (read.score > best.score) best = read;
  return best;
}

/** Guess which side is at the bottom from the pawns and kings. */
export function facing(labels: Labels): "white" | "black" {
  const ranks: Record<string, number[]> = { P: [], p: [], K: [], k: [] };
  for (let r = 0; r < 8; r++) for (let c = 0; c < 8; c++) ranks[labels[r * 8 + c]]?.push(8 - r);
  if (ranks.K.length !== 1 || ranks.k.length !== 1) return "white";
  const [white, black, king, other] = [ranks.P, ranks.p, ranks.K[0], ranks.k[0]];
  if (king <= 2 || other >= 7 || !(king >= 7 || other <= 2)) return "white";
  const usual = white.filter((r) => r <= 3).length + black.filter((r) => r >= 6).length;
  const reversed =
    white.filter((r) => r >= 6).length + black.filter((r) => r <= 3).length + Number(king >= 7) + Number(other <= 2);
  return reversed - usual >= 5 ? "black" : "white";
}

/** Names of squares whose reading should be checked against the print. */
export function uncertainSquares(confidences: Float32Array, orientation = "white", limit = 0.7): string[] {
  const threshold = f32(limit);
  const names: string[] = [];
  confidences.forEach((value, index) => {
    if (value < threshold) {
      const square = orientation === "white" ? index : 63 - index;
      names.push("abcdefgh"[square % 8] + String(Math.floor(square / 8) + 1));
    }
  });
  return names;
}

/** Boards that are square only once the page's height is scaled by ``factor``. */
export function stretchedBoards(gray: Image8, factor: number, found: Candidate[]): Candidate[] {
  const squashed = resize(gray, gray.width, Math.max(8, pyRound(gray.height * factor)), INTER.AREA);
  const back = ([x, y, w, h]: Rect): Rect => [x, pyRound(y / factor), w, pyRound(h / factor)];
  const extra: Candidate[] = [];
  for (const { rect: squashedRect, alternates, correlation } of findBoards(squashed)) {
    const rect = back(squashedRect);
    if ([...found, ...extra].every((other) => overlap(rect, other.rect) < 0.3)) {
      extra.push({ rect, alternates: alternates.map(back), correlation });
    }
  }
  return extra;
}

/** What a page holds before the book's own glyphs are applied. */
/** What a page holds before any per-book correction. */
export type RawBoard = Reading & {
  rect: Rect;
  correlation: number;
  /** The squares in grayscale, for the old engine's per-book glyphs (tile reader only). */
  tiles: TileGrid | null;
  /** Piece silhouettes in the board's frame, 512 x 512 (board model only). */
  mask: Uint8Array | null;
};
export type PageReading = { candidateCount: number; boards: RawBoard[] };

export type DetectOptions = {
  /** The board model: corrects each found frame, reads the squares and draws the pieces' silhouettes. */
  model: BoardModel;
  /** Any page rectangle (it may reach past the page) drawn in colour at side x side. */
  draw: (rect: Rect, side: number) => Image8;
  /** Height scalings under which stretched diagram images become square. */
  stretches?: number[];
};

function candidatesOf(page: Image8, stretches: number[] = []): { gray: Image8; candidates: Candidate[] } {
  const gray = toGray(page);
  const candidates = findBoards(gray);
  for (const factor of stretches) candidates.push(...stretchedBoards(gray, factor, candidates));
  return { gray, candidates };
}

/** Find and read every diagram on a page. */
export async function readPage(page: Image8, options: DetectOptions): Promise<PageReading> {
  const { candidates } = candidatesOf(page, options.stretches);
  const read: RawBoard[] = [];
  for (const { rect: box, correlation } of candidates) {
    const look = await readBoard(options.draw, box, options.model);
    read.push({ rect: look.rect, labels: look.labels, confidences: look.confidences, kinds: look.kinds, correlation, tiles: null, mask: look.mask });
  }
  // Printed diagrams never overlap, so of two frames that do (the same board
  // found twice, or a frame straddling two boards) only the surer reading stays.
  const boards: RawBoard[] = [];
  for (const board of read.map((b, k) => [b, mean32(b.confidences), k] as const).sort((a, b) => b[1] - a[1] || a[2] - b[2])) {
    if (!boards.some((other) => overlap(other.rect, board[0].rect) > 0.1)) boards.push(board[0]);
  }
  boards.sort((a, b) => read.indexOf(a) - read.indexOf(b));
  return { candidateCount: candidates.length, boards };
}

export type TileDetectOptions = {
  model: TileClassifier;
  /** A sharper grayscale crop of a page rectangle, when the source holds more. */
  detail?: (rect: Rect) => Image8 | null | Promise<Image8 | null>;
  /** Height scalings under which stretched diagram images become square. */
  stretches?: number[];
};

/**
 * The old engine, kept for comparison tools only: the fenshot tile reader
 * on each found frame, without the book's glyphs.
 */
export async function readPageWithTiles(page: Image8, options: TileDetectOptions): Promise<PageReading> {
  const { gray, candidates } = candidatesOf(page, options.stretches);
  const boards: RawBoard[] = [];
  for (const { rect: box, alternates, correlation } of candidates) {
    const read = await readPosition(gray, box, alternates, options.model);
    if (!read) continue;
    const [x, y, w, h] = read.rect;
    const sharper = options.detail ? await options.detail(read.rect) : null;
    const tiles = boardTiles(sharper ?? crop(gray, x, y, w, h));
    boards.push({ rect: read.rect, labels: read.labels, confidences: read.confidences, kinds: read.kinds, correlation, tiles, mask: null });
  }
  return { candidateCount: candidates.length, boards };
}

export type Board = {
  rect: Rect;
  labels: Labels;
  fen: string;
  confidence: number;
  meanConfidence: number;
  orientation: "white" | "black";
  turnSource: "check" | "unknown";
  needsReview: boolean;
  uncertain: string[];
  unread?: true;
  /** Read confidently, but printed without both kings (a pawn structure, a piece exercise), so it cannot be played as it stands. */
  kingless?: true;
  /** The reading before any per-book glyphs, and the squares they were learned from (old engine only). */
  read: Labels;
  tiles: TileGrid | null;
  /** Piece silhouettes in the board's frame, 512 x 512 (board model only). */
  mask: Uint8Array | null;
};

const minimum = (values: Float32Array) => values.reduce((a, b) => Math.min(a, b), Infinity);

/** Apply the book's glyphs and decide each board's position and turn. */
export function finishBoards(reading: PageReading, glyphs?: GlyphModel | null): { boards: Board[]; unread: Board[] } {
  const boards: Board[] = [];
  const unread: Board[] = [];
  for (const raw of reading.boards) {
    let labels = raw.labels;
    let confidences = raw.confidences;
    if (glyphs && Object.keys(glyphs).length && raw.tiles) ({ labels, confidences } = applyGlyphs(glyphs, raw.tiles, labels, confidences, raw.kinds));
    const average = mean32(confidences);
    const lowest = minimum(confidences);
    const common = { rect: raw.rect, labels, read: raw.labels, tiles: raw.tiles, mask: raw.mask, confidence: lowest, meanConfidence: average };
    if (!kingsPresent(labels) || average < 0.75) {
      // A clear printed grid that could not be read can still be set by hand.
      if (raw.correlation >= 0.8) {
        unread.push({
          ...common,
          fen: labelsToFen(labels),
          orientation: "white",
          turnSource: "unknown",
          needsReview: true,
          unread: true,
          ...(average >= 0.75 ? { kingless: true as const } : {}),
          uncertain: uncertainSquares(confidences),
        });
      }
      continue;
    }
    const orientation = facing(labels);
    let fen = positionFen(labels, orientation);
    // A checked king can disambiguate the turn; otherwise leave it unknown.
    let turnSource: Board["turnSource"] = "unknown";
    if (isCheck(fen)) turnSource = "check";
    else if (isCheck(positionFen(labels, orientation, "b"))) {
      fen = positionFen(labels, orientation, "b");
      turnSource = "check";
    }
    boards.push({
      ...common,
      fen,
      orientation,
      turnSource,
      needsReview: lowest < f32(0.7) || !isValid(fen),
      uncertain: uncertainSquares(confidences, orientation),
    });
  }
  return { boards, unread };
}

/** Select and phase-align a clean square, especially important for hatching. */
export function alignedTemplate(target: Image8, samples: Image8[]): Image8 {
  const c = cv();
  const { width: w, height: h } = target;
  const edge = grayImage(w, h);
  const margin = Math.max(2, pyRound(w * 0.13));
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (y < margin || y >= h - margin || x < margin || x >= w - margin) edge.data[y * w + x] = 1;
    }
  }
  let best: [number, Image8] | null = null;
  for (const sample of samples.slice(0, 8)) {
    const scaled = resize(sample, w, h, INTER.LINEAR);
    const src = toMat(scaled);
    const paddedMat = new c.Mat();
    c.copyMakeBorder(src, paddedMat, 3, 3, 3, 3, c.BORDER_WRAP);
    src.delete();
    const padded = fromMat(paddedMat);
    const errors = matchTemplate(padded, target, TM.SQDIFF, edge);
    let at = 0;
    for (let i = 1; i < errors.data.length; i++) if (errors.data[i] < errors.data[at]) at = i;
    const score = errors.data[at];
    if (best === null || score < best[0]) best = [score, crop(padded, at % errors.width, Math.floor(at / errors.width), w, h)];
  }
  if (best) return best[1];
  return { width: w, height: h, channels: target.channels, data: new Uint8Array(target.data.length).fill(255) };
}

/**
 * How far each pixel of a square is from the empty square behind it: the
 * largest difference in any colour, so a white piece on cream paper still
 * stands out where its grey would not. (On a saturated square this also
 * takes in the soft edge of a dark piece, a slight fringe; measuring by
 * brightness instead loses thin outlines such as Colle's.)
 */
function colourDistance(tile: Image8, background: Image8): Uint8Array {
  const { width: w, height: h, channels } = tile;
  const out = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) {
    let most = 0;
    for (let k = 0; k < Math.min(3, channels); k++) most = Math.max(most, Math.abs(tile.data[i * channels + k] - background.data[i * channels + k]));
    out[i] = most;
  }
  return out;
}

/** Below this a cutout has lost much of its piece, not just its spikes. */
const BROKEN_CUTOUT = 0.45;

/**
 * Recover a solid piece silhouette, retaining white interior and black ink,
 * and say how whole it is.
 *
 * Ink is whatever differs from the matched empty square by more than that
 * square's own noise: the edge of a square holds little of its piece, so its
 * differences show how well the empty square lines up. Clean colour boards
 * get a low threshold, hatched ones keep a high one. Gaps in a thin printed
 * outline are closed before the outline is filled, more widely if the piece
 * would otherwise come out broken.
 *
 * The quality, from 0 to 1, is the filled area against the convex hull of
 * everything that looked like the piece, including stretches of outline that
 * could not be filled. A whole piece scores well above a half; one that kept
 * only its base or scraps of its outline scores far lower; nothing scores 0.
 */
export function cutPiece(tile: Image8, background: Image8): { alpha: Image8; quality: number } {
  const distance = colourDistance(tile, background);
  const { width: w, height: h } = tile;
  const mask = grayImage(w, h);
  const margin = Math.max(2, pyRound(w * 0.09));
  const edge: number[] = [];
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (y < margin || y >= h - margin || x < margin || x >= w - margin) edge.push(distance[y * w + x]);
    }
  }
  edge.sort((p, q) => p - q);
  const noise = edge[Math.floor(edge.length * 0.9)] ?? 0;
  const threshold = Math.min(70, Math.max(32, noise * 2));
  for (let y = margin; y < h - margin; y++) {
    for (let x = margin; x < w - margin; x++) {
      const i = y * w + x;
      mask.data[i] = distance[i] > threshold ? 255 : 0;
    }
  }
  // A piece whose base reaches the ignored edge is left open there, and a
  // wider reach closes wider gaps in an outline, but both can also fill
  // between a crown's points or join hatching, so they are tried only on a
  // clearly broken cutout and kept only if they make the piece whole.
  const first = fillOutline(mask, 3);
  if (first.quality >= BROKEN_CUTOUT) return first;
  const sealed = sealEdges(mask, margin);
  for (const reach of [3, ...[0.08, 0.12, 0.16].map((scale) => Math.max(3, pyRound(w * scale)))]) {
    const again = fillOutline(sealed, reach);
    if (again.quality >= WHOLE_CUTOUT) return again;
  }
  return first;
}

/** Join the outermost ink on each inner edge line, closing outlines cut off there. */
function sealEdges(mask: Image8, margin: number): Image8 {
  const { width: w, height: h } = mask;
  const data = new Uint8Array(mask.data);
  const span = (at: (k: number) => number, length: number) => {
    let first = -1;
    let last = -1;
    for (let k = margin; k < length - margin; k++) {
      if (data[at(k)]) {
        if (first < 0) first = k;
        last = k;
      }
    }
    for (let k = first; first >= 0 && k <= last; k++) data[at(k)] = 255;
  };
  span((x) => margin * w + x, w);
  span((x) => (h - margin - 1) * w + x, w);
  span((y) => y * w + margin, h);
  span((y) => y * w + w - margin - 1, h);
  return { ...mask, data };
}

function fillOutline(mask: Image8, reach: number): { alpha: Image8; quality: number } {
  const c = cv();
  const { width: w, height: h } = mask;
  const src = toMat(mask);
  const closed = new c.Mat();
  const kernel = c.getStructuringElement(reach > 3 ? c.MORPH_ELLIPSE : c.MORPH_RECT, new c.Size(reach, reach));
  c.morphologyEx(src, closed, c.MORPH_CLOSE, kernel, new c.Point(-1, -1), 1, c.BORDER_CONSTANT, c.morphologyDefaultBorderValue());
  const contours = new c.MatVector();
  const hierarchy = new c.Mat();
  c.findContours(closed, contours, hierarchy, c.RETR_EXTERNAL, c.CHAIN_APPROX_SIMPLE);
  const alpha = c.Mat.zeros(h, w, c.CV_8UC1);
  let filled = 0;
  const seen: number[] = [];
  for (let i = 0; i < contours.size(); i++) {
    const contour = contours.get(i);
    const box = c.boundingRect(contour);
    const area = c.contourArea(contour);
    const central = !(box.x + box.width < w * 0.25 || box.x > w * 0.75 || box.y + box.height < h * 0.2 || box.y > h * 0.9);
    // A long stroke counts towards the piece's extent even when it encloses nothing.
    if (central && Math.max(box.width, box.height) >= w * 0.2) seen.push(...contour.data32S);
    contour.delete();
    if (area < w * h * 0.014 || !central) continue;
    c.drawContours(alpha, contours, i, new c.Scalar(255), -1);
    filled += area;
  }
  let quality = 0;
  if (filled > 0 && seen.length >= 6) {
    const points = c.matFromArray(seen.length / 2, 1, c.CV_32SC2, seen);
    const hull = new c.Mat();
    c.convexHull(points, hull, false, true);
    const extent = c.contourArea(hull);
    if (extent > 0) quality = Math.min(1, filled / extent);
    points.delete();
    hull.delete();
  }
  // A small expansion retains anti-aliased edges but not a square of hatching.
  const grown = new c.Mat();
  const small = c.Mat.ones(2, 2, c.CV_8U);
  c.dilate(alpha, grown, small, new c.Point(-1, -1), 1, c.BORDER_CONSTANT, c.morphologyDefaultBorderValue());
  for (const m of [src, closed, kernel, contours, hierarchy, alpha, small]) m.delete();
  return { alpha: fromMat(grown), quality };
}

export type Artwork = {
  original: Image8;
  background: Image8;
  sprites: Record<string, Image8>;
  scores: Record<string, number>;
};

/** Cut the printed board into a background and one movable cutout per piece. */
/**
 * How good a cutout is as a piece picture, from 0 to 1. A whole cutout beats
 * a broken one; among whole ones the plainest square wins, since one cut from
 * hatching can carry some of it along.
 */
function artScore(whole: number, background: Image8): number {
  return whole >= WHOLE_CUTOUT ? WHOLE_CUTOUT + ((1 - WHOLE_CUTOUT) * mean(background.data)) / 255 : Math.round(whole * 100) / 100;
}

export function recoverArt(rgb: Image8, rect: Rect, labels: Labels): Artwork {
  const [x, y, w, h] = rect;
  const original = crop(rgb, x, y, w, h);
  // Normalise to an exact 8-square grid only for movable layers.
  const size = Math.max(32, pyRound(Math.max(w, h) / 8));
  return { ...boardArt(resize(original, size * 8, size * 8, INTER.CUBIC), labels, null), original };
}

/** The side of one square for a board framed at ``rect``, for drawing its art. */
export const artSquare = ([, , w, h]: Rect) => Math.max(32, pyRound(Math.max(w, h) / 8));

/**
 * Cut a board picture (exactly the 8x8 grid, a whole number of pixels per
 * square) into a background and one movable cutout per piece. With the
 * board model's silhouettes (512 x 512 in the same frame) the pieces are cut
 * along them; without, the old engine's ``cutPiece`` is used.
 */
export function boardArt(board: Image8, labels: Labels, mask: Uint8Array | null): Artwork {
  const size = board.width / 8;
  const tile = (r: number, c: number) => crop(board, c * size, r * size, size, size);
  const silhouettes = mask ? resize({ width: 512, height: 512, channels: 1, data: mask }, board.width, board.height, INTER.LINEAR) : null;
  const empties: [Image8[], Image8[]] = [[], []];
  for (let r = 0; r < 8; r++) for (let c = 0; c < 8; c++) if (labels[r * 8 + c] === "1") empties[parity(r, c)].push(tile(r, c));
  const background: Image8 = { ...board, data: new Uint8Array(board.data) };
  const sprites: Record<string, Image8> = {};
  const scores: Record<string, number> = {};
  const channels = board.channels;
  for (let r = 0; r < 8; r++) {
    for (let c = 0; c < 8; c++) {
      const label = labels[r * 8 + c];
      if (label === "1") continue;
      const piece = tile(r, c);
      const bg = alignedTemplate(piece, empties[parity(r, c)]);
      for (let yy = 0; yy < size; yy++) {
        background.data.set(bg.data.subarray(yy * size * channels, (yy + 1) * size * channels), ((r * size + yy) * board.width + c * size) * channels);
      }
      const { alpha, quality: whole } = silhouettes ? modelCut(crop(silhouettes, c * size, r * size, size, size)) : cutPiece(piece, bg);
      const rgba = new Uint8Array(size * size * 4);
      for (let i = 0; i < size * size; i++) {
        rgba.set(piece.data.subarray(i * channels, i * channels + 3), i * 4);
        rgba[i * 4 + 3] = alpha.data[i];
      }
      const key = (label === label.toUpperCase() ? "w" : "b") + label.toUpperCase();
      const quality = artScore(whole, bg);
      if (!(key in sprites) || quality > scores[key]) {
        sprites[key] = { width: size, height: size, channels: 4, data: rgba };
        scores[key] = quality;
      }
    }
  }
  return { original: board, background, sprites, scores };
}

/**
 * A square's silhouette as the cutout's alpha. Its quality is how decided
 * the silhouette is: the share of the piece's pixels that are clearly in or
 * out rather than half way, and nothing when the square holds no piece.
 */
function modelCut(square: Image8): { alpha: Image8; quality: number } {
  let inside = 0;
  let unsure = 0;
  for (const v of square.data) {
    if (v >= 128) inside++;
    if (v > 50 && v < 205) unsure++;
  }
  const area = Math.max(inside, 1);
  const quality = inside < square.data.length * 0.03 ? 0 : Math.max(0, Math.min(1, 1 - unsure / area));
  return { alpha: square, quality };
}
