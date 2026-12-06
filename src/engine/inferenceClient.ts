import { androidBoardModel } from "./androidModel";
import type { BoardModel, Look } from "./boardModel";
import type { Image8 } from "./cv";

type Reply = { look: Look } | { error: string };

/** Start the inference worker from the app window, where Tauri serves its assets. */
export function serveBoardModel(port: MessagePort): () => void {
  let native = androidBoardModel();
  let worker: Worker | undefined;
  let idle: ReturnType<typeof setTimeout>;
  const release = () => {
    worker?.terminate();
    worker = undefined;
  };
  const fail = (error: string) => {
    release();
    port.postMessage({ error });
  };
  const deliver = (look: Look) => {
    const { probs, mask } = look;
    // The native reply packs both views in one buffer.
    const transfer = new Set([probs.buffer]);
    if (mask) transfer.add(mask.buffer);
    port.postMessage({ look }, { transfer: [...transfer] });
  };
  port.onmessage = async ({ data }: MessageEvent<Image8>) => {
    if (native) {
      try {
        deliver(await native(data));
        return;
      } catch (error) {
        console.warn("Android recognition switched to WebAssembly.", error);
        native = undefined;
      }
    }
    clearTimeout(idle);
    try {
      worker ??= new Worker(new URL("./inferenceWorker.ts", import.meta.url), { type: "module" });
      worker.onerror = (event) => fail(event.message || "The recognition worker stopped.");
      worker.onmessage = ({ data }: MessageEvent<Reply>) => {
        if ("error" in data) return fail(data.error);
        deliver(data.look);
        // Release the WASM heap after a reading pause.
        idle = setTimeout(release, 45_000);
      };
      worker.postMessage(data, [data.data.buffer]);
    } catch (error) {
      fail(String(error));
    }
  };
  return () => {
    clearTimeout(idle);
    release();
    port.close();
  };
}

export function connectBoardModel(port: MessagePort): BoardModel {
  return (rgb) => new Promise<Look>((resolve, reject) => {
    port.onmessage = ({ data }: MessageEvent<Reply>) => {
      if ("look" in data) resolve(data.look);
      else reject(new Error(data.error));
    };
    port.postMessage(rgb, [rgb.data.buffer]);
  });
}
