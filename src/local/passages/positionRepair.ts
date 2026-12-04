import type { Chess, Color, Move } from "chess.js";
import { isValid } from "../../engine/chessRules";
import { appendTo, buildTree, countMoves, MOVE_NUMBER, notationTokens, parseLocalExcerpt, readProposal, stepMove, type ProposedMove } from "./lineTree";
import { boardFromFen, ReadingError, readMove } from "./notation";

type Orientation = "black" | "white";
type Diagram = { orientation?: Orientation; uncertain?: string[]; rows?: string[] };
type SquareChange = [row: number, column: number, piece: string];
type Change = [tier: number, kind: "square" | "colour", detail: SquareChange] |
  [tier: number, kind: "turn", detail: Color] | [tier: number, kind: "orientation", detail: Orientation];
type RepairOption = {
  kind: Change[1];
  moves: number;
  message: string;
  square: string | null;
  rows: string[];
  orientation: Orientation;
  turn: Color;
};
export type Repair = { status: "suggest" | "tie"; verified: number; total: number; options: RepairOption[] };
type Step = (board: Chess) => Move | null;

const PIECES = "KQRBNPkqrbnp1";
const NAMES: Record<string, string> = { k: "king", q: "queen", r: "rook", b: "bishop", n: "knight", p: "pawn" };
const CELLS = Array.from({ length: 64 }, (_, i) => [i >> 3, i % 8] as const);
const reverse = (rows: string[]) => rows.map((row) => [...row].reverse().join("")).reverse();
const squareName = (row: number, col: number, orientation: Orientation) =>
  orientation === "white" ? "abcdefgh"[col] + (8 - row) : "hgfedcba"[col] + (row + 1);
const white = (piece: string) => piece === piece.toUpperCase();
const describe = (piece: string) => (white(piece) ? "white " : "black ") + NAMES[piece.toLowerCase()];

export function rowsOf(fen: string, orientation: Orientation): string[] {
  const rows = fen.split(" ")[0].split("/").map((row) => row.replace(/\d/g, (digit) => "1".repeat(Number(digit))));
  return orientation === "black" ? reverse(rows) : rows;
}

export function fenOf(rows: string[], orientation: Orientation, turn: Color): string {
  const board = orientation === "white" ? rows : reverse(rows);
  return board.map((row) => row.replace(/1+/g, (digits) => String(digits.length))).join("/") + " " + turn + " - - 0 1";
}

class Passage {
  constructor(public mainline: Step[], public score: (fen: string) => number, public total: number) {}
  reach(fen: string): number {
    const board = boardFromFen(fen);
    for (const [i, step] of this.mainline.entries()) {
      const move = step(board);
      if (!move) return i;
      board.move(move);
    }
    return this.mainline.length;
  }
}

export function modelPassage(raw: unknown) {
  const proposal = readProposal(raw);
  const byParent = new Map<string | null, ProposedMove[]>();
  for (const node of proposal.nodes) appendTo(byParent, node.parentId, node);
  const mainline: Step[] = [];
  const seen = new Set<string>();
  let parent: string | null = null;
  while (mainline.length < 400) {
    const options = byParent.get(parent);
    if (!options) break;
    const node: ProposedMove = options.find((item) => item.isMainline) ?? options[0];
    if (seen.has(node.id)) break;
    seen.add(node.id);
    mainline.push((board) => {
      const move = stepMove(board, node.move, node.quote);
      return typeof move === "string" ? null : move;
    });
    parent = node.id;
  }
  return new Passage(mainline, (fen) => buildTree(proposal, proposal.nodes, boardFromFen(fen)).verified.size, proposal.nodes.length);
}

export function localPassage(text: string) {
  const tokens = notationTokens(text).filter(([token]) => token !== "(" && token !== ")" && !MOVE_NUMBER.test(token));
  const mainline = tokens.filter(([, , depth]) => depth === 0).map(([token]) => (board: Chess) => {
    try {
      return readMove(board, token);
    } catch (error) {
      if (error instanceof ReadingError) return null;
      throw error;
    }
  });
  return new Passage(mainline, (fen) => countMoves(parseLocalExcerpt(text, fen).moves), tokens.length);
}

