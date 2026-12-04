import { Chess, DEFAULT_POSITION, type Color, type Move, type Square } from "chess.js";

export type StartOption = { key: string; label: string; agrees: boolean | null; current: boolean };
export type Placement = "chosen" | "suggested";
export type Variation = {
  startFen: string;
  moves: ReadMove[];
  id?: string;
  branch?: string;
  placement?: Placement;
  startCheck?: boolean;
  starts?: StartOption[];
};
export type ReadMove = {
  token: string;
  offset: number;
  san: string;
  uci: string;
  fen: string;
  variations: Variation[];
  quote?: string;
  nodeId?: string;
  placement?: Placement;
  printCheck?: "agrees" | "check";
};
export type ReadingIssue = {
  code: string;
  message: string;
  token: string;
  offset: number;
  candidates?: string[];
  quote?: string;
  nodeId?: string;
};
export type Reading = {
  startFen: string;
  moves: ReadMove[];
  errors: ReadingIssue[];
  numbering?: number | null;
  omitted?: { id: string; offset: number; token: string; starts?: StartOption[] }[];
};
export type NumberHint = [number, boolean];
export type History = [string, string][];
export type Starts = ReadonlyMap<number, number | null>;

const FIGURINES = Object.fromEntries([...("♔♕♖♗♘♙♚♛♜♝♞♟–—−×✕")].map((symbol, i) => [symbol, "KQRBNPKQRBNP---xx"[i]]));
const FILES: Record<string, string> = { QR: "a", QN: "b", QB: "c", Q: "d", K: "e", KB: "f", KN: "g", KR: "h", R: "ah", N: "bg", B: "cf" };
const SQUARE = "(?:QR|QN|QB|KB|KN|KR|Q|K|R|N|B)[1-8]";
const DESCRIPTIVE = new RegExp("^([PNBRQK])(?:/(" + SQUARE + "))?([-x])(" + SQUARE + "|[PNBRQK])(?:=([NBRQ]))?$", "i");
const ASSESSMENT = "(?:\\+/?[-–—−]|[-–—−]/?\\+|\\+/?=|=/?\\+|[±∓⩲⩱∞=])";
const ASSESSMENT_SUFFIX = new RegExp("(?<=[1-8O!?+#])" + ASSESSMENT + "+$");
const SKIP = new RegExp("^(?:\\d+(?:\\.(?:\\.\\.)?|…)?|\\.\\.\\.|…|[!?]+|" + ASSESSMENT + "+|e\\.?p\\.?)$", "i");
const TOKEN = /\{[^}]*\}|;[^\n]*|\(|\)|\d+(?:\.(?:\.\.)?|…)|\.\.\.|…|1\/2-1\/2|½-½|1-0|0-1|\*|\$\d+|[^\s(){}]+/g;
const RESULTS = new Set(["1-0", "0-1", "1/2-1/2", "½-½", "*"]);
const SAN = /^([NBKRQ])?([a-h])?([1-8])?[-x]?([a-h][1-8])(=?[nbrqkNBRQK])?$/;
const SAN_SHAPED = /^[KQRBN]?[a-h]?[1-8]?x?[a-h][1-8](?:=[QRBN])?$|^O-O(?:-O)?$/;
const UCI = /^[a-h][1-8][a-h][1-8][qrbn]?$/;
const comments = (text: string) => /^[{;$]/.test(text);
const translate = (text: string) => text.replace(/[♔♕♖♗♘♙♚♛♜♝♞♟–—−×✕]/g, (symbol) => FIGURINES[symbol]);

export function tokensOf(text: string) {
  return Array.from(text.matchAll(TOKEN), (match) => ({ text: match[0], offset: match.index }));
}

export class ReadingError extends Error {
  constructor(public readonly code: string, message: string, public readonly candidates: string[] = []) {
    super(message);
  }
}

// A diagram can be syntactically valid even if no legal game reaches it. The
// standalone parser accepts those FENs, like python-chess. Linking checks validity.
export function boardFromFen(fen: string): Chess {
  const quote = "'" + fen.replaceAll("'", "\\'") + "'";
  const fields = fen.trim().split(/\s+/);
  const [placement, turn = "w", castling = "-", ep = "-", half = "0", full = "1"] = fields;
  if (!placement) throw new Error("empty fen");
  if (fields.length > 6) throw new Error("fen string has more parts than expected: " + quote);
  if (!/^[wb]$/.test(turn)) throw new Error("expected 'w' or 'b' for turn part of fen: " + quote);
  if (!/^(?:-|[KQABCDEFGH]{0,2}[kqabcdefgh]{0,2})$/.test(castling)) throw new Error("invalid castling part in fen: " + quote);
  if (!/^(?:-|[a-h][1-8])$/.test(ep)) throw new Error("invalid en passant part in fen: " + quote);
  for (const [part, label] of [[half, "half-move clock"], [full, "fullmove number"]]) {
    if (!/^[+-]?\d+$/.test(part)) throw new Error("invalid " + label + " in fen: " + quote);
    if (Number(part) < 0) throw new Error(label + " cannot be negative: " + quote);
  }
  const rows = placement.split("/");
  if (rows.length !== 8) throw new Error("expected 8 rows in position part of fen: " + quote);
  for (const row of rows) {
    if (/[1-8]{2}/.test(row)) throw new Error("two subsequent digits in position part of fen: " + quote);
    if (/[^1-8pnbrqkPNBRQK~]/.test(row) || /(^|[^pnbrqkPNBRQK])~/.test(row)) {
      throw new Error("invalid character in position part of fen: " + quote);
    }
    if (row.replaceAll("~", "").replace(/[1-8]/g, (digit) => " ".repeat(Number(digit))).length !== 8) {
      throw new Error("expected 8 columns per row in position part of fen: " + quote);
    }
  }
  const clean = placement.replaceAll("~", "");
  // Standard castling moves require both the king and a rook on their home squares.
  const white = rows[7].replace(/[1-8]/g, (digit) => " ".repeat(Number(digit)));
  const black = rows[0].replace(/[1-8]/g, (digit) => " ".repeat(Number(digit)));
  const rights = [
    white[4] === "K" && white[7] === "R" && /[KH]/.test(castling) && "K",
    white[4] === "K" && white[0] === "R" && /[QA]/.test(castling) && "Q",
    black[4] === "k" && black[7] === "r" && /[kh]/.test(castling) && "k",
    black[4] === "k" && black[0] === "r" && /[qa]/.test(castling) && "q",
  ].filter(Boolean).join("") || "-";
  return new Chess([clean, turn, rights, ep, Number(half), Math.max(1, Number(full))].join(" "), { skipValidation: true });
}

export function normalize(token: string): string {
  return translate(token).replaceAll("\ufe0f", "").replace(/Kt/gi, "N")
    .replaceAll("0-0-0", "O-O-O").replaceAll("0-0", "O-O")
    .replace(/^P(?=[a-h])/, "").replace(ASSESSMENT_SUFFIX, "")
    .replace(/(?:[!?]+|[+#]+|ch\.?|mate)$/i, "").replace(/[!?,]+$/, "")
    .replace(/(?:[+#]+|ch\.?|mate)$/i, "");
}

function descriptiveSquares(value: string, turn: Color): string[] {
  const rank = Number(value.at(-1));
  return [...FILES[value.slice(0, -1).toUpperCase()]].map((file) => file + (turn === "w" ? rank : 9 - rank));
}

const squareOrder = (square: string) => 8 * Number(square[1]) + square.charCodeAt(0);

export function readMove(board: Chess, raw: string): Move {
  const token = normalize(raw);
  if (["--", "Z0", "0000", "@@@@"].includes(token)) {
    throw new ReadingError("unsupported", "Null moves are not legal book moves.");
  }
  const algebraic = SAN.exec(token);
  if (algebraic || /^O-O(?:-O)?$/.test(token)) {
    // chess.js's strict SAN parser is the common case. The fallback handles
    // redundant disambiguation, long algebraic, and python-chess's ambiguity check.
    try {
      const move = board.move(token, { strict: true });
      board.undo();
      if (move.captured !== "k") return move;
    } catch {
      // Inspect legal candidates below.
    }
    if (algebraic) {
      const [, piece, file, rank, to, suffix] = algebraic;
      const promotion = suffix?.replace("=", "").toLowerCase();
      const long = Boolean(file && rank);
      const candidates = board.moves({ verbose: true, ...(long ? { square: (file + rank) as Square } : {}) })
        .filter((move) => (
          move.captured !== "k" && (piece ? move.piece === piece.toLowerCase() : long || move.piece === "p") &&
          (!file || move.from[0] === file) && (!rank || move.from[1] === rank) &&
          (piece || long || file || move.from[0] === to[0]) &&
          move.to === to && move.promotion === promotion
        ));
      if (candidates.length === 1) return candidates[0];
      if (candidates.length > 1) {
        throw new ReadingError("ambiguous", "ambiguous san: '" + token + "' in " + board.fen());
      }
    }
  }

  const match = DESCRIPTIVE.exec(token);
  if (!match) {
    const shaped = SAN_SHAPED.test(token);
    throw new ReadingError(shaped ? "illegal" : "unrecognized",
      shaped ? "No legal move matches this position." : "Unrecognized notation; select moves without surrounding prose.");
  }
  const [, piece, source, operator, targetText, promotion] = match;
  const target = targetText.toLowerCase();
  const capture = operator.toLowerCase() === "x";
  if (target.length === 1 && !capture) {
    throw new ReadingError("unrecognized", "A descriptive non-capture needs a destination square.");
  }
  const destination = target.length > 1 ? descriptiveSquares(target, board.turn()) : null;
  const origin = source ? descriptiveSquares(source, board.turn()) : null;
  const candidates = board.moves({ verbose: true }).filter((move) => (
    move.captured !== "k" && move.piece === piece.toLowerCase() && (!origin || origin.includes(move.from)) &&
    Boolean(move.captured) === capture && move.promotion === promotion?.toLowerCase() &&
    (destination ? destination.includes(move.to) : move.captured === target)
  ));
  if (candidates.length === 1) return candidates[0];
  if (!candidates.length) throw new ReadingError("illegal", "No legal move matches this descriptive reading.");
  candidates.sort((a, b) => squareOrder(b.from) - squareOrder(a.from) || squareOrder(b.to) - squareOrder(a.to));
  throw new ReadingError("ambiguous", "More than one legal move matches; supply the missing destination or origin.",
    candidates.map((move) => move.lan));
}

export function readUci(board: Chess, text: string): Move | null {
  if (!UCI.test(text)) return null;
  try {
    const move = board.move({ from: text.slice(0, 2), to: text.slice(2, 4), promotion: text[4] });
    board.undo();
    return move.lan === text && move.captured !== "k" ? move : null;
  } catch {
    return null;
  }
}

export function printedNumber(token: string, following?: string): NumberHint | null {
  const match = /^([1-9]\d{0,2})(\.\.\.|…|\.)?$/.exec(token);
  return match ? [Number(match[1]), [match[2], following].some((mark) => mark === "..." || mark === "…")] : null;
}

export const fullmove = (fen: string) => Number(fen.split(" ")[5]);
export function numberAgrees(fen: string, [number, black]: NumberHint, shift: number | null): boolean {
  return black === (fen.split(" ")[1] === "b") && (shift === null || number === fullmove(fen) + shift);
}

export function positionLabel(history: History, shift: number | null): string {
  if (!history.length) return "from the diagram";
  return "after " + history.slice(-2).map(([fen, san], i) => {
    const number = fullmove(fen) + (shift ?? 0);
    return fen.split(" ")[1] === "w" ? number + " " + san : i === 0 ? number + "…" + san : san;
  }).join(" ");
}

export function parseLine(text: string, fen = DEFAULT_POSITION, starts?: Starts, explore = false): Reading {
  let initial: Chess;
  try {
    initial = boardFromFen(fen);
  } catch (error) {
    return { startFen: fen, moves: [], errors: [{ code: "invalid_fen", message: (error as Error).message, offset: 0, token: "" }] };
  }
  const tokens = tokensOf(text);
  const errors: ReadingIssue[] = [];
  const omitted: NonNullable<Reading["omitted"]> = [];
  let shift: number | null = null;
  let trials = 0;
  let attempts = 0;

  function error(token: (typeof tokens)[number], code: string, message: string, candidates?: string[]) {
    errors.push({ code, message, token: token.text, offset: token.offset, ...(candidates?.length ? { candidates } : {}) });
  }

  function branch(index: number, board: Chess, depth = 0, history: History = []): [ReadMove[], number] {
    const moves: ReadMove[] = [];
    const befores: string[] = [];
    let failed = false;
    let skip = 0;
    let pending: NumberHint | null = null;
    while (index < tokens.length) {
      const current = tokens[index++];
      const raw = current.text;
      if (failed) {
        if (raw === "(") skip++;
        else if (raw === ")") {
          if (skip) skip--;
          else if (depth) return [moves, index];
          else error(current, "unexpected_close", "Closing parenthesis has no matching variation.");
        }
        continue;
      }
      if (comments(raw) || SKIP.test(raw)) {
        pending = printedNumber(raw, tokens[index]?.text) ?? pending;
        continue;
      }
      if (RESULTS.has(translate(raw))) {
        failed = true;
        continue;
      }
      if (raw === ")") {
        if (depth) return [moves, index];
        error(current, "unexpected_close", "Closing parenthesis has no matching variation.");
        failed = true;
        continue;
      }
      if (raw === "(") {
        pending = null;
        if (!moves.length) {
          error(current, "orphan_variation", "A variation must follow the move it replaces.");
          failed = true;
        } else if (depth >= 120) {
          error(current, "variation_depth", "This variation is too deeply nested.");
          failed = true;
          skip = 1;
        } else {
          index = variation(current, index, moves, befores, history, depth + 1);
        }
        continue;
      }
      try {
        const move = readMove(board, raw);
        if (pending && !depth && shift === null && numberAgrees(move.before, pending, null)) {
          shift = pending[0] - board.moveNumber();
        }
        pending = null;
        befores.push(move.before);
        board.move(move);
        moves.push({ token: raw, offset: current.offset, san: move.san, uci: move.lan, fen: move.after, variations: [] });
      } catch (issue) {
        if (!(issue instanceof ReadingError)) throw issue;
        error(current, issue.code, issue.message, issue.candidates);
        failed = true;
      }
    }
    if (depth) error({ text: "(", offset: text.length }, "unclosed_variation", "Variation is missing a closing parenthesis.");
    return [moves, index];
  }

  function variation(paren: (typeof tokens)[number], index: number, moves: ReadMove[], befores: string[], history: History, depth: number) {
    let first = index;
    while (first < tokens.length && comments(tokens[first].text)) first++;
    const hint = tokens[first] && printedNumber(tokens[first].text, tokens[first + 1]?.text);
    const lead = (j: number): History => [...history, ...befores.slice(0, j).map((before, i): [string, string] => [before, moves[i].san])].slice(-2);
    function attempt(j: number): [ReadMove[], number, boolean] {
      const count = errors.length;
      const [line, end] = branch(index, boardFromFen(befores[j]), depth, lead(j));
      return [line, end, errors.length === count];
    }

    const previous = moves.length - 1;
    const choice = starts?.get(paren.offset);
    const chosen = moves.findIndex((move) => move.offset === choice);
    let target = chosen >= 0 ? chosen : previous;
    let placement: Placement | undefined = chosen >= 0 ? "chosen" : undefined;
    let check = false;
    const kept = errors.length;
    const keptOmitted = omitted.length;
    let [line, end, clean] = attempt(target);
    if (choice === null) {
      errors.length = kept;
      omitted.length = keptOmitted;
    } else if (chosen < 0 && hint && !numberAgrees(befores[previous], hint, shift)) {
      if (clean) check = true;
      else {
        const numbered = befores.flatMap((before, j) => j !== previous && numberAgrees(before, hint, shift) ? [j] : []);
        if (numbered.length === 1 && attempts++ < 4096) {
          const failed = errors.splice(kept);
          const failedOmitted = omitted.splice(keptOmitted);
          const [retry, retryEnd, retryClean] = attempt(numbered[0]);
          if (retryClean) {
            target = numbered[0];
            placement = "suggested";
            line = retry;
            end = retryEnd;
          } else {
            errors.splice(kept, errors.length - kept, ...failed);
            omitted.splice(keptOmitted, omitted.length - keptOmitted, ...failedOmitted);
          }
        }
      }
    }
    const item: Variation = { startFen: befores[target], moves: line, id: "v" + paren.offset };
    if (placement) item.placement = placement;
    if (check) item.startCheck = true;
    if (explore && trials === 0) {
      item.starts = [];
      for (let j = 0; j < moves.length && attempts++ < 4096; j++) {
        const count = errors.length;
        const omittedCount = omitted.length;
        trials++;
        try {
          const [, , plays] = attempt(j);
          if (plays) item.starts.push({ key: "o" + moves[j].offset, label: positionLabel(lead(j), shift),
            agrees: hint ? numberAgrees(befores[j], hint, shift) : null, current: choice !== null && j === target });
        } finally {
          trials--;
          errors.length = count;
          omitted.length = omittedCount;
        }
      }
    }
    if (choice === null) {
      const token = tokens.slice(index).find(({ text }) => !["(", ")", "...", "…"].includes(text) && !printedNumber(text));
      omitted.push({ id: item.id!, offset: paren.offset, token: token?.text ?? "", ...(item.starts ? { starts: item.starts } : {}) });
    } else {
      moves[target].variations.push(item);
    }
    return end;
  }

  const startFen = initial.fen();
  const [moves] = branch(0, initial);
  return { startFen, moves, errors, ...(omitted.length ? { omitted } : {}), ...(explore ? { numbering: shift } : {}) };
}
