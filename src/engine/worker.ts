/// <reference lib="webworker" />
/**
 * The engine worker: draws pages, reads their diagrams with the board model
 * and cuts movable artwork, away from the reader's thread.
 */
// The board model is built by tools/piece-model (export.py --mask) and kept
// out of git; see HANDOFF.md.
import modelUrl from "../../models/piecenet.onnx?url";
import ortWasmUrl from "../../node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.wasm?url";
import { BookError, encodePng, openBook, renderPage, type OpenBook, type RenderedPage } from "./book";
import { BOARD_SIDE, loadBoardModel, type BoardModel } from "./boardModel";
import { initCV } from "./cv";
import type { ArtResult, BoardResult, Request, Responses } from "./protocol";
import { artSquare, boardArt, finishBoards, readPage, type Board, type Labels } from "./recognition";
import { readLayer } from "./text";

let ready: Promise<BoardModel> | null = null;
function engine(): Promise<BoardModel> {
  ready ??= (async () => {
    await initCV();
    return loadBoardModel(modelUrl, ortWasmUrl);
  })();
  return ready;
}

const books = new Map<string, OpenBook>();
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

/** The board drawn afresh at its frame, cut along the model's silhouettes. */
function artOf(page: RenderedPage, rect: Board["rect"], labels: Labels, mask: Uint8Array | null): ArtResult {
  const art = boardArt(page.square(rect, artSquare(rect) * 8), labels, mask);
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
    ...(board.kingless ? { kingless: true } : {}),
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
      let reading: Awaited<ReturnType<typeof readPage>> = { candidateCount: 0, boards: [] };
      let failed = false;
      try {
        reading = await readPage(page.rgb, { model, draw: page.square, stretches: page.stretches });
      } catch (error) {
        // A recognition fault must never prevent reading the page itself.
        console.error("Diagram recognition failed", error);
        failed = true;
      }
      // The model reads each book as it is printed; there are no per-book glyphs to apply.
      const { boards, unread } = finishBoards(reading, null);
      const { text, layer } = readLayer(page.page, page.scale);
      return {
        width: page.rgb.width,
        height: page.rgb.height,
        image: encodePng(page.rgb),
        candidateCount: reading.candidateCount,
        boards: [...boards, ...unread].map(summary),
        art: [
          ...boards.map((board) => artOf(page, board.rect, board.labels, board.mask)),
          // A clear board that could not be read is shown so it can be set by hand.
          ...unread.map((board) => {
            const original = encodePng(page.square(board.rect, artSquare(board.rect) * 8));
            return { original, background: original, sprites: {}, scores: {} };
          }),
        ],
        failed,
        text,
        layer,
        samples: 0,
      };
    }
    case "learn":
      // Per-book glyph learning belonged to the old tile reader.
      return { model: null, boards: 0, changed: 0 };
    case "art": {
      // Pieces placed or corrected by hand: cut along the model's silhouettes for that frame.
      const model = await engine();
      const page = draw(request.bookId, request.index);
      const { mask } = await model(page.square(request.rect, BOARD_SIDE));
      return artOf(page, request.rect, request.rows.join("").split(""), mask);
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
