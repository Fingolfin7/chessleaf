/**
 * The board model (tools/piece-model): reads a whole diagram at once and
 * says where its true grid lies, so a board finder's frame can be corrected
 * before the squares are read.
 */
import type { Image8 } from "./cv";
import type { Labels, Rect, Reading } from "./recognition";

const LABELS = "1KQRBNPkqrbnp";

export const BOARD_SIDE = 512;

/**
 * One look at a framed board: class probabilities (64 x 13, image order), the
 * true grid in the frame (x0, y0, x1, y1 as fractions), and where piece ink
 * is (512 x 512, 0..255), when the model draws silhouettes.
 */
export type Look = { probs: Float32Array; box: [number, number, number, number]; mask: Uint8Array | null };
export type BoardModel = (rgb: Image8) => Promise<Look>;

/** Load the model from its bytes or address. */
export async function loadBoardModel(source: string | Uint8Array, wasm?: string): Promise<BoardModel> {
  const ort = await import("onnxruntime-web/wasm");
  ort.env.wasm.numThreads = 1;
  if (wasm) ort.env.wasm.wasmPaths = { wasm };
  const session = await ort.InferenceSession.create(source as never, { executionProviders: ["wasm"] });
  return async (rgb) => {
    if (rgb.width !== BOARD_SIDE || rgb.height !== BOARD_SIDE || rgb.channels !== 3) throw new Error("The board model takes 512 x 512 RGB.");
    const plane = BOARD_SIDE * BOARD_SIDE;
    const input = new Float32Array(3 * plane);
    for (let i = 0; i < plane; i++) for (let k = 0; k < 3; k++) input[k * plane + i] = rgb.data[i * 3 + k] / 255;
    const tensor = new ort.Tensor("float32", input, [1, 3, BOARD_SIDE, BOARD_SIDE]);
    let output: Awaited<ReturnType<typeof session.run>> | undefined;
    try {
      output = await session.run({ board: tensor });
      const probs = new Float32Array(output.probs.data as Float32Array);
      const b = output.box.data as Float32Array;
      const box: Look["box"] = [b[0], b[1], b[2], b[3]];
      let mask: Uint8Array | null = null;
      if (output.mask) {
        const m = output.mask.data as Float32Array;
        mask = new Uint8Array(m.length);
        for (let i = 0; i < m.length; i++) mask[i] = Math.round(m[i] * 255);
      }
      return { probs, box, mask };
    } finally {
      tensor.dispose();
      if (output) for (const value of Object.values(output)) value.dispose();
    }
  };
}

/** The reading, the corrected frame, how far it moved (in squares) and the silhouettes in that frame. */
export type ModelRead = Reading & { rect: Rect; moved: number; mask: Uint8Array | null };

type Draw = (rect: Rect, side: number) => Image8;

/** The frame the grid head points to from ``frame``, and how far that is in squares. */
function pointed(frame: Rect, look: Look): { next: Rect; shift: number } {
  const [x0, y0, x1, y1] = look.box;
  const [x, y, w, h] = frame;
  const next: Rect = [x + x0 * w, y + y0 * h, (x1 - x0) * w, (y1 - y0) * h];
  const shift = Math.max(Math.abs(next[0] - x), Math.abs(next[1] - y), Math.abs(next[0] + next[2] - x - w), Math.abs(next[1] + next[3] - y - h)) / (w / 8);
  return { next, shift };
}

/** Follow the grid head from ``rect`` until it is content; ``residual`` is how far it still points. */
async function settle(draw: Draw, rect: Rect, model: BoardModel, rounds: number) {
  let frame: Rect = [...rect];
  let moved = 0;
  let look = await model(draw(frame, BOARD_SIDE));
  let { next, shift } = pointed(frame, look);
  for (let round = 0; round < rounds; round++) {
    const [, , w, h] = frame;
    // A frame that grows or shrinks a lot is not a correction but a different object.
    if (!(next[2] / w > 0.6 && next[2] / w < 1.6 && next[3] / h > 0.6 && next[3] / h < 1.6)) break;
    // The squares are read well within a quarter square of the grid, so only
    // a clear misframe is corrected, then refined.
    if (shift < (moved === 0 ? 0.12 : 0.04)) break;
    moved += shift;
    frame = next;
    look = await model(draw(frame, BOARD_SIDE));
    ({ next, shift } = pointed(frame, look));
  }
  return { look, frame, moved, residual: shift };
}

