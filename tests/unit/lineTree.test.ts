import assert from "node:assert/strict";
import { test } from "node:test";
import { parseLocalExcerpt, validateModelTree } from "../../src/local/passages/lineTree";
import { node, proposal, START } from "./passageFixtures";

test("forward references and nested alternatives replay from their parent", () => {
  const raw = proposal([
    node("c", "b", "Nf3"), node("b", "a", "e5"), node("a", null, "e4"),
    node("d", "a", "c5", false), node("e", "d", "Nf3"), node("f", "d", "Nc3", false),
  ]);
  const result = validateModelTree(raw, START);
  assert.deepEqual(result.errors, []);
  assert.deepEqual(result.moves.map(({ san }) => san), ["e4", "e5", "Nf3"]);
  const alt = result.moves[1].variations[0];
  assert.equal(alt.startFen, result.moves[0].fen);
  assert.deepEqual(alt.moves.map(({ san }) => san), ["c5", "Nf3"]);
  assert.equal(alt.moves[1].variations[0].moves[0].san, "Nc3");
});

test("illegal moves and bad graph edges never create positions", () => {
  const result = validateModelTree(proposal([node("a", null, "e4"), node("b", "a", "e4"), node("c", "b", "Nf3")]), START);
  assert.deepEqual(result.moves.map(({ san }) => san), ["e4"]);
  assert.deepEqual(result.errors.map(({ code }) => code), ["illegal_move", "unresolved_parent"]);
  for (const [nodes, error] of [
    [[node("a", "b", "e4"), node("b", "a", "e5")], "cyclic_branch"],
    [[node("a", "missing", "e4")], "missing_parent"],
    [[node("a", null, "e4"), node("a", null, "d4")], "duplicate_id"],
    [[node("a", null, "e4"), node("b", null, "d4")], "branch_order"],
  ] as const) {
    const invalid = validateModelTree(proposal([...nodes]), START);
    assert.deepEqual(invalid.moves, []);
    assert.equal(invalid.errors[0].code, error);
  }
});

test("model moves need individual quotes that establish their exact move", () => {
  const nodes = [node("a", null, "e2e4", true, "P-K4"), node("b", "a", "P-K4")];
  const result = validateModelTree({ ...proposal(nodes), unresolved: [{ quote: "unclear", reason: "Unreadable." }] }, START);
  assert.deepEqual(result.moves.map(({ san }) => san), ["e4", "e5"]);
  assert.equal(result.errors[0].code, "source_ambiguous");
  assert.equal(validateModelTree(proposal(nodes, "unclear"), START).errors[0].code, "unsupported_source");
  const legalButInferred = validateModelTree(proposal([node("a", null, "e4"), node("b", "a", "g8f6", true, "e4")]), START);
  assert.equal(legalButInferred.errors[0].code, "unsupported_move");
  const repetition = [node("a", null, "Nf3"), node("b", "a", "Nf6"), node("c", "b", "Ng1"), node("d", "c", "Ng8"), node("e", "d", "Nf3")];
  assert.deepEqual(validateModelTree(proposal(repetition), START).moves.map(({ offset }) => offset), [0, 4, 8, 12, 16]);
  assert.equal(validateModelTree(proposal(repetition, "Nf3 Nf6 Ng1 Ng8"), START).errors[0].code, "reused_source");
  assert.throws(() => validateModelTree(proposal([{ ...nodes[0], fen: START } as typeof nodes[number]]), START), /structure/);
  assert.throws(() => validateModelTree(proposal([]), "8/8/8/8/8/8/8/8 w - - 0 1"), /printed position/);
});

test("local prose filter preserves branches and keeps illegal tokens as stops", () => {
  const result = parseLocalExcerpt("The author suggests 1. e4 e5 2. Nf3 (2. Bc4 Nf6) Nc6", START);
  assert.deepEqual(result.errors, []);
  assert.equal(result.moves[2].variations[0].moves[0].san, "Bc4");
  const stopped = parseLocalExcerpt("The line is 1. e4 e4 2. Nf3", START);
  assert.equal(stopped.moves.length, 1);
  assert.equal(stopped.errors[0].code, "illegal");
});
