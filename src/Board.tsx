import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from "react";
import { Chess, type Color, type PieceSymbol, type Square } from "chess.js";
import "./board.css";

export type Diagram = {
  id: string;
  rect: [number, number, number, number];
  fen: string;
  orientation?: "white" | "black";
  confidence?: number;
  originalUrl: string;
  backgroundUrl: string;
  sprites: Record<string, string>;
  /** Rows as printed, top first, "1" for an empty square. */
  rows?: string[];
  /** Squares whose reading should be checked against the page. */
  uncertain?: string[];
  unread?: boolean;
  corrected?: boolean;
  recognizedFen?: string;
};

export type PathMove = { uci: string; san: string; fen: string };

export type BoardStatus = {
  id: string;
  turn: Color;
  moves: string[];
  canUndo: boolean;
  selected: string | null;
  message: string;
  fen: string;
  startFen: string;
  path: string[];
};

export type BoardHandle = {
  undo: () => void;
  reset: () => void;
  setTurn: (color: Color) => void;
  getFen: () => string;
  playUci: (uci: string, byReader?: boolean) => boolean;
  loadFen: (fen: string) => boolean;
  /** Moves played since the position was last set, oldest first. */
  getPath: () => PathMove[];
  /** The position those moves began from. */
  getStartFen: () => string;
};

type BoardProps = {
  diagram: Diagram;
  expanded?: boolean;
  onStatus?: (status: BoardStatus) => void;
  onActive?: () => void;
  /** A move the reader made by hand, with the line and the position it began from. */
  onUserMove?: (path: PathMove[], startFen: string) => void;
};

type Drag = {
  from: Square;
  x: number;
  y: number;
  moved: boolean;
  startX: number;
  startY: number;
  pointerId: number;
};
type Promotion = { from: Square; to: Square };
const names: Record<PieceSymbol, string> = {
  k: "king",
  q: "queen",
  r: "rook",
  b: "bishop",
  n: "knight",
  p: "pawn",
};
const glyphs: Record<string, string> = {
  wK: "♔",
  wQ: "♕",
  wR: "♖",
  wB: "♗",
  wN: "♘",
  wP: "♙",
  bK: "♚",
  bQ: "♛",
  bR: "♜",
  bB: "♝",
  bN: "♞",
  bP: "♟",
};
const keyFor = (piece: { color: Color; type: PieceSymbol }) =>
  piece.color + piece.type.toUpperCase();

