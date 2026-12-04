import assert from "node:assert/strict";
import { test } from "node:test";
import { chooseSprites } from "../../src/local/library";

test("a diagram keeps its own whole cutouts from plain squares", () => {
  const own = { sprites: { wK: "own-wK", bK: "own-bK" }, scores: { wK: 0.97, bK: 0.92 } };
  const pool = { sprites: { wK: "pool-wK", bK: "pool-bK", wQ: "pool-wQ" }, scores: { wK: 0.99, bK: 0.99, wQ: 0.7 } };
  assert.deepEqual(chooseSprites(own, [pool]).sprites, { wK: "own-wK", bK: "own-bK", wQ: "pool-wQ" });
});

test("a cutout from a dark square gives way to one from a plain square", () => {
  const own = { sprites: { wR: "own-wR", bR: "own-bR" }, scores: { wR: 0.8, bR: 0.8 } };
  const pool = { sprites: { wR: "pool-wR", bR: "pool-bR" }, scores: { wR: 0.97, bR: 0.75 } };
  assert.deepEqual(chooseSprites(own, [pool]).sprites, { wR: "pool-wR", bR: "own-bR" });
});

test("a broken cutout gives way to a more complete one", () => {
  const own = { sprites: { wN: "own-wN", wP: "own-wP" }, scores: { wN: 0.3, wP: 0.45 } };
  const page = { sprites: { wN: "page-wN" }, scores: { wN: 0.5 } };
  const pool = { sprites: { wN: "pool-wN", wP: "pool-wP" }, scores: { wN: 0.85, wP: 0.4 } };
  const chosen = chooseSprites(own, [page, pool]);
  assert.deepEqual(chosen.sprites, { wN: "pool-wN", wP: "own-wP" });
  assert.deepEqual(chosen.scores, { wN: 0.85, wP: 0.45 });
});
