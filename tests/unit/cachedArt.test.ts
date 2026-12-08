import assert from "node:assert/strict";
import { test } from "node:test";
import type { Engine } from "../../src/engine/client";
import { LocalLibrary, type PageBoard, type PageRecord } from "../../src/local/library";
import { MemoryStore } from "../../src/local/store";

const BOOK = "0123456789abcdef0123";
const prefix = `/api/books/${BOOK}/assets/`;
const page: PageRecord = {
  index: 17,
  width: 1200,
  height: 1800,
  imageUrl: prefix + "page-17.png",
  boards: [
    {
      id: "p17-b0",
      originalUrl: prefix + "p17-b0-v8-original.png",
      backgroundUrl: prefix + "p17-b0-v8-background.png",
      sprites: { wK: prefix + "p17-b0-v8-wK.png" },
      warnings: [],
    } as unknown as PageBoard,
  ],
  warnings: [],
  text: "",
  hasText: false,
  textLayer: "book",
};

async function library() {
  const store = new MemoryStore();
  const calls: string[] = [];
  const engine = {
    call: async (request: { type: string }) => {
      calls.push(request.type);
      throw new Error("engine not available in this test");
    },
  } as unknown as Engine;
  const json = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));
  await store.write(`books/${BOOK}/book.json`, json({ id: BOOK, source: `books/${BOOK}/source.pdf`, pageCount: 100 }));
  await store.write(`books/${BOOK}/source.pdf`, new Uint8Array([1]));
  await store.write(`books/${BOOK}/page-17-v8.json`, json(page));
  for (const name of ["page-17.png", "p17-b0-v8-original.png", "p17-b0-v8-background.png", "p17-b0-v8-wK.png"]) {
    await store.write(`books/${BOOK}/assets/${name}`, new Uint8Array([1]));
  }
  return { store, calls, library: new LocalLibrary(store, engine) };
}

test("a cached page with all its pictures is used as it is", async () => {
  const { calls, library: lib } = await library();
  assert.deepEqual(await lib.processPage(BOOK, 17), page);
  assert.deepEqual(calls, []);
});

test("a cached page whose pictures are gone is read again", async () => {
  const { store, calls, library: lib } = await library();
  await store.remove(`books/${BOOK}/assets/p17-b0-v8-wK.png`);
  await assert.rejects(lib.processPage(BOOK, 17));
  assert.ok(calls.length > 0, "the page should go back to the engine");
});
