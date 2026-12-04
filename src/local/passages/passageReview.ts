import { isValid } from "../../engine/chessRules";
import { appendTo, buildTree, INVALID_MODEL_POSITION, occurrences, parseLocalExcerpt, readProposal, stepMove, unused, type TranscriptReading } from "./lineTree";
import { boardFromFen, fullmove, normalize, numberAgrees, positionLabel, tokensOf, type History, type NumberHint, type ReadMove, type StartOption } from "./notation";

type BranchStatus = "ok" | "omitted" | "chosen" | "suggested" | "choose" | "withheld" | "check";
type Branch = { id: string; status: BranchStatus; message: string; label: string; offset: number; starts: StartOption[] };
export type Choices = Record<string, string>;
export type ReviewedTree = TranscriptReading & {
  branches: Branch[];
  crossCheck?: { source: "book"; checked: number; agrees: number };
};

const STEP_FAILURES = new Set(["illegal_move", "unsupported_move", "missing_parent"]);
const IN_QUOTE = /^\s*([1-9]\d{0,2})(?:\s*(\.\s*\.\s*\.|\.\s*…|…)|\.|(?=\s))/;
const BEFORE = /(?:^|[\s(\[{;,:])([1-9]\d{0,2})\s*(\.\s*\.\s*\.|\.\s*…|…|\.)?\s*$/d;
const SAN = /^([KQRBN])?[a-h]?[1-8]?x?([a-h][1-8])(?:=?([QRBN]))?$/;
const OMITTED = "Left out of the reading. Choose a start to bring it back.";
const CHOSEN = "You chose where this variation starts.";
const CHECK = "Its printed move number does not match where it starts. Check where this variation starts.";
const BAD_START = "That start is not one where this variation plays.";

export class ChoiceError extends Error {}

export function numberedAt(transcript: string, quote: string, offset: number): [NumberHint | null, number] {
  const inQuote = IN_QUOTE.exec(quote);
  if (inQuote && inQuote[0].length < quote.trimEnd().length) return [[Number(inQuote[1]), Boolean(inQuote[2])], offset];
  const start = Math.max(0, offset - 24);
  const match = BEFORE.exec((start ? "x" : "") + transcript.slice(start, offset));
  if (!match) return [null, offset];
  return [[Number(match[1]), Boolean(match[2] && match[2] !== ".")], start + match.indices![1][0] - Number(start > 0)];
}

export function reviewModel(raw: unknown, fen: string, choices: Choices = {}): ReviewedTree {
  const initial = boardFromFen(fen);
  if (!isValid(initial.fen())) throw new Error(INVALID_MODEL_POSITION);
  const proposal = readProposal(raw);
  const { nodes, states, verified, children, failures } = buildTree(proposal, proposal.nodes, initial);
  const { transcript } = proposal;
  const kids = new Map<string | null, string[]>();
  for (const node of nodes.values()) appendTo(kids, node.parentId, node.id);

  function subtree(id: string): Set<string> {
    const found = new Set<string>();
    const stack = [id];
    while (stack.length) {
      const key = stack.pop()!;
      if (found.has(key)) continue;
      found.add(key);
      stack.push(...(kids.get(key) ?? []));
    }
    return found;
  }

  const used = [...verified.values()].map(({ offset, quote }): [number, number] => [offset, offset + quote.length]);
  const where = new Map([...verified].map(([key, item]) => [key, item.offset]));
  function place(key: string) {
    const known = where.get(key);
    if (known !== undefined) return known;
    const node = nodes.get(key)!;
    const after = node.parentId === null ? 0 : where.get(node.parentId) ?? 0;
    const spans = occurrences(node.quote, transcript);
    const free = spans.filter((span) => unused(span, used));
    const span = free.find(([start]) => start >= after) ?? free[0] ?? spans[0] ?? [0, 0];
    used.push(span);
    where.set(key, span[0]);
    return span[0];
  }

  const numbered = new Map([...nodes].map(([key, node]) => [key, numberedAt(transcript, node.quote, place(key))]));
  const startFen = initial.fen();
  const fenAt = (parent: string | null) => parent === null ? startFen : states.get(parent)!;
  const before = (key: string) => fenAt(nodes.get(key)!.parentId);

  const mainline = new Set<string>();
  const offsets = new Map<number, number>();
  for (let cursor = children.get(null)?.[0]; cursor !== undefined; cursor = children.get(cursor)?.[0]) {
    mainline.add(cursor);
    const [hint] = numbered.get(cursor)!;
    if (hint && numberAgrees(before(cursor), hint, null)) {
      const shift = hint[0] - fullmove(before(cursor));
      offsets.set(shift, (offsets.get(shift) ?? 0) + 1);
    }
  }
  const shift = [...offsets].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;

  function history(key: string | null): History {
    const path: History = [];
    while (key !== null && path.length < 2) {
      path.unshift([before(key), verified.get(key)!.san]);
      key = nodes.get(key)!.parentId;
    }
    return path;
  }

  const withheld = [...failures].filter(([, code]) => STEP_FAILURES.has(code)).map(([key]) => key);
  const alternatives = [...children.values()].flatMap((siblings) => siblings.slice(1));
  const roots = new Set([...withheld, ...alternatives]);
  const branchOf = new Map([...roots].map((key) => ["m:" + key, key]));
  const moved = new Set<string>();
  for (const name of Object.keys(choices)) {
    const key = branchOf.get(name);
    if (key === undefined) throw new ChoiceError("That variation is not part of this reading.");
    for (const member of subtree(key)) moved.add(member);
  }

  type Option = Omit<StartOption, "current"> & { parent: string | null };
  function optionAt(parent: string | null, agrees: boolean | null): Option {
    return { key: parent === null ? "root" : "m:" + parent, label: positionLabel(history(parent), shift), agrees, parent };
  }

  function fits(root: string, own: Set<string>) {
    const options: Option[] = [];
    const node = nodes.get(root)!;
    for (const parent of [null, ...verified.keys()]) {
      if (parent !== null && (own.has(parent) || moved.has(parent))) continue;
      const others = (children.get(parent) ?? []).filter((key) => !own.has(key));
      const firstMove = stepMove(boardFromFen(fenAt(parent)), node.move, node.quote);
      if (typeof firstMove === "string" || others.some((key) => verified.get(key)!.uci === firstMove.lan)) continue;
      if (!node.isMainline && !others.length) continue;
      if (node.isMainline && others.some((key) => nodes.get(key)!.isMainline)) continue;
      const agreement: boolean[] = [];
      const visiting = new Set<string>();
      function replay(key: string, position: string): boolean {
        if (visiting.has(key)) return false;
        const { move, quote } = nodes.get(key)!;
        const step = stepMove(boardFromFen(position), move, quote);
        if (typeof step === "string") return false;
        const [hint] = numbered.get(key)!;
        if (hint) agreement.push(numberAgrees(position, hint, shift));
        visiting.add(key);
        const plays = (kids.get(key) ?? []).every((child) => !own.has(child) || replay(child, step.after));
        visiting.delete(key);
        return plays;
      }

      if (replay(root, fenAt(parent))) options.push(optionAt(parent, agreement.length ? agreement.every(Boolean) : null));
    }
    const labels = new Map<string, number>();
    for (const { label } of options) labels.set(label, (labels.get(label) ?? 0) + 1);
    for (const option of options) {
      if (labels.get(option.label)! > 1 && option.parent !== null && !mainline.has(option.parent)) option.label += " (in a variation)";
    }
    return options;
  }

  const entries: Branch[] = [];
  const overrides = new Map<string, string | null>();
  const excluded = new Set<string>();
  const deadline = performance.now() + 2000;
  for (const root of roots) {
    const name = "m:" + root;
    const node = nodes.get(root)!;
    const current = node.parentId;
    const own = subtree(root);
    const hasFailure = failures.has(root);
    const choice = Object.hasOwn(choices, name) ? choices[name] : undefined;
    const options = hasFailure || choice !== undefined || performance.now() < deadline ? fits(root, own) : [optionAt(current, null)];
    const hasNumber = [...own].some((key) => numbered.get(key)![0] !== null);
    let status: BranchStatus = "ok";
    let message = "";
    if (choice === "none") {
      status = "omitted";
      message = OMITTED;
      for (const key of own) excluded.add(key);
    } else if (choice !== undefined) {
      const option = options.find((item) => item.key === choice);
      if (!option) throw new ChoiceError(BAD_START);
      overrides.set(root, option.parent);
      status = "chosen";
      message = CHOSEN;
    } else if (hasFailure) {
      const pool = hasNumber ? options.filter((item) => item.agrees) : options;
      if (pool.length === 1) {
        overrides.set(root, pool[0].parent);
        status = "suggested";
        message = "The model attached this variation where it cannot be played. It plays only " + pool[0].label +
          (hasNumber ? ", where its move numbers fit" : "") + ". Confirm or choose another start.";
      } else if (pool.length > 1) {
        status = "choose";
        message = "This variation plays in more than one place. Choose where it starts.";
      } else {
        status = "withheld";
        message = options.length
          ? "It plays only where its printed move number does not fit. Choose a start if the number is a misprint."
          : "It cannot be played from where it was attached or from any other position in this passage.";
      }
    } else if (hasNumber && options.find((item) => item.parent === current)?.agrees === false) {
      status = "check";
      message = CHECK;
    }
    const target = overrides.has(root) ? overrides.get(root) : hasFailure ? null : current;
    const [, offset] = numbered.get(root)!;
    const label = transcript.slice(offset, place(root) + node.quote.length).replace(/\s+/g, " ").trim() || node.quote;
    entries.push({ id: name, status, message, label, offset, starts: options.map(({ parent, ...option }) => ({
      ...option, current: !["withheld", "choose", "omitted"].includes(status) && parent === target,
    })) });
  }

  const assigned = new Map<string | null, string[]>();
  for (const [root, parent] of overrides) appendTo(assigned, parent, root);
  const promoted = new Set<string>();
  const flags = new Map<string, boolean>();
  for (const [parent, movedRoots] of assigned) {
    const others = (children.get(parent) ?? []).filter((key) => !movedRoots.includes(key) && !moved.has(key));
    if (others.length === 1 && !nodes.get(others[0])!.isMainline) promoted.add(others[0]);
    movedRoots.forEach((root, i) => flags.set(root, !others.length && i === 0));
  }
  const given = proposal.nodes.filter((node) => !excluded.has(node.id)).map((node) => {
    if (overrides.has(node.id)) return { ...node, parentId: overrides.get(node.id)!, isMainline: flags.get(node.id)! };
    if (promoted.has(node.id)) return { ...node, isMainline: true };
    return node;
  });
  const { tree } = buildTree(proposal, given, initial);
  const placement = new Map<string, "suggested" | "chosen">();
  for (const entry of entries) {
    if (entry.status === "suggested" || entry.status === "chosen") {
      for (const key of subtree(branchOf.get(entry.id)!)) placement.set(key, entry.status);
    }
  }
  for (const key of [...excluded].sort()) {
    const node = nodes.get(key)!;
    tree.errors.push({ code: "left_out", message: "Left out of the reading.", token: node.move, quote: node.quote, nodeId: key, offset: where.get(key)! });
  }
  for (const move of flatten(tree.moves)) {
    const placed = placement.get(move.nodeId!);
    if (placed) move.placement = placed;
    for (const variation of move.variations) variation.branch = "m:" + variation.branch;
  }
  return { ...tree, branches: entries, numbering: shift };
}

export function reviewLocal(text: string, fen: string, choices: Choices = {}): ReviewedTree {
  const starts = new Map<number, number | null>();
  for (const [name, key] of Object.entries(choices)) {
    if (!/^v\d+$/.test(name) || (key !== "none" && !/^o\d+$/.test(key))) {
      throw new ChoiceError("That variation start is not part of this reading.");
    }
    starts.set(Number(name.slice(1)), key === "none" ? null : Number(key.slice(1)));
  }
  const { omitted = [], ...tree } = parseLocalExcerpt(text, fen, starts, true);
  const entries: Branch[] = [];
  for (const move of flatten(tree.moves)) {
    for (const variation of move.variations) {
      let status: BranchStatus = "ok";
      let message = "";
      if (variation.placement === "suggested") {
        status = "suggested";
        message = "Its printed move number places it earlier than the bracket does, and it plays only there. Confirm or choose another start.";
      } else if (variation.placement === "chosen") {
        status = "chosen";
        message = CHOSEN;
      } else if (variation.startCheck) {
        status = "check";
        message = CHECK;
      }
      const id = variation.id!;
      entries.push({ id, status, message, label: variation.moves[0]?.token ?? "", offset: Number(id.slice(1)), starts: variation.starts ?? [] });
      variation.branch = id;
      if (variation.placement) {
        for (const item of variation.moves) item.placement = variation.placement;
      }
    }
  }
  for (const item of omitted) {
    entries.push({ id: item.id, status: "omitted", message: OMITTED, label: item.token, offset: item.offset,
      starts: (item.starts ?? []).map((option) => ({ ...option, current: false })) });
  }
  for (const [name, key] of Object.entries(choices)) {
    const entry = entries.find((item) => item.id === name);
    if (!entry || (key !== "none" && entry.status !== "chosen")) throw new ChoiceError(BAD_START);
  }
  entries.sort((a, b) => a.offset - b.offset);
  return { ...tree, branches: entries };
}

export function moveKey(text: string, squaresOnly = false): string | null {
  for (const { text: token } of tokensOf(text)) {
    const normal = normalize(token);
    if (normal === "O-O" || normal === "O-O-O") return squaresOnly ? null : normal;
    if (squaresOnly) {
      const square = normal.length <= 7 && normal.match(/[a-h][1-8]/g)?.at(-1);
      if (square) return square;
    } else {
      const match = SAN.exec(normal);
      if (match) return (match[1] ?? "P") + match[2] + (match[3] ?? "");
    }
  }
  return null;
}

export function* flatten(moves: ReadMove[]): Generator<ReadMove> {
  for (const move of moves) {
    yield move;
    for (const variation of move.variations) yield* flatten(variation.moves);
  }
}

/** SequenceMatcher's longest contiguous match, repeated on either side. */
function matchingPositions(ours: string[], theirs: string[]): Set<number> {
  const positions = new Map<string, number[]>();
  theirs.forEach((key, index) => appendTo(positions, key, index));
  const matched = new Set<number>();
  const pending = [[0, ours.length, 0, theirs.length]];
  while (pending.length) {
    const [a, endA, b, endB] = pending.pop()!;
    let bestA = a, bestB = b, length = 0;
    let previous = new Map<number, number>();
    for (let i = a; i < endA; i++) {
      const row = new Map<number, number>();
      for (const j of positions.get(ours[i]) ?? []) {
        if (j < b) continue;
        if (j >= endB) break;
        const size = (previous.get(j - 1) ?? 0) + 1;
        row.set(j, size);
        if (size > length) {
          bestA = i - size + 1;
          bestB = j - size + 1;
          length = size;
        }
      }
      previous = row;
    }
    if (!length) continue;
    for (let i = bestA; i < bestA + length; i++) matched.add(i);
    if (bestA > a && bestB > b) pending.push([a, bestA, b, bestB]);
    if (bestA + length < endA && bestB + length < endB) pending.push([bestA + length, endA, bestB + length, endB]);
  }
  return matched;
}

export function crossCheck(tree: ReviewedTree, reference: string) {
  const moves = [...flatten(tree.moves)].sort((a, b) => a.offset - b.offset);
  let best: { ours: { move: ReadMove; key: string }[]; matched: Set<number> } | undefined;
  for (const squaresOnly of [false, true]) {
    const ours = moves.flatMap((move) => {
      const key = moveKey(move.quote || move.token, squaresOnly);
      return key ? [{ move, key }] : [];
    });
    if (!ours.length) return;
    const theirs = tokensOf(reference).flatMap(({ text }) => moveKey(text, squaresOnly) ?? []);
    const matched = matchingPositions(ours.map(({ key }) => key), theirs);
    if (!best || matched.size > best.matched.size) best = { ours, matched };
  }
  if (!best) return;
  const { ours, matched } = best;
  ours.forEach(({ move }, i) => { move.printCheck = matched.has(i) ? "agrees" : "check"; });
  tree.crossCheck = { source: "book", checked: ours.length, agrees: matched.size };
}
