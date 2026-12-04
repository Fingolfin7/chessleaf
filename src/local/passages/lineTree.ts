import type { Chess, Move } from "chess.js";
import { isValid } from "../../engine/chessRules";
import { boardFromFen, normalize, parseLine, readUci, type Reading, type ReadMove, type Starts } from "./notation";

export type ProposedMove = { id: string; parentId: string | null; move: string; quote: string; isMainline: boolean };
export type Proposal = { transcript: string; nodes: ProposedMove[]; unresolved: { quote: string; reason: string }[] };
export type TranscriptReading = Reading & { transcript: string };

export function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasFields(value: unknown, keys: string[]): value is Record<string, unknown> {
  return isObject(value) && Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key));
}

const bounded = (value: unknown, min: number, max: number) =>
  typeof value === "string" && value.length >= min && value.length <= max;

export function readProposal(raw: unknown): Proposal {
  if (
    !hasFields(raw, ["transcript", "nodes", "unresolved"]) || !bounded(raw.transcript, 0, 20000) ||
    !Array.isArray(raw.nodes) || raw.nodes.length > 400 ||
    !Array.isArray(raw.unresolved) || raw.unresolved.length > 100 ||
    !raw.nodes.every((node) =>
      hasFields(node, ["id", "parentId", "move", "quote", "isMainline"]) &&
      bounded(node.id, 1, 80) && (node.parentId === null || typeof node.parentId === "string") &&
      bounded(node.move, 1, 48) && bounded(node.quote, 1, 2000) && typeof node.isMainline === "boolean"
    ) ||
    !raw.unresolved.every((item) => hasFields(item, ["quote", "reason"]) && bounded(item.quote, 0, 2000) && bounded(item.reason, 0, 1000))
  ) throw new Error("The model did not return a usable move-tree structure.");
  return raw as Proposal;
}

const UCI = /^[a-h][1-8][a-h][1-8][qrbn]?$/;
const STEP_MESSAGES = {
  illegal_move: "This move is not legal from its proposed parent position.",
  unsupported_move: "The quoted fragment does not establish this exact move. Select the printed move token without surrounding prose.",
};

export function stepMove(board: Chess, text: string, quote: string): Move | keyof typeof STEP_MESSAGES {
  const fen = board.fen();
  const reading = UCI.test(text) ? null : parseLine(text, fen);
  const uci = reading ? (reading.errors.length || reading.moves.length !== 1 ? "" : reading.moves[0].uci) : text;
  const move = readUci(board, uci);
  if (!move) return "illegal_move";
  const quoted = parseLine(quote.trim(), fen);
  if (quoted.errors.length || quoted.moves.length !== 1 || quoted.moves[0].uci !== uci) return "unsupported_move";
  return move;
}

type Span = [number, number];
export function occurrences(quote: string, transcript: string): Span[] {
  const spans: Span[] = [];
  for (let start = transcript.indexOf(quote); start !== -1; start = transcript.indexOf(quote, start + quote.length)) {
    spans.push([start, start + quote.length]);
  }
  return spans;
}

export const unused = ([start, end]: Span, used: Span[]) => used.every(([a, b]) => end <= a || start >= b);

export function appendTo<K, V>(map: Map<K, V[]>, key: K, value: V) {
  const items = map.get(key);
  if (items) items.push(value);
  else map.set(key, [value]);
}

export const INVALID_MODEL_POSITION = "Check the printed position and whose turn it is before interpreting a passage.";

export function validateModelTree(raw: unknown, fen: string): TranscriptReading {
  const initial = boardFromFen(fen);
  if (!isValid(initial.fen())) throw new Error(INVALID_MODEL_POSITION);
  const proposal = readProposal(raw);
  return buildTree(proposal, proposal.nodes, initial).tree;
}