/** An artwork-only playing surface. Toolbars live outside the printed page. */
export const Board = forwardRef<BoardHandle, BoardProps>(function Board(
  { diagram, expanded, onStatus, onActive, onUserMove },
  ref,
) {
  const game = useMemo(() => {
    // A diagram that could not be read is shown, but not played, until set.
    if (diagram.unread) return null;
    try {
      return new Chess(diagram.fen);
    } catch {
      return null;
    }
  }, [diagram.id, diagram.fen, diagram.unread]);
  const root = useRef<HTMLDivElement>(null);
  const squareRefs = useRef(new Map<Square, HTMLButtonElement>());
  const statusCallback = useRef(onStatus);
  statusCallback.current = onStatus;
  const userMoveCallback = useRef(onUserMove);
  userMoveCallback.current = onUserMove;
  const startFen = useRef(diagram.fen);
  const path = (): PathMove[] =>
    game
      ? game
          .history({ verbose: true })
          .map((move) => ({ uci: move.lan, san: move.san, fen: move.after }))
      : [];
  const dragRef = useRef<Drag | null>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  const [selected, setSelected] = useState<Square | null>(null);
  const [focusSquare, setFocusSquare] = useState<Square>("a1");
  const [revision, setRevision] = useState(0);
  const [promotion, setPromotion] = useState<Promotion | null>(null);
  const [message, setMessage] = useState("");
  const blackBottom = diagram.orientation === "black";
  const squares = useMemo(
    () =>
      Array.from({ length: 64 }, (_, i) => {
        const col = i % 8,
          row = Math.floor(i / 8);
        return (String.fromCharCode(97 + (blackBottom ? 7 - col : col)) +
          (blackBottom ? row + 1 : 8 - row)) as Square;
      }),
    [blackBottom],
  );
  const legal =
    game && selected
      ? game.moves({ square: selected, verbose: true }).map((move) => move.to)
      : [];
  const reconstructed =
    !!game &&
    (game.history().length > 0 ||
      game.fen().split(" ")[0] !== diagram.fen.split(" ")[0] ||
      !!drag?.moved);

  useEffect(() => {
    startFen.current = diagram.fen;
    setSelected(null);
    setDrag(null);
    dragRef.current = null;
    setPromotion(null);
    setMessage("");
  }, [diagram.id, diagram.fen]);

  useEffect(() => {
    if (!game) return;
    const stateMessage = game.isCheckmate()
      ? "Checkmate."
      : game.isStalemate()
        ? "Stalemate."
        : game.isCheck()
          ? "Check."
          : "";
    statusCallback.current?.({
      id: diagram.id,
      turn: game.turn(),
      moves: game.history(),
      canUndo: game.history().length > 0,
      selected,
      message: message || stateMessage,
      fen: game.fen(),
      startFen: startFen.current,
      path: path().map((move) => move.uci),
    });
  }, [game, diagram.id, revision, selected, message]);

  useImperativeHandle(
    ref,
    () => ({
      undo() {
        if (!game) return;
        game.undo();
        setSelected(null);
        setPromotion(null);
        setMessage("");
        setRevision((n) => n + 1);
      },
      reset() {
        if (!game) return;
        game.load(diagram.fen);
        startFen.current = diagram.fen;
        setSelected(null);
        setPromotion(null);
        setDrag(null);
        dragRef.current = null;
        setMessage("");
        setRevision((n) => n + 1);
      },
      setTurn(color) {
        if (!game) return;
        const fields = game.fen().split(" ");
        fields[1] = color;
        fields[3] = "-";
        game.load(fields.join(" "));
        startFen.current = game.fen();
        setSelected(null);
        setPromotion(null);
        setMessage(`${color === "w" ? "White" : "Black"} to move.`);
        setRevision((n) => n + 1);
      },
      getFen() {
        return game?.fen() ?? diagram.fen;
      },
      playUci(uci, byReader = false) {
        if (!/^[a-h][1-8][a-h][1-8][qrbn]?$/.test(uci)) {
          setMessage("This move could not be read.");
          return false;
        }
        return play(
          uci.slice(0, 2) as Square,
          uci.slice(2, 4) as Square,
          uci[4] as PieceSymbol | undefined,
          byReader,
        );
      },
      getPath: path,
      getStartFen: () => startFen.current,
      loadFen(fen) {
        if (!game) return false;
        try {
          const preview = new Chess(fen);
          const missing = preview
            .board()
            .flat()
            .find((piece) => piece && !diagram.sprites[keyFor(piece)]);
          if (missing) {
            setMessage(
              `Matching book artwork for the ${missing.color === "w" ? "white" : "black"} ${names[missing.type]} is unavailable.`,
            );
            return false;
          }
          game.load(preview.fen());
          startFen.current = game.fen();
          setSelected(null);
          setPromotion(null);
          setDrag(null);
          dragRef.current = null;
          setMessage("");
          setRevision((n) => n + 1);
          return true;
        } catch {
          setMessage(
            "This position could not be loaded. Check the piece placement and side to move.",
          );
          return false;
        }
      },
    }),
    [game, diagram.fen, diagram.sprites],
  );

  function play(
    from: Square,
    to: Square,
    promote?: PieceSymbol,
    byReader = true,
  ) {
    if (!game || from === to) return false;
    const candidates = game
      .moves({ square: from, verbose: true })
      .filter((move) => move.to === to);
    if (!candidates.length) {
      setMessage("That move is not legal.");
      return false;
    }
    if (!promote && candidates.some((move) => move.promotion)) {
      setPromotion({ from, to });
      return true;
    }
    try {
      const preview = new Chess(game.fen());
      preview.move({ from, to, ...(promote ? { promotion: promote } : {}) });
      const missing = preview
        .board()
        .flat()
        .find((piece) => piece && !diagram.sprites[keyFor(piece)]);
      if (missing) {
        setMessage(
          `Matching book artwork for the ${missing.color === "w" ? "white" : "black"} ${names[missing.type]} is unavailable. The original diagram has been kept.`,
        );
        return false;
      }
      game.move({ from, to, ...(promote ? { promotion: promote } : {}) });
      if (byReader) userMoveCallback.current?.(path(), startFen.current);
      if (promotion)
        requestAnimationFrame(() => squareRefs.current.get(to)?.focus());
      setSelected(null);
      setPromotion(null);
      setMessage("");
      setRevision((n) => n + 1);
      return true;
    } catch {
      setMessage("That move is not legal.");
      return false;
    }
  }

  function choose(square: Square) {
    if (!game || promotion) return;
    onActive?.();
    const piece = game.get(square);
    if (selected && selected !== square && play(selected, square)) return;
    if (piece?.color === game.turn()) {
      setSelected(selected === square ? null : square);
      setMessage("");
    } else if (!selected)
      setMessage(`${game.turn() === "w" ? "White" : "Black"} to move.`);
  }

  function squareAt(clientX: number, clientY: number): Square | null {
    const box = root.current?.getBoundingClientRect();
    if (
      !box ||
      clientX < box.left ||
      clientY < box.top ||
      clientX >= box.right ||
      clientY >= box.bottom
    )
      return null;
    return squares[
      Math.floor(((clientY - box.top) / box.height) * 8) * 8 +
        Math.floor(((clientX - box.left) / box.width) * 8)
    ];
  }

  function pointerDown(
    event: React.PointerEvent<HTMLButtonElement>,
    square: Square,
  ) {
    if (!game || promotion || event.button !== 0) return;
    onActive?.();
    const piece = game.get(square);
    if (piece?.color !== game.turn()) return;
    const missing = game
      .board()
      .flat()
      .find((current) => current && !diagram.sprites[keyFor(current)]);
    if (missing) {
      setMessage(
        `Matching book artwork for the ${missing.color === "w" ? "white" : "black"} ${names[missing.type]} is unavailable. The original diagram has been kept.`,
      );
      return;
    }
    const next = {
      from: square,
      x: event.clientX,
      y: event.clientY,
      startX: event.clientX,
      startY: event.clientY,
      moved: false,
      pointerId: event.pointerId,
    };
    dragRef.current = next;
    setDrag(next);
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function pointerMove(event: React.PointerEvent<HTMLDivElement>) {
    const active = dragRef.current;
    if (!active || event.pointerId !== active.pointerId) return;
    const moved =
      active.moved ||
      Math.hypot(event.clientX - active.startX, event.clientY - active.startY) >
        5;
    const next = { ...active, x: event.clientX, y: event.clientY, moved };
    dragRef.current = next;
    setDrag(next);
    if (moved) {
      event.preventDefault();
      setSelected(active.from);
    }
  }

  function pointerUp(event: React.PointerEvent<HTMLDivElement>) {
    const active = dragRef.current;
    if (active && active.pointerId !== event.pointerId) return;
    dragRef.current = null;
    setDrag(null);
    const to = squareAt(event.clientX, event.clientY);
    if (active?.moved) {
      if (!to || !play(active.from, to)) setSelected(active.from);
    } else if (to) choose(to);
  }

  function keyboard(
    event: React.KeyboardEvent<HTMLButtonElement>,
    square: Square,
  ) {
    const index = squares.indexOf(square);
    const deltas: Record<string, number> = {
      ArrowLeft: -1,
      ArrowRight: 1,
      ArrowUp: -8,
      ArrowDown: 8,
    };
    if (event.key in deltas) {
      event.preventDefault();
      const delta = deltas[event.key];
      const next = index + delta;
      if (
        next >= 0 &&
        next < 64 &&
        (Math.abs(delta) === 8 ||
          Math.floor(next / 8) === Math.floor(index / 8))
      ) {
        setFocusSquare(squares[next]);
        squareRefs.current.get(squares[next])?.focus();
      }
    } else if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      choose(square);
    } else if (event.key === "Escape") {
      setSelected(null);
      setPromotion(null);
    }
  }

  function artwork(piece: { color: Color; type: PieceSymbol }, ghost = false) {
    const key = keyFor(piece),
      url = diagram.sprites[key];
    return url ? (
      <img className="chessleaf-piece" src={url} alt="" draggable={false} />
    ) : (
      <span
        className={`chessleaf-fallback ${piece.color === "w" ? "is-white" : ""}`}
        title="Matching artwork is unavailable for this piece"
      >
        {glyphs[key]}
        {!ghost && (
          <span className="chessleaf-sr">
            Matching book artwork unavailable.
          </span>
        )}
      </span>
    );
  }

  const box = root.current?.getBoundingClientRect();
  const draggedPiece = game && drag ? game.get(drag.from) : null;
  return (
    <div
      className={`chessleaf-board ${expanded ? "is-expanded" : ""} ${selected ? "has-selection" : ""}`}
      ref={root}
      onPointerMove={pointerMove}
      onPointerUp={pointerUp}
      onPointerCancel={() => {
        dragRef.current = null;
        setDrag(null);
      }}
      role="group"
      aria-label="Playable book diagram"
    >
      <img
        className="chessleaf-board-image"
        src={reconstructed ? diagram.backgroundUrl : diagram.originalUrl}
        alt=""
        draggable={false}
      />
      {!game && (
        <div className="chessleaf-board-error">
          This position needs correction before it can be played.
        </div>
      )}
      {game && (
        <div
          className="chessleaf-square-grid"
          role="grid"
          aria-label={`Chessboard. ${game.turn() === "w" ? "White" : "Black"} to move. Use arrow keys and Enter to move pieces.`}
        >
          {Array.from({ length: 8 }, (_, row) => (
            <div className="chessleaf-grid-row" role="row" key={row}>
              {squares.slice(row * 8, row * 8 + 8).map((square) => {
                const piece = game.get(square),
                  chosen = selected === square,
                  canMove = piece?.color === game.turn();
                const isDragged = drag?.moved && drag.from === square;
                return (
                  <button
                    key={square}
                    ref={(node) => {
                      if (node) squareRefs.current.set(square, node);
                      else squareRefs.current.delete(square);
                    }}
                    className={`chessleaf-square ${chosen ? "is-selected" : ""} ${legal.includes(square) ? "is-legal" : ""} ${canMove ? "is-movable" : ""}`}
                    type="button"
                    role="gridcell"
                    aria-label={`${square}${piece ? ` ${piece.color === "w" ? "white" : "black"} ${names[piece.type]}` : " empty"}`}
                    aria-selected={chosen}
                    tabIndex={focusSquare === square ? 0 : -1}
                    onFocus={() => setFocusSquare(square)}
                    onPointerDown={(event) => pointerDown(event, square)}
                    onKeyDown={(event) => keyboard(event, square)}
                    onClick={(event) => {
                      if (event.detail === 0) choose(square);
                    }}
                  >
                    {reconstructed && piece && !isDragged && artwork(piece)}
                    {legal.includes(square) && (
                      <span
                        className={`chessleaf-legal-mark ${piece ? "is-capture" : ""}`}
                      />
                    )}
                  </button>
                );
              })}
            </div>
          ))}
        </div>
      )}
      {drag?.moved && draggedPiece && box && (
        <div
          className="chessleaf-drag-piece"
          style={{
            width: box.width / 8,
            height: box.height / 8,
            left: drag.x - box.left - box.width / 16,
            top: drag.y - box.top - box.height / 16,
          }}
          aria-hidden="true"
        >
          {artwork(draggedPiece, true)}
        </div>
      )}
      {promotion && game && (
        <div
          className="chessleaf-promotion-scrim"
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              event.preventDefault();
              setPromotion(null);
              squareRefs.current.get(promotion.from)?.focus();
            }
            if (event.key === "Tab") {
              const buttons = Array.from(
                event.currentTarget.querySelectorAll<HTMLButtonElement>(
                  "button:not([disabled])",
                ),
              );
              if (event.shiftKey && document.activeElement === buttons[0]) {
                event.preventDefault();
                buttons.at(-1)?.focus();
              } else if (
                !event.shiftKey &&
                document.activeElement === buttons.at(-1)
              ) {
                event.preventDefault();
                buttons[0]?.focus();
              }
            }
          }}
        >
          <div
            className="chessleaf-promotion"
            role="dialog"
            aria-label="Choose a promotion piece"
            aria-modal="true"
          >
            <span>Promote to</span>
            <div>
              {(["q", "r", "b", "n"] as PieceSymbol[]).map((type) => (
                <button
                  key={type}
                  type="button"
                  onClick={() => play(promotion.from, promotion.to, type)}
                  disabled={
                    !diagram.sprites[keyFor({ color: game.turn(), type })]
                  }
                  title={
                    !diagram.sprites[keyFor({ color: game.turn(), type })]
                      ? "Matching book artwork is unavailable"
                      : names[type]
                  }
                  aria-label={`Promote to ${names[type]}`}
                  autoFocus={
                    type ===
                    (["q", "r", "b", "n"] as PieceSymbol[]).find(
                      (candidate) =>
                        diagram.sprites[
                          keyFor({ color: game.turn(), type: candidate })
                        ],
                    )
                  }
                >
                  {artwork({ color: game.turn(), type })}
                </button>
              ))}
            </div>
            {(["q", "r", "b", "n"] as PieceSymbol[]).some(
              (type) => !diagram.sprites[keyFor({ color: game.turn(), type })],
            ) && (
              <small>
                Some promotion pieces have no matching book artwork yet.
              </small>
            )}
            <button
              type="button"
              className="chessleaf-promotion-cancel"
              onClick={() => {
                setPromotion(null);
                squareRefs.current.get(promotion.from)?.focus();
              }}
            >
              Cancel
            </button>
          </div>
        </div>
      )}
      <span className="chessleaf-sr" role="status">
        {message}
      </span>
    </div>
  );
});

export default Board;
