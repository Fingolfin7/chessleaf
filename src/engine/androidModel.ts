import { BOARD_SIDE, type BoardModel, type Look } from "./boardModel";

type Bridge = {
  onmessage: ((event: MessageEvent<ArrayBuffer | string>) => void) | null;
  postMessage(buffer: ArrayBuffer): void;
};

const CLASS_COUNT = 64 * 13;
const HEADER = (CLASS_COUNT + 4) * Float32Array.BYTES_PER_ELEMENT;

/** Use Android's origin-scoped binary bridge when the installed WebView offers it. */
export function androidBoardModel(): BoardModel | undefined {
  const bridge = (window as Window & { chessleafBoardInference?: Bridge }).chessleafBoardInference;
  if (!bridge) return;

  const send = (buffer: ArrayBuffer) => new Promise<ArrayBuffer | string>((resolve, reject) => {
    const timeout = setTimeout(() => {
      bridge.onmessage = null;
      reject(new Error("Android recognition timed out."));
    }, 30_000);
    bridge.onmessage = ({ data }) => {
      clearTimeout(timeout);
      bridge.onmessage = null;
      resolve(data);
    };
    try {
      bridge.postMessage(buffer);
    } catch (error) {
      clearTimeout(timeout);
      bridge.onmessage = null;
      reject(error);
    }
  });

  async function load() {
    const { default: modelUrl } = await import("../../models/piecenet-compact.onnx?url");
    const response = await fetch(modelUrl);
    if (!response.ok || await send(await response.arrayBuffer()) !== "ready") {
      throw new Error("Android could not load the board model.");
    }
  }

  return async (rgb) => {
    const pixels = rgb.data.buffer as ArrayBuffer;
    let result = await send(pixels);
    if (result === "load") {
      await load();
      result = await send(pixels);
    }
    if (!(result instanceof ArrayBuffer) || result.byteLength !== HEADER + BOARD_SIDE ** 2) {
      throw new Error("Android returned an invalid board reading.");
    }
    const probs = new Float32Array(result, 0, CLASS_COUNT);
    const box = Array.from(new Float32Array(result, CLASS_COUNT * 4, 4)) as Look["box"];
    return { probs, box, mask: new Uint8Array(result, HEADER) };
  };
}