export function buildTree(proposal: Proposal, given: ProposedMove[], initial: Chess) {
  const errors: Reading["errors"] = [];
  const nodes = new Map<string, ProposedMove>();
  const duplicates = new Set<string>();
  for (const node of given) {
    if (nodes.has(node.id)) duplicates.add(node.id);
    nodes.set(node.id, node);
  }
  const failures = new Map<string, string>();
  function error(node: ProposedMove, code: string, message: string) {
    if (!failures.has(node.id)) failures.set(node.id, code);
    errors.push({ code, message, token: node.move, quote: node.quote, nodeId: node.id,
      offset: Math.max(0, proposal.transcript.indexOf(node.quote)) });
    return null;
  }

  const startFen = initial.fen();
  const states = new Map<string, string | null>();
  const verified = new Map<string, ReadMove & { quote: string }>();
  const used: Span[] = [];
  const visiting = new Set<string>();
  function resolve(id: string, depth = 0): string | null {
    if (states.has(id)) return states.get(id)!;
    const node = nodes.get(id)!;
    const result = play(node, depth);
    states.set(id, result);
    return result;
  }

  function play(node: ProposedMove, depth: number): string | null {
    const { id, parentId, quote } = node;
    if (visiting.has(id) || depth > 120) return error(node, "cyclic_branch", "This branch has a cycle or is too deep.");
    if (duplicates.has(id)) return error(node, "duplicate_id", "Move identifiers must be unique.");
    if (!proposal.transcript.includes(quote)) {
      return error(node, "unsupported_source", "This move's quoted source was not found in the transcription.");
    }
    visiting.add(id);
    let fen: string | null;
    if (parentId === null) fen = startFen;
    else if (!nodes.has(parentId)) fen = error(node, "missing_parent", "The starting position for this branch is missing.");
    else fen = resolve(parentId, depth + 1);
    visiting.delete(id);
    if (!fen) return error(node, "unresolved_parent", "The preceding position could not be verified.");

    const move = stepMove(boardFromFen(fen), node.move, quote);
    if (typeof move === "string") return error(node, move, STEP_MESSAGES[move]);
    const span = occurrences(quote, proposal.transcript).find((candidate) => unused(candidate, used));
    if (!span) return error(node, "reused_source", "This printed move occurrence was already used by another node.");
    used.push(span);
    verified.set(id, { token: node.move, quote, offset: span[0], san: move.san, nodeId: id,
      uci: move.lan, fen: move.after, variations: [] });
    return move.after;
  }

  for (const id of nodes.keys()) resolve(id);
  const children = new Map<string | null, string[]>();
  for (const node of given) {
    if (verified.has(node.id)) appendTo(children, node.parentId, node.id);
  }
  for (const siblings of children.values()) {
    const preferred = siblings.filter((key) => nodes.get(key)!.isMainline);
    if (siblings.length > 1 && preferred.length !== 1) {
      for (const key of siblings) error(nodes.get(key)!, "branch_order", "The main continuation is ambiguous; review the alternatives.");
      siblings.length = 0;
    }
    siblings.sort((a, b) => Number(nodes.get(b)!.isMainline) - Number(nodes.get(a)!.isMainline));
  }

  function lineFrom(id: string | undefined): ReadMove[] {
    const path: ReadMove[] = [];
    while (id !== undefined) {
      const item = { ...verified.get(id)! };
      const parent = nodes.get(id)!.parentId;
      const siblings = children.get(parent)!;
      if (siblings[0] === id) {
        const fen = parent === null ? startFen : states.get(parent)!;
        item.variations = siblings.slice(1).map((branch) => ({ startFen: fen, branch, moves: lineFrom(branch) }));
      }
      path.push(item);
      id = children.get(id)?.[0];
    }
    return path;
  }

  for (const { reason, quote } of proposal.unresolved) {
    errors.push({ code: "source_ambiguous", message: reason, quote, token: "", offset: Math.max(0, proposal.transcript.indexOf(quote)) });
  }
  const tree: TranscriptReading = { startFen, moves: lineFrom(children.get(null)?.[0]), errors, transcript: proposal.transcript };
  return { tree, nodes, states, verified, children, failures };
}

const MOVE_SHAPE = /^(?:[KQRBN][a-h1-8]?x?[a-h][1-8](?:=[QRBN])?|[a-h](?:x[a-h])?[1-8](?:=[QRBN])?|O-O(?:-O)?|[PNBRQK](?:\/[A-Z]+[1-8])?[-x](?:[A-Z]+[1-8]|[PNBRQK])(?:=[QRBN])?)$/;
export const MOVE_NUMBER = /^(?:\d+(?:\.(?:\.\.)?|…)?|\.\.\.|…)$/;

export function notationTokens(text: string): [string, number, number][] {
  const found: [string, number, number][] = [];
  let depth = 0;
  for (const match of text.matchAll(/\(|\)|\d+(?:\.(?:\.\.)?|…)|\d+(?![^\s()])|\.\.\.|…|[^\s()]+/g)) {
    const token = match[0];
    if (token === ")") depth = Math.max(0, depth - 1);
    const normalized = normalize(token.replace(/[.;:]+$/, ""));
    if (token === "(" || token === ")" || MOVE_NUMBER.test(token)) found.push([token, match.index, depth]);
    else if (MOVE_SHAPE.test(normalized)) found.push([normalized, match.index, depth]);
    if (token === "(") depth++;
  }
  return found;
}

export function countMoves(moves: ReadMove[]): number {
  return moves.reduce((count, move) => count + 1 + move.variations.reduce((sum, variation) => sum + countMoves(variation.moves), 0), 0);
}

export function parseLocalExcerpt(text: string, fen: string, starts?: Starts, explore = false): TranscriptReading {
  const direct = parseLine(text, fen, starts, explore);
  if (!direct.errors.length) return { ...direct, transcript: text };
  const selected = notationTokens(text);
  if (!selected.length) return { ...direct, transcript: text };
  const original = new Map<number, number>();
  let joined = "";
  for (const [token, offset] of selected) {
    if (joined) joined += " ";
    original.set(joined.length, offset);
    joined += token;
  }
  original.set(joined.length, text.length);
  const inner = new Map([...original].map(([pos, offset]) => [offset, pos]));
  const innerStarts = new Map<number, number | null>();
  for (const [key, value] of starts ?? []) {
    if (inner.has(key)) innerStarts.set(inner.get(key)!, value === null ? null : inner.get(value) ?? -1);
  }
  const result = parseLine(joined, fen, innerStarts, explore);
  if (countMoves(result.moves) <= countMoves(direct.moves)) return { ...direct, transcript: text };

  const place = (offset: number) => original.get(offset) ?? offset;
  const remap = (key: string) => key[0] + place(Number(key.slice(1)));
  function line(moves: ReadMove[]) {
    for (const move of moves) {
      move.offset = place(move.offset);
      for (const variation of move.variations) {
        variation.id = remap(variation.id!);
        for (const option of variation.starts ?? []) option.key = remap(option.key);
        line(variation.moves);
      }
    }
  }
  line(result.moves);
  for (const item of result.errors) item.offset = place(item.offset);
  for (const item of result.omitted ?? []) {
    item.offset = place(item.offset);
    item.id = "v" + item.offset;
    for (const option of item.starts ?? []) option.key = remap(option.key);
  }
  return { ...result, transcript: text };
}
