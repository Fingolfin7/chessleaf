/**
 * The tile model (@scoriiu/fenshot, MIT) on ONNX Runtime's WebAssembly backend.
 */
import * as ort from "onnxruntime-web/wasm";
import type { TileClassifier } from "./recognition";

/** Load the model from its bytes or address and return a classifier. */
export async function loadTileModel(source: string | Uint8Array, wasm?: string): Promise<TileClassifier> {
  // Several threads need cross-origin isolation in a browser; one is portable.
  ort.env.wasm.numThreads = 1;
  if (wasm) ort.env.wasm.wasmPaths = { wasm };
  const session = await ort.InferenceSession.create(source as never, { executionProviders: ["wasm"] });
  return async (tiles, count) => {
    const input = new ort.Tensor("float32", tiles, [count, 1024]);
    const output = await session.run({ tiles: input });
    const probs = output.probs.data as Float32Array;
    input.dispose();
    output.probs.dispose();
    return probs;
  };
}
