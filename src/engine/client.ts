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
  private worker: Worker;
  private next = 1;
  private pending = new Map<number, Pending>();
  /**
   * The worker's modules load asynchronously (MuPDF waits for its WebAssembly),
   * and a message that arrives before its handler is set is lost, so nothing
   * is sent until it says it is listening.
   */
  private listening: Promise<void>;

  constructor() {
    this.worker = new Worker(new URL("./worker.ts", import.meta.url), { type: "module" });
    let heard: () => void = () => {};
    let failed: (error: Error) => void = () => {};
    this.listening = new Promise((resolve, reject) => ((heard = resolve), (failed = reject)));
    this.listening.catch(() => {});
    this.worker.onmessage = (event: MessageEvent<{ id: number; result?: unknown; error?: string; known?: boolean; listening?: boolean }>) => {
      if (event.data.listening) return heard();
      const { id, result, error, known } = event.data;
      const waiting = this.pending.get(id);
      if (!waiting) return;
      this.pending.delete(id);
      if (error !== undefined) waiting.reject(new EngineError(error, Boolean(known)));
      else waiting.resolve(result);
    };
    this.worker.onerror = (event) => {
      const failure = new EngineError(`The engine stopped: ${event.message}`, false);
      // Before it listens, an error means it never will.
      failed(failure);
      for (const waiting of this.pending.values()) waiting.reject(failure);
      this.pending.clear();
    };
  }

  call<T extends Request>(request: T, transfer: Transferable[] = []): Promise<Responses[T["type"]]> {
    const id = this.next++;
    return new Promise((resolve, reject) => {
      this.listening.then(() => {
        this.pending.set(id, { resolve: resolve as (value: unknown) => void, reject });
        this.worker.postMessage({ id, request }, { transfer });
      }, reject);
    });
  }
}
