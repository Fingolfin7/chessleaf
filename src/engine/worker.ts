/// <reference lib="webworker" />
/**
 * The engine worker: draws pages, reads their diagrams with the board model
 * and cuts movable artwork, away from the reader's thread.
 */
import { BookError, encodePng, openBook, renderPage, type OpenBook, type RenderedPage } from "./book";
import { BOARD_SIDE, type BoardModel } from "./boardModel";
import { connectBoardModel } from "./inferenceClient";
import type { ArtResult, BoardResult, Request, Responses } from "./protocol";
import type { Board, Labels, PageReading } from "./recognition";
import { readLayer } from "./text";

const books = new Map<string, OpenBook>();
type Drawn = { key: string; page: RenderedPage; users: number };
const drawn: Drawn[] = [];
let model: BoardModel;

function trimDrawn() {
  for (let i = drawn.length - 1; i >= 2; i--)
    if (!drawn[i].users) drawn.splice(i, 1)[0].page.close();
}

/** Heavy page work is serialized. Picture requests bypass this queue. */
let recognitionQueue: Promise<unknown> = Promise.resolve();
async function recognise<T>(signal: AbortSignal, work: () => Promise<T>): Promise<T> {
  const next = recognitionQueue.then(() => {
    signal.throwIfAborted();
    return work();
  });
  recognitionQueue = next.catch(() => undefined);
  return next;
}

async function recognition() {
  const { initCV } = await import("./cv");
  await initCV();
  return import("./recognition");
}

function book(bookId: string): OpenBook {
  const found = books.get(bookId);
  if (!found) throw new BookError("The book is not open. Reopen it from the library.");
  return found;
}

async function withPage<T>(bookId: string, index: number, use: (page: RenderedPage) => T | Promise<T>): Promise<T> {
  const key = `${bookId}:${index}`;
  const position = drawn.findIndex((entry) => entry.key === key);
  let entry: Drawn;
  if (position >= 0) entry = drawn.splice(position, 1)[0];
  else {
    const opened = book(bookId);
    if (!(index >= 0 && index < opened.pageCount)) throw new BookError("Page not found");
    entry = { key, page: renderPage(opened, index), users: 0 };
  }
  drawn.unshift(entry);
  entry.users++;
  trimDrawn();
  try {
    return await use(entry.page);
  } finally {
    entry.users--;
    trimDrawn();
  }
}

/** The board drawn afresh at its frame, cut along the model's silhouettes. */
function artOf(page: RenderedPage, rect: Board["rect"], labels: Labels, mask: Uint8Array | null, reader: typeof import("./recognition")): ArtResult {
  const art = reader.boardArt(page.square(rect, reader.artSquare(rect) * 8), labels, mask);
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

async function handle(request: Request, signal: AbortSignal): Promise<Responses[keyof Responses]> {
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
    case "image":
      return withPage(request.bookId, request.index, (page) => page.picture());
    case "page":
      return recognise(signal, async () => {
        const reader = await recognition();
        signal.throwIfAborted();
        return withPage(request.bookId, request.index, async (page) => {
          let reading: PageReading = { candidateCount: 0, boards: [] };
          let failed = false;
          try {
            reading = await reader.readPage(page.rgb, {
              model: async (image) => {
                signal.throwIfAborted();
                const look = await model(image);
                signal.throwIfAborted();
                return look;
              },
              draw: page.square,
              stretches: page.stretches,
            });
          } catch (error) {
            signal.throwIfAborted();
            console.error("Diagram recognition failed", error);
            failed = true;
          }
          const { boards, unread } = reader.finishBoards(reading, null);
          const { text, layer } = readLayer(page.page, page.scale);
          return {
            width: page.rgb.width,
            height: page.rgb.height,
            candidateCount: reading.candidateCount,
            boards: [...boards, ...unread].map(summary),
            art: [
              ...boards.map((board) => artOf(page, board.rect, board.labels, board.mask, reader)),
              ...unread.map((board) => {
                const original = encodePng(page.square(board.rect, reader.artSquare(board.rect) * 8));
                return { original, background: original, sprites: {}, scores: {} };
              }),
            ],
            failed,
            text,
            layer,
          };
        });
      });
    case "art":
      return recognise(signal, async () => {
        const reader = await recognition();
        return withPage(request.bookId, request.index, async (page) => {
          const { mask } = await model(page.square(request.rect, BOARD_SIDE));
          return artOf(page, request.rect, request.rows.join("").split(""), mask, reader);
        });
      });
  }
}

const requests = new Map<number, AbortController>();
self.onmessage = async (event: MessageEvent<{ id: number; request: Request } | { cancel: number } | { inference: MessagePort }>) => {
  if ("inference" in event.data) {
    model = connectBoardModel(event.data.inference);
    return;
  }
  if ("cancel" in event.data) {
    requests.get(event.data.cancel)?.abort();
    return;
  }
  const { id, request } = event.data;
  const controller = new AbortController();
  requests.set(id, controller);
  try {
    const result = await handle(request, controller.signal);
    controller.signal.throwIfAborted();
    // Several pictures can share one buffer; each buffer is transferred once.
    const transfer = new Set<Transferable>();
    const collect = (value: unknown) => {
      if (value instanceof Uint8Array) transfer.add(value.buffer);
      else if (value && typeof value === "object") Object.values(value).forEach(collect);
    };
    collect(result);
    self.postMessage({ id, result }, { transfer: [...transfer] });
  } catch (error) {
    if (controller.signal.aborted) return;
    const message = error instanceof BookError ? error.message : `The engine failed: ${(error as Error)?.message ?? error}`;
    self.postMessage({ id, error: message, known: error instanceof BookError });
  } finally {
    requests.delete(id);
  }
};
// Messages sent before this point were dropped; the reader waits for this.
self.postMessage({ listening: true });
