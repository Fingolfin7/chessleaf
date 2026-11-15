import { useRef, useState } from "react";
export type SourceRect = [number, number, number, number];
export type LineMove = {
  token: string;
  san: string;
  uci: string;
  fen: string;
  /** Where the move is printed in the transcript, and the text that shows it. */
  offset?: number;
  quote?: string;
  /** A variation start chosen by the reader or suggested by the review. */
  placement?: "suggested" | "chosen";
  /** Whether the book's own text confirms the move. */
  printCheck?: "agrees" | "check";
  variations?: { startFen: string; moves: LineMove[]; branch?: string }[];
};
export type BranchStart = {
  key: string;
  label: string;
  agrees: boolean | null;
  current: boolean;
};
export type Branch = {
  id: string;
  status:
    | "ok"
    | "suggested"
    | "choose"
    | "withheld"
    | "check"
    | "chosen"
    | "omitted";
  message: string;
  label: string;
  offset: number;
  starts: BranchStart[];
};
export type RepairOption = {
  kind: "square" | "colour" | "turn" | "orientation";
  moves: number;
  message: string;
  square: string | null;
  rows: string[];
  orientation: "white" | "black";
  turn: "w" | "b";
};
export type Repair = {
  status: "suggest" | "tie";
  verified: number;
  total: number;
  options: RepairOption[];
};
export type LineError = {
  code: string;
  message: string;
  token?: string;
  quote?: string;
  offset: number;
};
export type InterpretedLine = {
  startFen: string;
  moves: LineMove[];
  errors: unknown[];
  branches?: Branch[];
  repair?: Repair;
  crossCheck?: { source: "book"; checked: number; agrees: number };
  transcript?: string;
  source?: "local" | "api" | "codex";
  textSource?: "book" | "recognised" | "typed" | "image";
  warnings?: string[];
  draftId?: string;
  linkDraft?: { draftId?: string; id?: string };
};
export type SourceLink = {
  id: string;
  diagramId: string;
  boardPage: number;
  sourcePage: number;
  rects: SourceRect[];
  text: string;
  tree: InterpretedLine;
  createdAt?: string;
  reviewReason?: "unmatched" | "position_changed" | null;
};
type Props = {
  width: number;
  height: number;
  selecting: boolean;
  rects: SourceRect[];
  onAdd: (rect: SourceRect) => void;
  links: SourceLink[];
  onOpen: (link: SourceLink) => void;
  selectedLink?: string;
};
export function SourceSelection({
  width,
  height,
  selecting,
  rects,
  onAdd,
  links,
  onOpen,
  selectedLink,
}: Props) {
  const root = useRef<HTMLDivElement>(null),
    start = useRef<{ x: number; y: number; id: number } | null>(null);
  const [preview, setPreview] = useState<SourceRect | null>(null);
  function point(x: number, y: number) {
    const box = root.current!.getBoundingClientRect();
    return {
      x: Math.max(0, Math.min(width, ((x - box.left) / box.width) * width)),
      y: Math.max(0, Math.min(height, ((y - box.top) / box.height) * height)),
    };
  }
  function rectangle(x: number, y: number): SourceRect {
    const p = point(x, y),
      first = start.current!;
    const left = Math.floor(Math.min(first.x, p.x)),
      top = Math.floor(Math.min(first.y, p.y));
    return [
      left,
      top,
      Math.ceil(Math.max(first.x, p.x)) - left,
      Math.ceil(Math.max(first.y, p.y)) - top,
    ];
  }
  const style = (rect: SourceRect) => ({
    left: (rect[0] / width) * 100 + "%",
    top: (rect[1] / height) * 100 + "%",
    width: (rect[2] / width) * 100 + "%",
    height: (rect[3] / height) * 100 + "%",
  });
  return (
    <div
      ref={root}
      className={`source-overlay ${selecting ? "is-selecting" : ""}`}
      role="group"
      aria-label={
        selecting ? "Select a passage on the page" : "Linked passages"
      }
      onPointerDown={(event) => {
        if (!selecting || event.button !== 0) return;
        const p = point(event.clientX, event.clientY);
        start.current = { ...p, id: event.pointerId };
        setPreview([p.x, p.y, 0, 0]);
        event.currentTarget.setPointerCapture(event.pointerId);
        event.preventDefault();
      }}
      onPointerMove={(event) => {
        if (start.current && event.pointerId === start.current.id) {
          setPreview(rectangle(event.clientX, event.clientY));
          event.preventDefault();
        }
      }}
      onPointerUp={(event) => {
        if (!start.current || event.pointerId !== start.current.id) return;
        const rect = rectangle(event.clientX, event.clientY);
        start.current = null;
        setPreview(null);
        if (rect[2] >= 8 && rect[3] >= 8) onAdd(rect);
      }}
      onPointerCancel={() => {
        start.current = null;
        setPreview(null);
      }}
    >
      {!selecting &&
        links.flatMap((link, i) =>
          link.rects.map((rect, j) => (
            <button
              type="button"
              className={`saved-source ${selectedLink === link.id ? "is-current" : ""}`}
              key={`${link.id}:${j}`}
              style={style(rect)}
              aria-label={`Open linked passage ${i + 1}, area ${j + 1}`}
              title={link.text?.slice(0, 160) || "Open linked moves"}
              onClick={(event) => {
                event.stopPropagation();
                onOpen(link);
              }}
            >
              <span>{i + 1}</span>
            </button>
          )),
        )}
      {rects.map((rect, i) => (
        <div key={i} className="source-rectangle" style={style(rect)}>
          <span>{i + 1}</span>
        </div>
      ))}
      {preview && (
        <div className="source-rectangle is-drawing" style={style(preview)} />
      )}
    </div>
  );
}