/**
 * Read the board framed by ``rect`` (page-render pixels), moving the frame
 * to where the model sees the grid, a few times if need be.
 */
export async function readBoard(draw: Draw, rect: Rect, model: BoardModel, rounds = 3): Promise<ModelRead> {
  let best = await settle(draw, rect, model, rounds);
  const aspect = best.frame[2] / best.frame[3] / (rect[2] / rect[3]);
  if (best.residual >= 0.12 || best.moved >= 0.75 || Math.abs(aspect - 1) > 0.04) {
    // The head did not settle cleanly. A frame off by whole squares looks
    // much like the true one, so try whole-square shifts of the found frame
    // and keep the one the head is surest of.
    const [x, y, w, h] = rect;
    const shifted = (dx: number, dy: number): Rect => [x + (dx * w) / 8, y + (dy * h) / 8, w, h];
    const residualAt = async (dx: number, dy: number) => pointed(shifted(dx, dy), await model(draw(shifted(dx, dy), BOARD_SIDE))).shift;
    const steps = [-2, -1, 1, 2];
    const across: number[] = [];
    const down: number[] = [];
    for (const k of steps) across.push(await residualAt(k, 0));
    for (const k of steps) down.push(await residualAt(0, k));
    const ax = across.indexOf(Math.min(...across));
    const dy = down.indexOf(Math.min(...down));
    const options: [number, number, number][] = [
      [across[ax], steps[ax], 0],
      [down[dy], 0, steps[dy]],
    ];
    if (across[ax] < 0.25 && down[dy] < 0.25) options.push([await residualAt(steps[ax], steps[dy]), steps[ax], steps[dy]]);
    const [residual, mx, my] = options.reduce((a, b) => (b[0] < a[0] ? b : a));
    if (residual < 0.25) {
      const tried = await settle(draw, shifted(mx, my), model, rounds);
      const sure = sureness(best.look.probs);
      const sureTried = sureness(tried.look.probs);
      if (tried.residual < best.residual - 0.02 || (tried.residual <= best.residual + 0.05 && sureTried > sure + 0.01)) {
        best = { ...tried, moved: tried.moved + Math.abs(mx) + Math.abs(my) };
      }
    }
  }
  return { ...toReading(best.look.probs), rect: best.frame.map((v) => Math.round(v)) as Rect, moved: best.moved, mask: best.look.mask };
}

/** The mean over the squares of the likeliest class's probability. */
function sureness(probs: Float32Array): number {
  let sum = 0;
  for (let i = 0; i < 64; i++) {
    let top = 0;
    for (let k = 0; k < 13; k++) top = Math.max(top, probs[i * 13 + k]);
    sum += top;
  }
  return sum / 64;
}

/** Labels in image order; confidences and piece certainty a1..h8, as the tile reader gives them. */
function toReading(probs: Float32Array): Reading {
  const labels: Labels = new Array(64);
  const confidences = new Float32Array(64);
  const kinds = new Float32Array(64);
  for (let i = 0; i < 64; i++) {
    const row = i * 13;
    let best = 0;
    for (let k = 1; k < 13; k++) if (probs[row + k] > probs[row + best]) best = k;
    labels[i] = LABELS[best];
    let kind = 0;
    for (let k = 0; k < 6; k++) kind = Math.max(kind, probs[row + 1 + k] + probs[row + 7 + k]);
    // Image row r is rank 8 - r; a1..h8 order counts ranks upwards.
    const r = Math.floor(i / 8);
    const f = i % 8;
    const at = (7 - r) * 8 + f;
    confidences[at] = probs[row + best];
    kinds[at] = Math.min(best === 0 ? probs[row] : kind, 1);
  }
  return { labels, confidences, kinds };
}