function* changes(rows: string[], orientation: Orientation, turn: Color, uncertain: string[]): Generator<Change> {
  for (const [r, c] of CELLS) {
    if (!uncertain.includes(squareName(r, c, orientation))) continue;
    for (const piece of PIECES) if (piece !== rows[r][c]) yield [1, "square", [r, c, piece]];
  }
  for (const [r, c] of CELLS) {
    const piece = rows[r][c];
    if (piece !== "1") yield [2, "colour", [r, c, white(piece) ? piece.toLowerCase() : piece.toUpperCase()]];
  }
  yield [3, "turn", turn === "w" ? "b" : "w"];
  yield [3, "orientation", orientation === "white" ? "black" : "white"];
  for (const [r, c] of CELLS) {
    for (const piece of PIECES) if (piece !== rows[r][c]) yield [4, "square", [r, c, piece]];
  }
}

function describeChange(change: Change, rows: string[], orientation: Orientation): [string, string | null] {
  const [, kind, detail] = change;
  if (kind === "turn") return ["This passage plays if " + (detail === "b" ? "Black" : "White") + " moves first.", null];
  if (kind === "orientation") return ["This passage plays if the diagram has " + (detail === "black" ? "Black" : "White") + " at the bottom.", null];
  const [row, col, piece] = detail;
  const square = squareName(row, col, orientation);
  const was = rows[row][col];
  if (kind === "colour") return [
    "This passage plays if the " + NAMES[was.toLowerCase()] + " on " + square + " is " +
      (white(piece) ? "White’s, not Black’s." : "Black’s, not White’s."), square,
  ];
  if (was === "1") return ["This passage plays if there is a " + describe(piece) + " on " + square + "; it was read as empty.", square];
  if (piece === "1") return ["This passage plays if " + square + " is empty; it was read as a " + describe(was) + ".", square];
  return ["This passage plays if the piece on " + square + " is a " + describe(piece) + ", not a " + describe(was) + ".", square];
}

export function suggestRepairs(fen: string, diagram: Diagram, passage: Passage, budget = 3): Repair | null {
  const start = boardFromFen(fen);
  const turn = start.turn();
  const orientation = diagram.orientation || "white";
  const placement = start.fen().split(" ")[0];
  const printed = diagram.rows;
  const rows = printed?.length === 8 && fenOf(printed, orientation, turn).split(" ")[0] === placement ? printed : rowsOf(fen, orientation);
  const reach = passage.reach(start.fen());
  if (!passage.mainline.length || reach >= passage.mainline.length) return null;
  const baseline = passage.score(start.fen());
  const deadline = performance.now() + budget * 1000;
  const found = new Map<string, RepairOption & { tier: number }>();
  let completeTier = Infinity;
  for (const change of changes(rows, orientation, turn, diagram.uncertain ?? [])) {
    const [tier, kind, detail] = change;
    if ((tier === 4 && tier > completeTier) || performance.now() > deadline) break;
    let newRows = rows, newOrientation = orientation, newTurn = turn;
    if (kind === "turn") newTurn = detail;
    else if (kind === "orientation") newOrientation = detail;
    else {
      const [r, c, piece] = detail;
      newRows = [...rows];
      newRows[r] = rows[r].slice(0, c) + piece + rows[r].slice(c + 1);
    }
    const candidate = fenOf(newRows, newOrientation, newTurn);
    if (found.has(candidate) || !isValid(candidate) || passage.reach(candidate) <= reach) continue;
    const moves = passage.score(candidate);
    const [message, square] = describeChange(change, rows, orientation);
    found.set(candidate, { kind, tier, moves, message, square, rows: newRows, orientation: newOrientation, turn: newTurn });
    if (moves >= passage.total) completeTier = Math.min(tier, completeTier);
  }
  const best = Math.max(...[...found.values()].map(({ moves }) => moves));
  if (best - baseline < Math.max(2, Math.ceil(passage.total * 0.2)) || best * 2 < passage.total) return null;
  const leaders = [...found.values()].filter(({ moves }) => moves === best);
  const firstTier = Math.min(...leaders.map(({ tier }) => tier));
  const options = leaders.filter(({ tier }) => tier === firstTier);
  return { status: options.length === 1 ? "suggest" : "tie", verified: baseline,
    total: passage.total, options: options.slice(0, 4).map(({ tier: _, ...option }) => option) };
}
