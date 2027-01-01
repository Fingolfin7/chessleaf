import { useEffect, useMemo, useState } from "react";
import type { PieceProgress } from "./local/library";
import { localPieceSearch } from "./local";
import { Icon } from "./Icon";
import "./pieceSearch.css";

const COLOURS: Record<string, string> = { w: "white", b: "black" };
const NAMES: Record<string, string> = {
  K: "king",
  Q: "queen",
  R: "rook",
  B: "bishop",
  N: "knight",
  P: "pawn",
};

/** Cut the book's whole piece set while the reader reads. */
export function usePieceSearch(bookId: string | undefined, start: number) {
  const [progress, setProgress] = useState<PieceProgress | null>(null);
  useEffect(() => {
    setProgress(null);
    if (!bookId) return;
    const controller = new AbortController();
    void localPieceSearch(bookId, start, setProgress, controller.signal);
    return () => controller.abort();
    // It begins where the book was opened; turning pages does not restart it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bookId]);
  const count = Object.keys(progress?.sprites ?? {}).length;
  // Pieces never lose their cutout, so a new object means a new piece.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const sprites = useMemo(() => progress?.sprites ?? {}, [bookId, count]);
  return { progress, sprites };
}

function outcome({ state, missing }: PieceProgress) {
  if (state === "complete") return "All the book’s pieces are ready.";
  if (missing.length === 12)
    return "No readable diagrams were found in this book.";
  if (!missing.length) return "All the book’s pieces are ready.";
  const names = missing.map((key) => `${COLOURS[key[0]]} ${NAMES[key[1]]}`);
  const list =
    names.length > 1
      ? `${names.slice(0, -1).join(", ")} or ${names[names.length - 1]}`
      : names[0];
  return `The whole book was read without finding a ${list}. Moves that need one can’t be shown.`;
}

/** What the search for the book's pieces is doing. Closing it lets the search go on. */
export function PieceSearchNotice({
  progress,
}: {
  progress: PieceProgress | null;
}) {
  const [closed, setClosed] = useState(false);
  const state = progress?.state;
  useEffect(() => {
    if (state !== "complete") return;
    const timer = setTimeout(() => setClosed(true), 4000);
    return () => clearTimeout(timer);
  }, [state]);
  if (!progress || closed || state === "stopped") return null;
  const { found, checked, total } = progress;
  const reading = state === "reading";
  // It ends with the last piece or the last page, whichever comes first.
  const share = reading ? Math.max(found.length / 12, checked / total) : 1;
  return (
    <section className="piece-search" aria-label="Book pieces">
      <div className="piece-search-text">
        <strong>
          {reading ? "Collecting this book’s pieces" : outcome(progress)}
        </strong>
        {reading && (
          <span>
            {found.length} of 12 pieces · {checked} of {total} pages
          </span>
        )}
      </div>
      <button
        type="button"
        className="icon-button"
        aria-label="Hide"
        title={reading ? "Hide (it carries on)" : "Hide"}
        onClick={() => setClosed(true)}
      >
        <Icon name="close" size={16} />
      </button>
      {reading && (
        <div
          className="piece-search-bar"
          role="progressbar"
          aria-label="Collecting this book’s pieces"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(share * 100)}
          aria-valuetext={`${found.length} of 12 pieces, ${checked} of ${total} pages checked`}
        >
          <span style={{ width: `${share * 100}%` }} />
        </div>
      )}
    </section>
  );
}
