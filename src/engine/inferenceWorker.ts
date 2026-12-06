/// <reference lib="webworker" />
/** Keep the inference runtime in its own worker, independent of page drawing. */
import modelUrl from "../../models/piecenet-compact.onnx?url";
import ortWasmUrl from "../../node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.wasm?url";
import { loadBoardModel, type BoardModel } from "./boardModel";
import type { Image8 } from "./cv";

let loading: Promise<BoardModel> | undefined;
self.onmessage = async ({ data }: MessageEvent<Image8>) => {
  try {
    loading ??= loadBoardModel(modelUrl, ortWasmUrl);
    const look = await (await loading)(data);
    const transfer = [look.probs.buffer];
    if (look.mask) transfer.push(look.mask.buffer);
    self.postMessage({ look }, { transfer });
  } catch (error) {
    self.postMessage({ error: String(error) });
  }
};
