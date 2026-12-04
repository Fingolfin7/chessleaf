/// <reference lib="webworker" />
/**
 * The engine worker: draws pages, reads their diagrams, learns a book's own
 * piece shapes, and cuts movable artwork, away from the reader's thread.
 */
import modelUrl from "@scoriiu/fenshot/model/chess-tiles-v2.onnx?url";
import ortWasmUrl from "../../node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.wasm?url";
import { BookError, encodePng, openBook, renderPage, type OpenBook, type RenderedPage } from "./book";
import { crop, initCV, type Image8 } from "./cv";
import { deserializeGlyphs, learnGlyphs, serializeGlyphs, type GlyphSample } from "./glyphs";
import { loadTileModel } from "./model";
import type { ArtResult, BoardResult, Request, Responses } from "./protocol";
import { finishBoards, readPage, recoverArt, type Board, type Labels, type TileClassifier } from "./recognition";
import { readLayer } from "./text";

const GLYPH_BOARDS = 32;

let ready: Promise<TileClassifier> | null = null;
function engine(): Promise<TileClassifier> {
  ready ??= (async () => {
    await initCV();
    return loadTileModel(modelUrl, ortWasmUrl);
  })();
  return ready;
}

const books = new Map<string, OpenBook>();
const samples = new Map<string, GlyphSample[]>();
/** The last pages drawn, so a picture and its reading share one render. */
const drawn: { key: string; page: RenderedPage }[] = [];

function book(bookId: string): OpenBook {
  const found = books.get(bookId);
  if (!found) throw new BookError("The book is not open. Reopen it from the library.");
  return found;
}

function draw(bookId: string, index: number): RenderedPage {
  const key = `${bookId}:${index}`;
  const held = drawn.find((entry) => entry.key === key);
  if (held) return held.page;
  const opened = book(bookId);
  if (!(index >= 0 && index < opened.pageCount)) throw new BookError("Page not found");
  const page = renderPage(opened, index);
  drawn.unshift({ key, page });
  while (drawn.length > 3) drawn.pop()!.page.close();
  return page;
}

function artOf(rgb: Image8, rect: Board["rect"], labels: Labels): ArtResult {
  const art = recoverArt(rgb, rect, labels);
  return {
    original: encodePng(art.original),
    background: encodePng(art.background),
    sprites: Object.fromEntries(Object.entries(art.sprites).map(([key, image]) => [key, encodePng(image)])),
    scores: art.scores,
  };
}

const rowsOf = (labels: Labels) => Array.from({ length: 8 }, (_, r) => labels.slice(r * 8, r * 8 + 8).join(""));

function summary(board: Board): BoardResult {
  return {
    rect: board.rect,
    rows: rowsOf(board.labels),
    fen: board.fen,
    confidence: board.confidence,
    meanConfidence: board.meanConfidence,
    orientation: board.orientation,
    turnSource: board.turnSource,
    needsReview: board.needsReview,
    uncertain: board.uncertain,
    ...(board.unread ? { unread: true } : {}),
  };
}

async function handle(request: Request): Promise<Responses[keyof Responses]> {
  switch (request.type) {
    case "open": {
      const opened = openBook(request.bytes, request.name);
      books.get(request.bookId)?.document.destroy();
      books.set(request.bookId, opened);
      return { pageCount: opened.pageCount, title: opened.title, format: opened.format };
    }
    case "close": {
      books.get(request.bookId)?.document.destroy();
      books.delete(request.bookId);
      samples.delete(request.bookId);
      for (let i = drawn.length - 1; i >= 0; i--) {
        if (drawn[i].key.startsWith(request.bookId + ":")) drawn.splice(i, 1)[0].page.close();
      }
      return null;
    }
    case "image": {
      const page = draw(request.bookId, request.index);
      return { width: page.rgb.width, height: page.rgb.height, image: encodePng(page.rgb) };
    }
    case "page": {
      const model = await engine();
      const page = draw(request.bookId, request.index);
      const glyphs = request.glyphs ? deserializeGlyphs(request.glyphs) : null;
      let reading: Awaited<ReturnType<typeof readPage>> = { candidateCount: 0, boards: [] };
      let failed = false;
      try {
        reading = await readPage(page.rgb, { model, detail: page.detail, stretches: page.stretches });
      } catch (error) {
        // A recognition fault must never prevent reading the page itself.
        console.error("Diagram recognition failed", error);
        failed = true;
      }
      const { boards, unread } = finishBoards(reading, glyphs);
      if (request.collect) {
        const kept = samples.get(request.bookId) ?? [];
        for (const board of [...boards, ...unread]) {
          if (kept.length < GLYPH_BOARDS && board.meanConfidence >= 0.75) kept.push({ tiles: board.tiles, read: board.read });
        }
        samples.set(request.bookId, kept);
      }
      const { text, layer } = readLayer(page.page, page.scale);
      return {
        width: page.rgb.width,
        height: page.rgb.height,
        image: encodePng(page.rgb),
        candidateCount: reading.candidateCount,
        boards: [...boards, ...unread].map(summary),
        art: [
          ...boards.map((board) => artOf(page.rgb, board.rect, board.labels)),
          // A clear board that could not be read is shown so it can be set by hand.
          ...unread.map((board) => {
            const original = encodePng(crop(page.rgb, ...board.rect));
            return { original, background: original, sprites: {}, scores: {} };
          }),
        ],
        failed,
        text,
        layer,
        samples: samples.get(request.bookId)?.length ?? 0,
      };
    }
    case "learn": {
      const kept = samples.get(request.bookId) ?? [];
      samples.delete(request.bookId);
      const model = kept.length >= 6 ? learnGlyphs(kept) : {};
      const changed = Object.values(model).reduce((sum, group) => sum + (group.changed ?? 0), 0);
      return { model: Object.keys(model).length ? serializeGlyphs(model) : null, boards: kept.length, changed };
    }
    case "art": {
      const page = draw(request.bookId, request.index);
      return artOf(page.rgb, request.rect, request.rows.join("").split(""));
    }
  }
}

self.onmessage = async (event: MessageEvent<{ id: number; request: Request }>) => {
  const { id, request } = event.data;
  try {
    const result = await handle(request);
    // Several pictures can share one buffer; each buffer is transferred once.
    const transfer = new Set<Transferable>();
    const collect = (value: unknown) => {
      if (value instanceof Uint8Array) transfer.add(value.buffer);
      else if (value && typeof value === "object") Object.values(value).forEach(collect);
    };
    collect(result);
    self.postMessage({ id, result }, { transfer: [...transfer] });
  } catch (error) {
    const message = error instanceof BookError ? error.message : `The engine failed: ${(error as Error)?.message ?? error}`;
    self.postMessage({ id, error: message, known: error instanceof BookError });
  }
};
// Messages sent before this point were dropped; the reader waits for this.
self.postMessage({ listening: true });
