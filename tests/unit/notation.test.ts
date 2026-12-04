import assert from "node:assert/strict";
import { test } from "node:test";
import { DEFAULT_POSITION } from "chess.js";
import { parseLine } from "../../src/local/passages/notation";

const CAPTURE = "4k3/8/8/3p4/2P1P3/8/8/4K3 w - - 0 1";

test("algebraic, figurines and descriptive notation replay from the supplied position", () => {
  for (const [text, fen, expected] of [
    ["1.e4 e5 2.Nf3 Nc6 3.Bb5 a6", DEFAULT_POSITION, "e2e4 e7e5 g1f3 b8c6 f1b5 a7a6"],
    ["1. e4 e5 2. ♘f3! ♞c6?! 3. ♗b5", DEFAULT_POSITION, "e2e4 e7e5 g1f3 b8c6 f1b5"],
    ["♙e4 ♟e5 N-KB3 N-KB3", DEFAULT_POSITION, "e2e4 e7e5 g1f3 g8f6"],
    ["1. P-K4 P-K4 2. N-KB3 Kt-QB3 3. B-N5 P-QR3", DEFAULT_POSITION, "e2e4 e7e5 g1f3 b8c6 f1b5 a7a6"],
    ["P-K4 P-Q4 PxP", DEFAULT_POSITION, "e2e4 d7d5 e4d5"],
    ["e4 a6 e5 d5 PxP e.p.", DEFAULT_POSITION, "e2e4 a7a6 e4e5 d7d5 e5d6"],
    ["P/QB4xQ5", CAPTURE, "c4d5"],
    ["P-K8=Q", "k7/4P3/8/8/8/8/8/7K w - - 0 1", "e7e8q"],
    ["0-0 0-0-0", "r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1", "e1g1 e8c8"],
  ]) {
    const result = parseLine(text, fen);
    assert.deepEqual(result.errors, [], text);
    assert.equal(result.moves.map(({ uci }) => uci).join(" "), expected);
  }
  assert.equal(parseLine("e4").startFen, DEFAULT_POSITION);
});

test("descriptive ambiguity reports UCI candidates", () => {
  assert.deepEqual(new Set(parseLine("N-B3").errors[0].candidates), new Set(["g1f3", "b1c3"]));
  assert.deepEqual(new Set(parseLine("PxP", CAPTURE).errors[0].candidates), new Set(["c4d5", "e4d5"]));
  assert.equal(parseLine("PxP K-K2", CAPTURE).moves.length, 0);
});

test("nested variations replace the preceding move and errors stay in their branch", () => {
  const reading = parseLine("1. e4 e5 (1... c5 2. Nf3 (2. Nc3) d6) 2. Nf3");
  assert.deepEqual(reading.errors, []);
  assert.deepEqual(reading.moves.map(({ san }) => san), ["e4", "e5", "Nf3"]);
  const sideline = reading.moves[1].variations[0].moves;
  assert.deepEqual(sideline.map(({ san }) => san), ["c5", "Nf3", "d6"]);
  assert.equal(sideline[1].variations[0].moves[0].san, "Nc3");
  const failed = parseLine("e4 e5 (c5 Nf9) Nf3");
  assert.deepEqual(failed.moves.map(({ san }) => san), ["e4", "e5", "Nf3"]);
  assert.equal(failed.errors[0].token, "Nf9");
});

test("comments, results and NAGs are skipped and illegal moves stop the line", () => {
  const reading = parseLine("1. e4 {a comment} $1 e5 ; rest of line\n2. Nf3 1-0 prose ignored");
  assert.deepEqual(reading.errors, []);
  assert.deepEqual(reading.moves.map(({ san }) => san), ["e4", "e5", "Nf3"]);
  assert.equal(parseLine("e4 e6 e5 e5 Nf3").errors[0].code, "illegal");
  assert.deepEqual(parseLine("1.e4 therefore e5").errors[0], {
    code: "unrecognized", message: "Unrecognized notation; select moves without surrounding prose.", token: "therefore", offset: 5,
  });
  assert.equal(parseLine("e4", "not a fen").errors[0].code, "invalid_fen");
  assert.equal(parseLine("e4 (d4").errors[0].code, "unclosed_variation");
  assert.equal(parseLine("(e4)").errors[0].code, "orphan_variation");
  assert.equal(parseLine("--").errors[0].code, "unsupported");
});
