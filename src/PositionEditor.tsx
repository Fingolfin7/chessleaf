import { useEffect, useRef, useState } from "react";
import type { Diagram } from "./Board";
import "./editor.css";
import { apiFetch } from "./hosting";

const PIECES = ["K", "Q", "R", "B", "N", "P", "k", "q", "r", "b", "n", "p"];
const NAMES: Record<string, string> = {
  k: "king",
  q: "queen",
  r: "rook",
  b: "bishop",
  n: "knight",
  p: "pawn",
};
const GLYPHS: Record<string, string> = {
  k: "♚",
  q: "♛",
  r: "♜",
  b: "♝",
  n: "♞",
  p: "♟",
};
const describe = (piece: string) =>
  piece === "1"
    ? "empty"
    : `${piece === piece.toUpperCase() ? "white" : "black"} ${NAMES[piece.toLowerCase()]}`;
const spriteKey = (piece: string) =>
  (piece === piece.toUpperCase() ? "w" : "b") + piece.toUpperCase();

/** Rows as printed (top first) for a diagram that predates stored rows. */
function rowsFromFen(fen: string, orientation: string): string[] {
  const rows = fen
    .split(" ")[0]
    .split("/")
    .map((row) => row.replace(/\d/g, (n) => "1".repeat(Number(n))));
  return orientation === "black"
    ? rows.reverse().map((row) => [...row].reverse().join(""))
    : rows;
}

type Props = {
  bookId: string;
  diagram: Diagram;
  number: number;
  onSaved: (diagram: Diagram) => void;
  onClose: () => void;
  /** A correction to start from, e.g. one suggested by a passage review. */
  suggestion?: {
    rows: string[];
    orientation: "white" | "black";
    turn: "w" | "b";
  };
};

/**
 * Set the pieces of a printed diagram by hand.
 *
 * The page's own print stays visible underneath, so each square can be
 * compared with what was read from it.
 */
