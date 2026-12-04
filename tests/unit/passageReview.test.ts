import assert from "node:assert/strict";
import { test } from "node:test";
import { ChoiceError, crossCheck, numberedAt, reviewLocal, reviewModel, type Choices } from "../../src/local/passages/passageReview";
import { KP, node, NUMBERED, PLAIN, sideline } from "./passageFixtures";

test("printed numbers come from the quote or just before it", () => {
  const text = "On 1 Kg1? Kd7 then 14. Qd1 and 2...h3";
  for (const [quote, hint] of [["Kg1", [1, false]], ["Kd7", null], ["Qd1", [14, false]], ["h3", [2, true]]] as const) {
    assert.deepEqual(numberedAt(text, quote, text.indexOf(quote))[0], hint);
  }
  assert.deepEqual(numberedAt("1...Kd7", "1...Kd7", 0)[0], [1, true]);
  assert.equal(numberedAt("Rf4 Kg5", "Kg5", 4)[0], null);
});

test("model branches suggest a unique numbered fit, expose ambiguity and withhold nonmatches", () => {
  const tree = reviewModel(sideline(), KP);
  const [branch] = tree.branches;
  assert.equal(branch.status, "suggested");
  assert.equal(branch.label, "1...Ke7");
  assert.deepEqual(branch.starts.map(({ key, agrees, current }) => [key, agrees, current]), [["m:a", true, true], ["m:c", false, false]]);
  assert.deepEqual(tree.moves[1].variations[0].moves.map(({ placement }) => placement), ["suggested", "suggested"]);
  const ambiguous = reviewModel(sideline(PLAIN), KP);
  assert.equal(ambiguous.branches[0].status, "choose");
  assert.ok(ambiguous.moves.every(({ variations }) => !variations.length));
  assert.equal(reviewModel(sideline(PLAIN.replace("Ke2", "Kh5"), null, "Kh5"), KP).branches[0].starts.length, 0);
  assert.equal(reviewModel(sideline(NUMBERED.replace("1...Ke7", "3...Ke7")), KP).branches[0].status, "withheld");
  const check = reviewModel(sideline(NUMBERED, "c"), KP).branches[0];
  assert.equal(check.status, "check");
  assert.equal(check.starts.find(({ current }) => current)?.agrees, false);
});

test("explicit model choices replay or omit the branch while rejecting fabricated starts", () => {
  const moved = reviewModel(sideline(PLAIN), KP, { "m:v1": "m:c" });
  assert.equal(moved.branches[0].status, "chosen");
  assert.deepEqual(moved.moves[3].variations[0].moves.map(({ san }) => san), ["Ke7", "Ke2"]);
  const omitted = reviewModel(sideline(NUMBERED, "c"), KP, { "m:v1": "none" });
  assert.equal(omitted.branches[0].status, "omitted");
  assert.deepEqual(omitted.errors.map(({ code }) => code), ["left_out", "left_out"]);
  const badChoices: Choices[] = [{ "m:v1": "m:e" }, { "m:v1": "m:missing" }, { "m:zz": "root" }, { "m:v1": "root" }];
  for (const choices of badChoices) {
    assert.throws(() => reviewModel(sideline(PLAIN), KP, choices), ChoiceError);
  }
  const raw = sideline(PLAIN.replace("Ke7 Ke2", "Kd7 Kd2"));
  raw.nodes.splice(-2, 2, node("v1", null, "Kd7", false), node("v2", "v1", "Kd2"));
  const repeated = reviewModel(raw, KP);
  assert.equal(repeated.branches.length, 1);
  assert.ok(repeated.branches[0].starts.every(({ key }) => key !== "m:a"));
});

test("local review suggests printed starts and preserves offsets through prose filtering", () => {
  const text = "1 e4 Kd7 2 Kd2 (1...Ke7 2 Kf2) Kd6";
  const suggested = reviewLocal(text, KP);
  assert.equal(suggested.branches[0].id, "v" + text.indexOf("("));
  assert.equal(suggested.branches[0].status, "suggested");
  assert.deepEqual(suggested.moves[1].variations[0].moves.map(({ san }) => san), ["Ke7", "Kf2"]);
  const prose = "After 1 e4 Kd7 the king goes 2 Kd2 Kd6 (but 1...Ke7 2 Ke2 is met the same way) 3 Kd3";
  const checked = reviewLocal(prose, KP);
  const [branch] = checked.branches;
  assert.equal(branch.status, "check");
  for (const move of checked.moves) assert.ok(prose.slice(move.offset).startsWith(move.token));
  const choice = branch.starts.find(({ agrees }) => agrees)!;
  assert.equal(reviewLocal(prose, KP, { [branch.id]: choice.key }).branches[0].status, "chosen");
  assert.equal(reviewLocal(prose, KP, { [branch.id]: "none" }).branches[0].label, "Ke7");
  assert.throws(() => reviewLocal(prose, KP, { [branch.id]: "o9999" }), ChoiceError);
});

test("print cross-check marks moves without changing them and handles missing figurines", () => {
  const tree = reviewModel(sideline(NUMBERED, "a"), KP);
  crossCheck(tree, "1 e4 Kd7 2 Kd2 Ke6 (1...Ke7 2 Ke2) 3 Kd3");
  assert.deepEqual(tree.moves.map(({ san, printCheck }) => [san, printCheck]),
    [["e4", "agrees"], ["Kd7", "agrees"], ["Kd2", "agrees"], ["Kd6", "check"], ["Kd3", "agrees"]]);
  assert.deepEqual(tree.crossCheck, { source: "book", checked: 7, agrees: 6 });
  crossCheck(tree, "1 e4 #d7 2 #d2 #d6 (1...#e7 2 #e2) 3 #d3");
  assert.equal(tree.crossCheck?.agrees, 7);
});
