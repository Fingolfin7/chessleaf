import assert from "node:assert/strict";
import { test } from "node:test";
import { pairingLink, readPairingLink } from "../../src/SyncQr";

test("a pairing link carries the address and code", () => {
  const link = pairingLink("192.168.0.10:47813", "ABCDEFGHJKLM");
  assert.deepEqual(readPairingLink(link), { address: "192.168.0.10:47813", code: "ABCDEFGHJKLM" });
});

test("other codes are not pairing links", () => {
  assert.equal(readPairingLink("https://example.com/?address=1&code=2"), null);
  assert.equal(readPairingLink("chessleaf://pair?address=1.2.3.4"), null);
});
