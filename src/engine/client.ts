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

  constructor() {
    this.worker = new Worker(new URL("./worker.ts", import.meta.url), { type: "module" });
    this.worker.onmessage = (event: MessageEvent<{ id: number; result?: unknown; error?: string; known?: boolean }>) => {
      const { id, result, error, known } = event.data;
      const waiting = this.pending.get(id);
      if (!waiting) return;
      this.pending.delete(id);
      if (error !== undefined) waiting.reject(new EngineError(error, Boolean(known)));
      else waiting.resolve(result);
    };
    this.worker.onerror = (event) => {
      const failure = new EngineError(`The engine stopped: ${event.message}`, false);
      for (const waiting of this.pending.values()) waiting.reject(failure);
      this.pending.clear();
    };
  }

  call<T extends Request>(request: T, transfer: Transferable[] = []): Promise<Responses[T["type"]]> {
    const id = this.next++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (value: unknown) => void, reject });
      this.worker.postMessage({ id, request }, { transfer });
    });
  }
}