export function PositionEditor({
  bookId,
  diagram,
  number,
  onSaved,
  onClose,
  suggestion,
}: Props) {
  const first = useRef(
    diagram.rows?.length === 8
      ? diagram.rows
      : rowsFromFen(diagram.fen, diagram.orientation ?? "white"),
  );
  const [rows, setRows] = useState(suggestion?.rows ?? first.current),
    [orientation, setOrientation] = useState(
      suggestion?.orientation ?? diagram.orientation ?? "white",
    ),
    [turn, setTurn] = useState(
      suggestion?.turn ?? (diagram.fen.split(" ")[1] === "b" ? "b" : "w"),
    ),
    [tool, setTool] = useState<string | null>(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    panel.current?.focus();
    const old = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = old;
    };
  }, []);
  const name = (row: number, column: number) =>
    orientation === "black"
      ? "hgfedcba"[column] + (row + 1)
      : "abcdefgh"[column] + (8 - row);
  function place(row: number, column: number) {
    const present = rows[row][column];
    // With nothing chosen, tapping a piece picks it up as the one to place.
    if (tool === null) {
      if (present !== "1") setTool(present);
      return;
    }
    setError("");
    setRows((previous) =>
      previous.map((line, r) =>
        r === row
          ? line.slice(0, column) +
            (present === tool ? "1" : tool) +
            line.slice(column + 1)
          : line,
      ),
    );
  }
  async function send(method: "PUT" | "DELETE") {
    setBusy(true);
    setError("");
    try {
      const response = await apiFetch(
        `/api/books/${bookId}/diagrams/${diagram.id}`,
        {
          method,
          ...(method === "PUT"
            ? {
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ rows, orientation, turn }),
              }
            : {}),
        },
      );
      const body = await response.json().catch(() => ({}));
      if (!response.ok)
        throw new Error(
          typeof body.detail === "string"
            ? body.detail
            : "The position could not be saved. Try again.",
        );
      onSaved(body);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  const artwork = (piece: string) => {
    const url = diagram.sprites[spriteKey(piece)];
    return url ? (
      <img src={url} alt="" draggable={false} />
    ) : (
      <span aria-hidden="true">{GLYPHS[piece.toLowerCase()]}</span>
    );
  };
  const changed = rows.join("") !== first.current.join("");
  return (
    <div className="editor-backdrop" onClick={onClose}>
      <div
        className="position-editor"
        role="dialog"
        aria-modal="true"
        aria-label={`Correct diagram ${number}`}
        tabIndex={-1}
        ref={panel}
        onClick={(event) => event.stopPropagation()}
        onKeyDown={(event) => {
          if (event.key === "Escape") onClose();
        }}
      >
        <header>
          <div>
            <h2>Correct diagram {number}</h2>
            <p>
              {tool === null
                ? "Choose a piece below, then tap its squares. Tap a piece on the board to pick it up."
                : tool === "1"
                  ? "Tap squares to clear them."
                  : `Tap squares to place the ${describe(tool)}. Tap it again to remove it.`}
            </p>
          </div>
          <button type="button" aria-label="Close" onClick={onClose}>
            ×
          </button>
        </header>
        <div className="editor-board">
          <img src={diagram.originalUrl} alt="" draggable={false} />
          <div className="editor-grid" role="grid" aria-label="Diagram squares">
            {rows.map((line, r) => (
              <div role="row" key={r}>
                {[...line].map((piece, c) => {
                  const square = name(r, c);
                  return (
                    <button
                      type="button"
                      role="gridcell"
                      key={c}
                      aria-label={`${square} ${describe(piece)}`}
                      className={[
                        piece !== first.current[r][c] ? "is-changed" : "",
                        diagram.uncertain?.includes(square) &&
                        piece === first.current[r][c]
                          ? "is-uncertain"
                          : "",
                      ].join(" ")}
                      onClick={() => place(r, c)}
                    >
                      {piece !== "1" && (
                        <span
                          className={`editor-reading ${piece === piece.toUpperCase() ? "is-white" : "is-black"}`}
                        >
                          {GLYPHS[piece.toLowerCase()]}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            ))}
          </div>
        </div>
        <div
          className="editor-palette"
          role="toolbar"
          aria-label="Piece to place"
        >
          {PIECES.map((piece) => (
            <button
              type="button"
              key={piece}
              aria-label={describe(piece)}
              aria-pressed={tool === piece}
              className={tool === piece ? "selected" : ""}
              onClick={() => setTool(tool === piece ? null : piece)}
            >
              {artwork(piece)}
            </button>
          ))}
          <button
            type="button"
            aria-pressed={tool === "1"}
            className={`editor-eraser ${tool === "1" ? "selected" : ""}`}
            onClick={() => setTool(tool === "1" ? null : "1")}
          >
            Clear square
          </button>
        </div>
        <div className="editor-options">
          <label>
            <span>First to move</span>
            <select
              value={turn}
              onChange={(event) => setTurn(event.target.value as "w" | "b")}
            >
              <option value="w">White</option>
              <option value="b">Black</option>
            </select>
          </label>
          <label>
            <span>At the bottom</span>
            <select
              value={orientation}
              onChange={(event) =>
                setOrientation(event.target.value as "white" | "black")
              }
            >
              <option value="white">White</option>
              <option value="black">Black</option>
            </select>
          </label>
          {diagram.corrected && (
            <button
              type="button"
              disabled={busy}
              onClick={() => send("DELETE")}
            >
              Use the original reading
            </button>
          )}
        </div>
        {error && (
          <p className="editor-error" role="alert">
            {error}
          </p>
        )}
        <footer>
          <span>
            {suggestion
              ? "The suggested correction is filled in. Compare it with the print before saving."
              : changed
                ? "Squares you changed are outlined."
                : diagram.uncertain?.length
                  ? "Squares outlined in amber were hard to read."
                  : "Compare each marker with the print beneath it."}
          </span>
          <button type="button" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button
            type="button"
            className="primary"
            disabled={busy}
            onClick={() => send("PUT")}
          >
            {busy ? "Saving…" : "Save position"}
          </button>
        </footer>
      </div>
    </div>
  );
}
