import { serveBoardModel } from "./inferenceClient";
/** The reader's side of the engine worker. */
import type { Request, Responses } from "./protocol";

export class EngineError extends Error {
  constructor(
    message: string,
    /** A reader-facing reason (a damaged page, a locked book), not a fault. */
    public readonly known: boolean,
  ) {
    super(message);
  }
}

type Pending = { resolve: (value: unknown) => void; reject: (error: Error) => void };

export class Engine {
  private worker: Worker | null = null;
  private next = 1;
  private pending = new Map<number, Pending>();
  /**
   * The worker's modules load asynchronously (MuPDF waits for its WebAssembly),
   * and a message that arrives before its handler is set is lost, so nothing
   * is sent until it says it is listening.
   */
  private listening: Promise<void> | null = null;
  /** Called after the worker stops; the next request starts a new one, which has no books open. */
  onStopped?: () => void;

  private start() {
    const worker = new Worker(new URL("./worker.ts", import.meta.url), { type: "module" });
    this.worker = worker;
    const inference = new MessageChannel();
    const releaseInference = serveBoardModel(inference.port1);
    let heard: () => void = () => {};
    let failed: (error: Error) => void = () => {};
    this.listening = new Promise((resolve, reject) => ((heard = resolve), (failed = reject)));
    this.listening.catch(() => {});
    worker.onmessage = (event: MessageEvent<{ id: number; result?: unknown; error?: string; known?: boolean; listening?: boolean }>) => {
      if (event.data.listening) {
        worker.postMessage({ inference: inference.port2 }, [inference.port2]);
        return heard();
      }
      const { id, result, error, known } = event.data;
      const waiting = this.pending.get(id);
      if (!waiting) return;
      this.pending.delete(id);
      if (error !== undefined) waiting.reject(new EngineError(error, Boolean(known)));
      else waiting.resolve(result);
    };
    worker.onerror = (event) => {
      if (this.worker !== worker) return;
      const failure = new EngineError(`The engine stopped: ${event.message}`, false);
      // Before it listens, an error means it never will.
      failed(failure);
      for (const waiting of this.pending.values()) waiting.reject(failure);
      this.pending.clear();
      releaseInference();
      worker.terminate();
      this.worker = null;
      this.listening = null;
      this.onStopped?.();
    };
  }

  async call<T extends Request>(request: T, transfer: Transferable[] = [], signal?: AbortSignal): Promise<Responses[T["type"]]> {
    signal?.throwIfAborted();
    if (!this.worker) this.start();
    const worker = this.worker!;
    await this.listening;
    signal?.throwIfAborted();
    const id = this.next++;
    return new Promise((resolve, reject) => {
      const abort = () => {
        this.pending.delete(id);
        worker.postMessage({ cancel: id });
        reject(signal!.reason);
      };
      const cleanup = () => signal?.removeEventListener("abort", abort);
      signal?.addEventListener("abort", abort, { once: true });
      this.pending.set(id, {
        resolve: (value) => { cleanup(); resolve(value as Responses[T["type"]]); },
        reject: (error) => { cleanup(); reject(error); },
      });
      try {
        worker.postMessage({ id, request }, { transfer });
      } catch (error) {
        cleanup();
        this.pending.delete(id);
        reject(error);
      }
    });
  }
}
