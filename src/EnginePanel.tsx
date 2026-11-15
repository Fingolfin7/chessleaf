import type { EngineView } from "./useEngine";
import type { EngineScore } from "./engine";
import { useLayoutEffect, useRef } from "react";
import "./engine.css";

export function formatScore(score: EngineScore) {
  if (score.kind === "mate") return `#${score.value}`;
  const pawns = score.value / 100;
  return `${pawns >= 0 ? "+" : ""}${pawns.toFixed(1)}`;
}

export function EnginePanel({
  engine,
  onPlay,
}: {
  engine: EngineView;
  onPlay: (uci: string, fen: string) => void;
}) {
  const { info, phase } = engine;
  const first = info?.line[0];
  const root = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const bar = root.current?.closest<HTMLElement>(".study-bar");
    const main = bar?.closest("main");
    if (!bar || !main) return;
    const previous = main.style.getPropertyValue("--study-bar");
    const measure = () =>
      main.style.setProperty(
        "--study-bar",
        `${bar.getBoundingClientRect().height + 20}px`,
      );
    const observer = new ResizeObserver(measure);
    observer.observe(bar);
    measure();
    return () => {
      observer.disconnect();
      if (previous) main.style.setProperty("--study-bar", previous);
      else main.style.removeProperty("--study-bar");
    };
  }, []);
  return (
    <div
      ref={root}
      className="engine-row"
      role="group"
      aria-label="Engine second opinion"
      data-phase={phase}
    >
      <button
        type="button"
        className="engine-toggle"
        aria-pressed={engine.enabled}
        onClick={engine.toggle}
      >
        Engine analysis
      </button>
      {engine.enabled && (
        <>
          {info && (
            <>
              <strong
                className="engine-score"
                aria-label="Evaluation from White's point of view"
              >
                {formatScore(info.score)}
              </strong>
              <span>Depth {info.depth}</span>
              <span className="engine-line" aria-label="Engine best line">
                {first && (
                  <button
                    type="button"
                    aria-label={`Play engine move ${first.san}`}
                    onClick={() => onPlay(first.uci, engine.fen!)}
                  >
                    {first.san}
                  </button>
                )}
                {info.line
                  .slice(1)
                  .map((move) => move.san)
                  .join(" ")}
              </span>
            </>
          )}
          <span className="engine-status" role="status">
            {engine.message ??
              (phase === "loading"
                ? "Loading engine…"
                : phase === "thinking"
                  ? "Thinking…"
                  : phase === "paused"
                    ? "Analysis paused."
                    : phase === "error"
                      ? "The engine couldn't load or finish. Turn it off and on to try again."
                      : "")}
          </span>
          <a
            className="engine-credit"
            href="/engine/stockfish-19.0.1/SOURCE.txt"
            target="_blank"
            rel="noreferrer"
          >
            Stockfish · GPL-3
          </a>
        </>
      )}
    </div>
  );
}

export function EvaluationBar({
  engine,
  orientation,
}: {
  engine: EngineView;
  orientation?: "white" | "black";
}) {
  if (!engine.info) return null;
  const { score } = engine.info;
  const share =
    score.kind === "mate"
      ? score.value > 0
        ? 100
        : 0
      : 100 / (1 + Math.exp(-score.value / 400));
  return (
    <div
      className={`engine-evaluation-bar ${orientation === "black" ? "is-flipped" : ""}`}
      role="img"
      aria-label={`Evaluation ${formatScore(score)}, from White's point of view`}
    >
      <span style={{ height: `${share}%` }} />
    </div>
  );
}
