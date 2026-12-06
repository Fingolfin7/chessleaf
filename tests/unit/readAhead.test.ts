import assert from "node:assert/strict";
import { test } from "node:test";
import type { Engine } from "../../src/engine/client";
import { LocalLibrary, type PageRecord } from "../../src/local/library";
import { MemoryStore } from "../../src/local/store";

test("turning to the page being read ahead keeps that work, and jumping cancels it", async () => {
  const library = new LocalLibrary(new MemoryStore(), {} as Engine);
  const started: { index: number; signal: AbortSignal }[] = [];
  library.processPage = (_bookId, index, signal) =>
    new Promise<PageRecord>((_resolve, reject) => {
      assert.ok(signal);
      started.push({ index, signal });
      signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    });

  const next = library.readAhead("book", 6);
  await library.readAhead("book", 6);
  assert.equal(started.length, 1);
  library.prioritizePage("book", 6);
  assert.equal(started[0].signal.aborted, false);
  // Hiding the app keeps a read the reader has turned to.
  library.cancelReadAhead(false);
  assert.equal(started[0].signal.aborted, false);

  library.prioritizePage("book", 16);
  assert.equal(started[0].signal.aborted, true);
  const afterJump = library.readAhead("book", 17);
  await next;
  assert.equal(started.length, 2);
  assert.equal(started[1].signal.aborted, false);

  library.cancelReadAhead(false);
  assert.equal(started[1].signal.aborted, true);
  await afterJump;
});
