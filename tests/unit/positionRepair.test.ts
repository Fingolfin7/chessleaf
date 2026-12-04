import assert from "node:assert/strict";
import { test } from "node:test";
import { isValid } from "../../src/engine/chessRules";
import { fenOf, localPassage, modelPassage, rowsOf, suggestRepairs } from "../../src/local/passages/positionRepair";
import { CHECKS, CORRECTED, KP, MISREAD, node, proposal } from "./passageFixtures";

const diagram = (fen: string, uncertain: string[] = []) => ({ rows: rowsOf(fen, "white"), orientation: "white" as const, uncertain });

test("one wrong piece or colour can be suggested from local or model moves", () => {
  const raw = proposal(["Qh5+", "Kd8", "Qh8+", "Kc7"].map((move, i) => node(String(i), i ? String(i - 1) : null, move)), CHECKS);
  for (const reading of [localPassage(CHECKS), modelPassage(raw)]) {
    const repair = suggestRepairs(MISREAD, diagram(MISREAD), reading)!;
    assert.equal(repair.status, "suggest");
    assert.equal(repair.verified, 0);
    const [option] = repair.options;
    assert.equal(option.moves, 4);
    assert.equal(option.kind, "colour");
    assert.equal(option.message, "This passage plays if the queen on d1 is White’s, not Black’s.");
    assert.equal(fenOf(option.rows, option.orientation, option.turn), CORRECTED);
  }
  const wrongPiece = "4k3/8/8/8/8/5B2/8/4K3 w - - 0 1";
  const [option] = suggestRepairs(wrongPiece, diagram(wrongPiece, ["f3"]), localPassage("1 Ng5 Kd7 2 Nf7 Ke6"))!.options;
  assert.equal(option.message, "This passage plays if the piece on f3 is a white knight, not a white bishop.");
});

test("orientation and next player are tried as single changes", () => {
  for (const orientation of ["white", "black"] as const) assert.equal(fenOf(rowsOf(KP, orientation), orientation, "w"), KP);
  const turn = suggestRepairs(KP, diagram(KP), localPassage("1...Kd7 2 e4 Kd6 3 Kd2"))!.options[0];
  assert.equal(turn.kind, "turn");
  assert.equal(turn.turn, "b");
  const printed = rowsOf(KP, "black");
  const seen = fenOf(printed, "white", "w");
  const [option] = suggestRepairs(seen, diagram(seen), localPassage("1 e4 Kd7 2 Kd2 Kd6 3 Kd3"))!.options;
  assert.equal(option.kind, "orientation");
  assert.deepEqual(option.rows, printed);
  assert.equal(option.orientation, "black");
});

test("only material improvements from valid positions qualify, with ties retained", () => {
  for (const text of ["1 Qh5 Qh4 2 Qxf7 Qxf2", "1 e4 Kd7", "1 Qh5 Kd7 2 Qa4 Qa5 3 Qb3 Qb6 4 Qc2 Qc7"]) {
    assert.equal(suggestRepairs(KP, diagram(KP), localPassage(text)), null);
  }
  const bare = "4k3/8/8/8/8/8/8/4K3 w - - 0 1";
  const repair = suggestRepairs(bare, diagram(bare, ["d1", "f3"]), localPassage(CHECKS))!;
  assert.equal(repair.status, "tie");
  assert.deepEqual(repair.options.map(({ square }) => square).sort(), ["d1", "f3"]);
  const options = suggestRepairs(bare, diagram(bare, ["e2"]), localPassage(CHECKS))?.options ?? [];
  assert.ok(options.every(({ square, rows, orientation, turn }) => square !== "e2" && isValid(fenOf(rows, orientation, turn))));
});
