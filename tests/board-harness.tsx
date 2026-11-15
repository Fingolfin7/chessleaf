import React, { useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  Board,
  type BoardHandle,
  type BoardStatus,
  type Diagram,
} from "../src/Board";
import { useEngine } from "../src/useEngine";
import { EnginePanel, EvaluationBar } from "../src/EnginePanel";
import { addPath, type AnalysisTree } from "../src/analysis";

const image = (fill: string, text = "") =>
  "data:image/svg+xml," +
  encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" width="80" height="80"><rect width="80" height="80" fill="${fill}"/><text x="40" y="48" text-anchor="middle" font-size="24">${text}</text></svg>`,
  );
const allSprites = Object.fromEntries(
  ["wK", "bK", "wP", "bP", "wQ", "wR", "wB", "wN", "bQ", "bR", "bB", "bN"].map(
    (key) => [key, image("transparent", key)],
  ),
);
const standardFen = "4k3/8/8/8/8/3p4/4P3/4K3 w - - 0 1";
function Harness() {
  const params = new URLSearchParams(location.search);
  const ref = useRef<BoardHandle>(null);
  const [status, setStatus] = useState<BoardStatus>();
  const [inputFen, setInputFen] = useState(params.get("fen") ?? standardFen);
  const [selected, setSelected] = useState(true);
  const [expanded, setExpanded] = useState(false);
  const [analysis, setAnalysis] = useState<AnalysisTree>({
    rootFen: inputFen,
    nodes: [],
    current: null,
  });
  const [diagram, setDiagram] = useState<Diagram>({
    id: "test",
    rect: [0, 0, 400, 400],
    fen: params.get("fen") ?? standardFen,
    originalUrl: image("#e6e9ed", "Original printed diagram"),
    backgroundUrl: image("#f6f7f9"),
    sprites: allSprites,
  });
  const engine = useEngine(
    selected ? (status?.id === diagram.id ? status.fen : diagram.fen) : null,
    selected ? diagram.id : null,
    {
      depth: Number(params.get("depth") ?? 12),
      movetime: Number(params.get("movetime") ?? 600),
      debounce: 35,
    },
  );
  return (
    <main
      style={{ maxWidth: 400, margin: "20px auto", fontFamily: "sans-serif" }}
    >
      <div
        style={{
          position: "relative",
          width: "min(88vw,400px)",
          aspectRatio: 1,
        }}
      >
        <Board
          diagram={diagram}
          ref={ref}
          onStatus={setStatus}
          onUserMove={(path, startFen) =>
            setAnalysis((tree) =>
              addPath(
                tree.rootFen === startFen
                  ? tree
                  : { rootFen: startFen, nodes: [], current: null },
                path,
              ),
            )
          }
        />
        {expanded && (
          <EvaluationBar engine={engine} orientation={diagram.orientation} />
        )}
      </div>
      {selected && (
        <EnginePanel
          engine={engine}
          onPlay={(uci, fen) => {
            if (ref.current?.getFen() === fen) ref.current.playUci(uci, true);
          }}
        />
      )}
      <label>
        Engine test position
        <input
          aria-label="Engine test position"
          value={inputFen}
          onChange={(event) => setInputFen(event.target.value)}
        />
      </label>
      <button
        onClick={() => {
          setStatus(undefined);
          setDiagram({ ...diagram, fen: inputFen });
        }}
      >
        Use engine position
      </button>
      <button onClick={() => setSelected(!selected)}>
        {selected ? "Deselect diagram" : "Select diagram"}
      </button>
      <button onClick={() => setExpanded(!expanded)}>
        {expanded ? "Shrink" : "Enlarge"}
      </button>
      <output aria-label="Saved reader analysis">
        {JSON.stringify(analysis)}
      </output>
      <button onClick={() => ref.current?.undo()}>Undo</button>
      <button onClick={() => ref.current?.reset()}>Reset</button>
      <button onClick={() => ref.current?.setTurn("b")}>Black to move</button>
      <button onClick={() => ref.current?.playUci("e2e4")}>Play UCI</button>
      <button
        onClick={() =>
          setDiagram({
            ...diagram,
            id: "promotion",
            fen: "4k3/P7/8/8/8/8/8/4K3 w - - 0 1",
          })
        }
      >
        Promotion position
      </button>
      <button
        onClick={() =>
          setDiagram({
            ...diagram,
            id: "missing",
            sprites: { ...allSprites, wK: "" },
          })
        }
      >
        Missing artwork
      </button>
      <button
        onClick={() =>
          ref.current?.loadFen("4k3/8/8/8/4P3/3p4/8/4K3 b - - 0 1")
        }
      >
        Load position
      </button>
      <button onClick={() => ref.current?.loadFen("invalid")}>
        Load invalid position
      </button>
      <button
        onClick={() =>
          setDiagram({
            ...diagram,
            orientation: diagram.orientation === "black" ? "white" : "black",
          })
        }
      >
        Flip
      </button>
      <button
        onClick={() =>
          setDiagram({
            ...diagram,
            id: "castle",
            fen: "4k3/8/8/8/8/8/8/4K2R w K - 0 1",
          })
        }
      >
        Castling position
      </button>
      <button
        onClick={() =>
          setDiagram({
            ...diagram,
            id: "en-passant",
            fen: "4k3/8/8/3pP3/8/8/8/4K3 w - d6 0 2",
          })
        }
      >
        En passant position
      </button>
      <output aria-label="Board status">{JSON.stringify(status)}</output>
    </main>
  );
}
createRoot(document.getElementById("root")!).render(<Harness />);
