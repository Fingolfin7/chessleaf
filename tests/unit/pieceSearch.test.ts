import assert from "node:assert/strict";
import { test } from "node:test";
import type { Engine } from "../../src/engine/client";
import type { Request } from "../../src/engine/protocol";
import { LocalLibrary, PIECES, type PieceProgress } from "../../src/local/library";
import { MemoryStore, readJson, writeJson } from "../../src/local/store";

const BOOK = "0123456789abcdef0123";
const PNG = new Uint8Array([1]);

/** A book whose page n shows the pieces in pages[n]; null is a page recognition fails on. */
async function library(pages: (string[] | null)[]) {
  const store = new MemoryStore();
  await writeJson(store, `books/${BOOK}/book.json`, { id: BOOK, source: `books/${BOOK}/source.pdf`, pageCount: pages.length });
  await store.write(`books/${BOOK}/source.pdf`, PNG);
  const read: number[] = [];
  const gate = { before: async (_index: number) => {} };
  const engine = {
    call: async (request: Request, _transfer: unknown, signal?: AbortSignal) => {
      if (request.type === "image") return { image: PNG, width: 1, height: 1 };
      if (request.type !== "page") return null;
      await gate.before(request.index);
      signal?.throwIfAborted();
      read.push(request.index);
      const pieces = pages[request.index];
      const keyed = (value: unknown) => Object.fromEntries((pieces ?? []).map((key) => [key, value]));
      return {
        width: 100,
        height: 100,
        candidateCount: 1,
        failed: !pieces,
        text: "",
        layer: { kind: "none", words: [] },
        boards: pieces?.length ? [{ rect: [0, 0, 80, 80], rows: [], fen: "", turnSource: "unknown", needsReview: false }] : [],
        art: pieces?.length ? [{ original: PNG, background: PNG, sprites: keyed(PNG), scores: keyed(0.9) }] : [],
      };
    },
  } as unknown as Engine;
  return { store, read, gate, library: new LocalLibrary(store, engine) };
}

async function search(lib: LocalLibrary, start = 0) {
  const seen: PieceProgress[] = [];
  await lib.findPieces(BOOK, start, (progress) => seen.push(progress));
  return seen;
}

test("pages are read from where the book opened, round again, until the set is whole", async () => {
  const { library: lib, read, store } = await library([PIECES.slice(8), ["wK"], PIECES.slice(0, 4), PIECES.slice(4, 8), []]);
  const seen = await search(lib, 2);
  assert.deepEqual(read, [2, 3, 4, 0]);
  assert.equal(seen.at(-1)!.state, "complete");
  assert.equal(seen.at(-1)!.found.length, 12);
  assert.deepEqual(seen.slice(0, -1).map(({ found, checked }) => [found.length, checked]), [[0, 0], [4, 1], [8, 2], [8, 3]]);
  // Pages read only for their pieces keep no full-page picture.
  assert.equal(await store.exists(`books/${BOOK}/assets/page-2.png`), false);
  assert.deepEqual(await search(lib), []);
});

test("a book without a whole set is read through once and then left alone", async () => {
  const { library: lib, read } = await library([["wK"], null, ["bK"]]);
  const seen = await search(lib);
  assert.equal(seen.at(-1)!.state, "exhausted");
  assert.equal(seen.at(-1)!.missing.length, 10);
  assert.deepEqual(await search(lib), []);
  assert.deepEqual(read, [0, 1, 2]);
});

test("reading that keeps failing stops, and the next opening goes on past those pages", async () => {
  const { library: lib, read } = await library([null, null, null, null, null, PIECES]);
  assert.equal((await search(lib)).at(-1)!.state, "stopped");
  assert.deepEqual(read, [0, 1, 2, 3, 4]);
  assert.equal((await search(lib)).at(-1)!.state, "complete");
  assert.deepEqual(read, [0, 1, 2, 3, 4, 5]);
});

test("the search gives way to the page the reader turns to, then takes its own again", async () => {
  const { library: lib, read, gate } = await library([["wK"], ["wQ"], PIECES]);
  let turned: Promise<unknown> | undefined;
  gate.before = async (index) => {
    if (index === 0 && !turned) {
      turned = lib.processPage(BOOK, 1);
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  };
  assert.equal((await search(lib)).at(-1)!.state, "complete");
  await turned;
  assert.deepEqual(read, [1, 0, 2]);
});

test("the search rests while the app is hidden", async () => {
  const { library: lib, read } = await library([PIECES]);
  lib.setHidden(true);
  const done = search(lib);
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.deepEqual(read, []);
  lib.setHidden(false);
  assert.equal((await done).at(-1)!.state, "complete");
});

test("removing a book stops its search and leaves nothing behind", async () => {
  const { library: lib, store, gate } = await library([["wK"], ["bK"]]);
  let removed: Promise<unknown> | undefined;
  gate.before = async () => {
    removed ??= lib.removeBook(BOOK);
    await new Promise((resolve) => setTimeout(resolve, 20));
  };
  await search(lib);
  await removed;
  assert.deepEqual(await store.list(`books/${BOOK}`), []);
  assert.deepEqual(await lib.listBooks(), []);
  await assert.rejects(lib.processPage(BOOK, 0), /not found/i);
  assert.deepEqual(Object.keys(await readJson(store, "sync/removed.json", {})), [BOOK]);
});
