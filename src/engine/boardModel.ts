/**
 * The board model (tools/piece-model): reads a whole diagram at once and
 * says where its true grid lies, so a board finder's frame can be corrected
 * before the squares are read.
 */
import * as ort from "onnxruntime-web/wasm";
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
  ort.env.wasm.numThreads = 1;
  if (wasm) ort.env.wasm.wasmPaths = { wasm };
  const session = await ort.InferenceSession.create(source as never, { executionProviders: ["wasm"] });
  return async (rgb) => {
    if (rgb.width !== BOARD_SIDE || rgb.height !== BOARD_SIDE || rgb.channels !== 3) throw new Error("The board model takes 512 x 512 RGB.");
    const plane = BOARD_SIDE * BOARD_SIDE;
    const input = new Float32Array(3 * plane);
    for (let i = 0; i < plane; i++) for (let k = 0; k < 3; k++) input[k * plane + i] = rgb.data[i * 3 + k] / 255;
    const tensor = new ort.Tensor("float32", input, [1, 3, BOARD_SIDE, BOARD_SIDE]);
    const output = await session.run({ board: tensor });
    const probs = new Float32Array(output.probs.data as Float32Array);
    const b = output.box.data as Float32Array;
    const box: [number, number, number, number] = [b[0], b[1], b[2], b[3]];
    let mask: Uint8Array | null = null;
    if (output.mask) {
      const m = output.mask.data as Float32Array;
      mask = new Uint8Array(m.length);
      for (let i = 0; i < m.length; i++) mask[i] = Math.round(m[i] * 255);
      output.mask.dispose();
    }
    tensor.dispose();
    output.probs.dispose();
    output.box.dispose();
    return { probs, box, mask };
  };
}

/** The reading, the corrected frame, how far it moved (in squares) and the silhouettes in that frame. */
export type ModelRead = Reading & { rect: Rect; moved: number; mask: Uint8Array | null };

/**
 * Read the board framed by ``rect`` (page-render pixels), moving the frame
 * to where the model sees the grid, a few times if need be.
 */
export async function readBoard(draw: (rect: Rect, side: number) => Image8, rect: Rect, model: BoardModel, rounds = 3): Promise<ModelRead> {
  let frame: Rect = [...rect];
  let moved = 0;
  let look = await model(draw(frame, BOARD_SIDE));
  for (let round = 0; round < rounds; round++) {
    const [x0, y0, x1, y1] = look.box;
    const [x, y, w, h] = frame;
    const next: Rect = [x + x0 * w, y + y0 * h, (x1 - x0) * w, (y1 - y0) * h];
    // A frame that grows or shrinks a lot is not a correction but a different object.
    if (!(next[2] / w > 0.6 && next[2] / w < 1.6 && next[3] / h > 0.6 && next[3] / h < 1.6)) break;
    const square = w / 8;
    const shift = Math.max(Math.abs(next[0] - x), Math.abs(next[1] - y), Math.abs(next[0] + next[2] - x - w), Math.abs(next[1] + next[3] - y - h)) / square;
    // The squares are read well within a quarter square of the grid, so only
    // a clear misframe is corrected, then refined.
    if (shift < (moved === 0 ? 0.12 : 0.04)) break;
    moved += shift;
    frame = next;
    look = await model(draw(frame, BOARD_SIDE));
  }
  return { ...toReading(look.probs), rect: frame.map((v) => Math.round(v)) as Rect, moved, mask: look.mask };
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
