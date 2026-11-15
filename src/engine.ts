import { Chess } from "chess.js";
import { enginePosition } from "./enginePosition";

export type EngineScore = { kind: "cp" | "mate"; value: number };
export type EngineInfo = {
  depth: number;
  score: EngineScore;
  line: { uci: string; san: string }[];
};
export type EngineState = {
  fen: string;
  phase: "loading" | "thinking" | "done" | "error";
  info?: EngineInfo;
};
export type SearchLimits = {
  depth: number;
  movetime: number;
  debounce: number;
};
export const defaultLimits: SearchLimits = {
  depth: 22,
  movetime: 8000,
  debounce: 180,
};

/** UCI scores belong to the side to move; everything displayed belongs to White. */
export function parseInfo(line: string, fen: string): EngineInfo | null {
  if (!line.startsWith("info ") || /\b(?:lowerbound|upperbound)\b/.test(line))
    return null;
  const depth = line.match(/\bdepth (\d+)\b/);
  const score = line.match(/\bscore (cp|mate) (-?\d+)\b/);
  const pv = line.match(/\bpv (.+)$/);
  const multipv = line.match(/\bmultipv (\d+)\b/);
  if (!depth || !score || !pv || (multipv && multipv[1] !== "1")) return null;
  try {
    const game = new Chess(fen);
    const sign = game.turn() === "w" ? 1 : -1;
    const moves: EngineInfo["line"] = [];
    for (const uci of pv[1].trim().split(/\s+/).slice(0, 6)) {
      if (!/^[a-h][1-8][a-h][1-8][qrbn]?$/.test(uci)) break;
      try {
        const move = game.move({
          from: uci.slice(0, 2),
          to: uci.slice(2, 4),
          promotion: uci[4],
        });
        moves.push({ uci, san: move.san });
      } catch {
        break;
      }
    }
    if (!moves.length) return null;
    return {
      depth: Number(depth[1]),
      score: {
        kind: score[1] as EngineScore["kind"],
        value: Number(score[2]) * sign,
      },
      line: moves,
    };
  } catch {
    return null;
  }
}

type EngineWorker = Pick<
  Worker,
  "postMessage" | "terminate" | "onmessage" | "onerror" | "onmessageerror"
>;
type Search = { fen: string; after: number; info?: EngineInfo };

/** There is only one search in flight. bestmove is the fence after stop. */
export class Engine {
  private worker: EngineWorker;
  private desired: Search | null = null;
  private running: Search | null = null;
  private ready = false;
  private stopped = false;
  private disposed = false;
  private timer?: ReturnType<typeof setTimeout>;
  private watchdog?: ReturnType<typeof setTimeout>;
  private startup?: ReturnType<typeof setTimeout>;
  private limits: SearchLimits;

  constructor(
    private publish: (state: EngineState) => void,
    limits: SearchLimits = defaultLimits,
    createWorker = (): EngineWorker =>
      new Worker("/engine/stockfish-19.0.1/stockfish-19-lite-single.js"),
  ) {
    this.limits = {
      depth: Math.max(1, Math.min(22, limits.depth)),
      movetime: Math.max(1, Math.min(8000, limits.movetime)),
      debounce: Math.max(0, limits.debounce),
    };
    this.worker = createWorker();
    this.worker.onmessage = (event) => {
      if (typeof event.data === "string")
        for (const line of event.data.split(/\r?\n/)) this.receive(line.trim());
    };
    this.worker.onerror = this.worker.onmessageerror = () => this.fail();
    this.startup = setTimeout(() => this.fail(), 30_000);
    this.worker.postMessage("uci");
  }

  analyse(fen: string) {
    if (this.disposed) return;
    clearTimeout(this.timer);
    this.desired = enginePosition(fen).message
      ? null
      : { fen, after: Date.now() + this.limits.debounce };
    if (this.desired)
      this.publish({ fen, phase: this.ready ? "thinking" : "loading" });
    if (this.running) this.stop();
    else this.schedule();
  }

  private stop() {
    if (this.stopped) return;
    this.stopped = true;
    this.worker.postMessage("stop");
    clearTimeout(this.watchdog);
    this.watchdog = setTimeout(() => this.fail(), 2000);
  }

  private schedule() {
    if (!this.ready || !this.desired || this.running || this.disposed) return;
    clearTimeout(this.timer);
    this.timer = setTimeout(
      () => {
        if (!this.desired || this.disposed) return;
        this.running = this.desired;
        this.stopped = false;
        this.publish({ fen: this.running.fen, phase: "thinking" });
        this.worker.postMessage(`position fen ${this.running.fen}`);
        this.worker.postMessage(
          `go depth ${this.limits.depth} movetime ${this.limits.movetime}`,
        );
        this.watchdog = setTimeout(() => this.stop(), this.limits.movetime);
      },
      Math.max(0, this.desired.after - Date.now()),
    );
  }

  private receive(line: string) {
    if (this.disposed) return;
    if (line === "uciok") {
      this.worker.postMessage("setoption name Hash value 16");
      this.worker.postMessage("setoption name MultiPV value 1");
      this.worker.postMessage("isready");
    } else if (line === "readyok") {
      clearTimeout(this.startup);
      this.ready = true;
      this.schedule();
    } else if (line.startsWith("bestmove ") && this.running) {
      clearTimeout(this.watchdog);
      const finished = this.running;
      this.running = null;
      if (finished === this.desired) {
        this.publish({
          fen: finished.fen,
          phase: finished.info ? "done" : "error",
          info: finished.info,
        });
        this.desired = null;
      }
      this.schedule();
    } else if (this.running && this.running === this.desired) {
      const info = parseInfo(line, this.running.fen);
      if (info) {
        this.running.info = info;
        this.publish({ fen: this.running.fen, phase: "thinking", info });
      }
    }
  }

  private fail() {
    if (this.disposed) return;
    this.publish({
      fen: this.desired?.fen ?? this.running?.fen ?? "",
      phase: "error",
    });
    this.terminate();
  }

  terminate() {
    this.disposed = true;
    clearTimeout(this.timer);
    clearTimeout(this.watchdog);
    clearTimeout(this.startup);
    this.worker.terminate();
  }
}
