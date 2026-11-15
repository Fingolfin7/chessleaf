import type { InterpretedLine, LineError, LineMove } from "./SourceSelection";

/** A verified move, the moves that lead to it, and where it is printed. */
export type PlacedMove = {
  move: LineMove;
  path: LineMove[];
  start: number;
  end: number;
};

type Segment =
  | { kind: "plain"; text: string }
  | { kind: "move"; text: string; placed: PlacedMove }
  | { kind: "failed" | "unresolved"; text: string; error: LineError };

export function placedMoves(moves: LineMove[], prefix: LineMove[] = []) {
  const found: PlacedMove[] = [];
  moves.forEach((move, i) => {
    const path = [...prefix, ...moves.slice(0, i + 1)];
    if (move.offset !== undefined)
      found.push({
        move,
        path,
        start: move.offset,
        end: move.offset + (move.quote ?? move.token).length,
      });
    for (const variation of move.variations ?? [])
      found.push(
        ...placedMoves(variation.moves, [...prefix, ...moves.slice(0, i)]),
      );
  });
  return found;
}

/** Split the transcript into plain text, verified moves and unused fragments. */
function segments(transcript: string, line: InterpretedLine): Segment[] {
  type Span = { start: number; end: number; segment: Segment };
  const spans: Span[] = [];
  const free = (start: number, end: number) =>
    spans.every((span) => end <= span.start || start >= span.end);
  for (const placed of placedMoves(line.moves))
    if (placed.end <= transcript.length && free(placed.start, placed.end))
      spans.push({
        start: placed.start,
        end: placed.end,
        segment: {
          kind: "move",
          text: transcript.slice(placed.start, placed.end),
          placed,
        },
      });
  for (const error of line.errors as LineError[]) {
    const text = error.quote || error.token || "";
    const start = error.offset,
      end = start + text.length;
    if (!text || end > transcript.length || !free(start, end)) continue;
    if (transcript.slice(start, end) !== text) continue;
    spans.push({
      start,
      end,
      segment: {
        kind: error.code === "source_ambiguous" ? "unresolved" : "failed",
        text,
        error,
      },
    });
  }
  spans.sort((a, b) => a.start - b.start);
  const result: Segment[] = [];
  let at = 0;
  for (const span of spans) {
    if (span.start > at)
      result.push({ kind: "plain", text: transcript.slice(at, span.start) });
    result.push(span.segment);
    at = span.end;
  }
  if (at < transcript.length)
    result.push({ kind: "plain", text: transcript.slice(at) });
  return result;
}

const samePath = (path: LineMove[], board?: string[]) =>
  !!board &&
  board.length === path.length &&
  path.every((move, i) => move.uci === board[i]);

type Props = {
  line: InterpretedLine;
  /** Moves played on the board from the diagram, as UCI. */
  boardPath?: string[];
  onPlay?: (path: LineMove[]) => void;
};

/**
 * The reading laid out as it was transcribed, with every verified move
 * marked where it is printed, so it can be compared with the page.
 */
export function TranscriptReview({ line, boardPath, onPlay }: Props) {
  const transcript = line.transcript ?? "";
  if (!transcript.trim()) return null;
  const parts = segments(transcript, line);
  const check = line.crossCheck;
  return (
    <div className="transcript-review">
      <strong id="transcript-heading">Reading</strong>
      <p
        className="transcript-text"
        role="group"
        aria-labelledby="transcript-heading"
      >
        {parts.map((part, i) => {
          if (part.kind === "plain") return part.text;
          if (part.kind === "move") {
            const { move, path } = part.placed;
            const current = samePath(path, boardPath);
            const notes = [
              move.printCheck === "check" && "check against the print",
              move.placement === "suggested" && "suggested variation start",
              move.placement === "chosen" && "variation start you chose",
            ].filter(Boolean);
            return (
              <button
                type="button"
                key={i}
                className={[
                  "transcript-move",
                  move.printCheck === "check" ? "is-unconfirmed" : "",
                  move.placement ? `is-${move.placement}` : "",
                  current ? "is-current" : "",
                ].join(" ")}
                aria-current={current ? "step" : undefined}
                aria-label={`${move.san}${notes.length ? `, ${notes.join(", ")}` : ""}`}
                title={notes.length ? notes.join("; ") : `Show ${move.san}`}
                onClick={() => onPlay?.(path)}
              >
                {part.text}
              </button>
            );
          }
          return (
            <mark
              key={i}
              className={`transcript-${part.kind}`}
              title={part.error.message}
            >
              {part.text}
            </mark>
          );
        })}
      </p>
      <ul className="transcript-legend" aria-label="Marks in the reading">
        <li>
          <span className="transcript-move">e4</span> verified
        </li>
        {check && (
          <li>
            <span className="transcript-move is-unconfirmed">e4</span> check
            against the print
          </li>
        )}
        <li>
          <span className="transcript-failed">e4</span> not used
        </li>
        <li>
          <span className="transcript-unresolved">e4</span> unclear
        </li>
      </ul>
      {check && (
        <p className="transcript-note">
          {check.agrees === check.checked
            ? `The book’s own text has all ${check.checked} moves.`
            : `The book’s own text has ${check.agrees} of ${check.checked} moves. Compare the ones marked to check with the print.`}
        </p>
      )}
    </div>
  );
}
