/** Books, page readings, artwork, corrections and analysis on this device. */
import { Chess } from "chess.js";
import type { Engine } from "../engine/client";
import { EngineError } from "../engine/client";
import { isValid, oppositeCheck } from "../engine/chessRules";
import { WHOLE_CUTOUT, type ArtResult, type BoardResult, type PageResult } from "../engine/protocol";
import { positionFen } from "../engine/fen";
import type { TextLayer } from "../engine/text";
import { readJson, updateJson, writeJson, type Store } from "./store";

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly detail: string,
  ) {
    super(detail);
  }
}

const MAX_BOOK = 300 * 1024 * 1024;
const FORMATS = new Set(["pdf", "epub", "mobi"]);
const PIECES = ["w", "b"].flatMap((colour) => [..."KQRBNP"].map((piece) => colour + piece));
/** Diagrams sampled before deciding how a book prints White and Black. */
const GLYPH_BOARDS = 32;
/** Pages read in the background to learn a book's artwork and glyphs. */
const SCAN_LIMIT = 80;
const GLYPH_VERSION = 2;
/** How pieces are cut from a diagram; a change re-reads pages and relearns the book's pieces. */
const ART_VERSION = 8;

export type BookRecord = {
  id: string;
  title: string;
  pageCount: number;
  format: string;
  initialPage: number;
  source: string;
  opened: number;
};
export type LibraryBook = Omit<BookRecord, "source">;

type Sprites = { pieces: Record<string, { file: string; score: number }>; scanned: boolean; art?: number };
type Scored = { sprites: Record<string, string>; scores: Record<string, number> };
type Correction = { rows?: string[]; orientation?: "white" | "black"; turn?: "w" | "b"; art?: { backgroundUrl: string; sprites: Record<string, string>; scores?: Record<string, number> }; updated?: number };
export type PageBoard = BoardResult & {
  id: string;
  originalUrl: string;
  backgroundUrl: string;
  sprites: Record<string, string>;
  spriteScores?: Record<string, number>;
  warnings: string[];
  recognizedFen?: string;
  corrected?: boolean;
  legacyIdConflict?: boolean;
};
export type PageRecord = {
  index: number;
  width: number;
  height: number;
  imageUrl: string;
  boards: PageBoard[];
  warnings: string[];
  text: string;
  hasText: boolean;
  textLayer: TextLayer["kind"];
  glyphs: number;
};

const ID = /^[a-f0-9]{20}$/;
const DIAGRAM = /^p(\d{1,5})-b(\d{1,3})$/;
const ROW = /^[1KQRBNPkqrbnp]{8}$/;

async function sha256(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes as BufferSource);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

const now = () => Date.now() / 1000;
/** A whole cutout from a square at least this light (about 190 of 255) is kept as it is. */
const TRUSTED_CUTOUT = WHOLE_CUTOUT + (1 - WHOLE_CUTOUT) * 0.75;
const emptyPool = (): Sprites => ({ pieces: {}, scanned: false, art: ART_VERSION });

/**
 * Each piece's picture for a diagram: its own cutout when that is whole and
 * cut from a plain square, otherwise the best one on offer. One cut from a
 * dark or hatched square can carry some of the square along, so a page's or
 * the book's cutout from a plain square is preferred to it. A cutout scoring
 * 0 is unknown, as from a correction saved before cutouts were scored.
 */
export function chooseSprites(own: Scored, others: Scored[]): Scored {
  const sprites: Record<string, string> = {};
  const scores: Record<string, number> = {};
  for (const source of [own, ...others]) {
    for (const [key, url] of Object.entries(source.sprites)) {
      const score = source.scores[key] ?? 0;
      if (key in sprites && (scores[key] >= TRUSTED_CUTOUT || score <= scores[key])) continue;
      sprites[key] = url;
      scores[key] = score;
    }
  }
  return { sprites, scores };
}
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export class LocalLibrary {
  private open = new Map<string, Promise<void>>();
  private locks = new Map<string, Promise<unknown>>();
  private scans = new Map<string, Promise<void>>();
  private readers = 0;
  private readerSeen = 0;

  constructor(
    private readonly store: Store,
    private readonly engine: Engine,
  ) {}

  /** Asset paths in the stored page records. */
  assetPrefix(bookId: string) {
    return `/api/books/${bookId}/assets/`;
  }

  private dir(bookId: string) {
    return `books/${bookId}`;
  }

  private serially<T>(key: string, step: () => Promise<T>): Promise<T> {
    const previous = this.locks.get(key) ?? Promise.resolve();
    const next = previous.then(step, step);
    this.locks.set(
      key,
      next.catch(() => undefined),
    );
    return next;
  }

  /** Mark work the reader is waiting on; background reading steps aside. */
  async reading<T>(work: () => Promise<T>): Promise<T> {
    this.readers++;
    this.readerSeen = performance.now();
    try {
      return await work();
    } finally {
      this.readers--;
      this.readerSeen = performance.now();
    }
  }

  private async yieldToReader(limit = 30_000) {
    const end = performance.now() + limit;
    while (performance.now() < end) {
      if (this.readers === 0 && performance.now() - this.readerSeen >= 1500) return;
      await sleep(100);
    }
  }

  async record(bookId: string): Promise<BookRecord> {
    if (!ID.test(bookId)) throw new ApiError(404, "Book not found");
    const record = await readJson<BookRecord | null>(this.store, `${this.dir(bookId)}/book.json`, null);
    if (!record) throw new ApiError(404, "Book not found");
    return record;
  }

  private async ensureOpen(bookId: string): Promise<void> {
    let opening = this.open.get(bookId);
    if (!opening) {
      opening = (async () => {
        const record = await this.record(bookId);
        const bytes = await this.store.read(record.source);
        if (!bytes) throw new ApiError(404, "The original book is not on this device.");
        await this.engine.call({ type: "open", bookId, bytes, name: record.source.split("/").pop()! }, [bytes.buffer]);
      })();
      this.open.set(bookId, opening);
      opening.catch(() => this.open.delete(bookId));
    }
    return opening;
  }

  async importBook(bytes: Uint8Array, name: string): Promise<LibraryBook> {
    const extension = (name.split(".").pop() ?? "").toLowerCase();
    if (!FORMATS.has(extension)) throw new ApiError(400, "Choose a PDF, EPUB, or MOBI file.");
    if (!bytes.length) throw new ApiError(400, "This file is empty. Choose another book.");
    if (bytes.length > MAX_BOOK) throw new ApiError(413, "Choose a book smaller than 300 MB.");
    const id = (await sha256(bytes)).slice(0, 20);
    const source = `${this.dir(id)}/source.${extension}`;
    let opened;
    try {
      opened = await this.engine.call({ type: "open", bookId: id, bytes: bytes.slice(), name });
    } catch (error) {
      throw new ApiError(400, error instanceof EngineError && error.known ? error.message : "Could not read this book. Choose a PDF, EPUB, or unprotected MOBI file.");
    }
    this.open.set(id, Promise.resolve());
    if (!(await this.store.exists(source))) await this.store.write(source, bytes);
    const title = opened.title.replace(/_/g, " ");
    const previous = await readJson<BookRecord | null>(this.store, `${this.dir(id)}/book.json`, null);
    const record: BookRecord = {
      id,
      title: previous?.title ?? title,
      pageCount: opened.pageCount,
      format: opened.format,
      initialPage: 0,
      source,
      opened: now(),
    };
    await writeJson(this.store, `${this.dir(id)}/book.json`, record);
    void this.scanArtwork(id);
    return this.publicRecord(record);
  }

  private async publicRecord(record: BookRecord): Promise<LibraryBook> {
    const progress = await readJson<{ page?: number }>(this.store, `${this.dir(record.id)}/progress.json`, {});
    const { source: _, ...rest } = record;
    return { ...rest, ...(progress.page !== undefined ? { initialPage: progress.page } : {}) };
  }

  /** Books opened before, most recent first, so none needs importing twice. */
  async listBooks(): Promise<LibraryBook[]> {
    const books: LibraryBook[] = [];
    for (const id of await this.store.list("books")) {
      if (!ID.test(id)) continue;
      const record = await readJson<BookRecord | null>(this.store, `${this.dir(id)}/book.json`, null);
      if (!record || !(await this.store.exists(record.source))) continue;
      books.push(await this.publicRecord(record));
    }
    return books.sort((a, b) => b.opened - a.opened);
  }

  async mostRecentBook(): Promise<LibraryBook | null> {
    return (await this.listBooks())[0] ?? null;
  }

  async bookMetadata(bookId: string): Promise<LibraryBook> {
    await this.record(bookId);
    const record = await updateJson<BookRecord>(this.store, `${this.dir(bookId)}/book.json`, {} as BookRecord, (data) => ({ ...data, opened: now() }));
    void this.scanArtwork(bookId);
    return this.publicRecord(record);
  }

  async saveProgress(bookId: string, page: number) {
    const record = await this.record(bookId);
    if (!Number.isInteger(page) || page < 0 || page >= record.pageCount) throw new ApiError(400, "Page not found");
    const progress = { page, updated: now() };
    await writeJson(this.store, `${this.dir(bookId)}/progress.json`, progress);
    return progress;
  }

  private async bookArtwork(bookId: string): Promise<Sprites> {
    const pool = await readJson<Sprites>(this.store, `${this.dir(bookId)}/sprites.json`, emptyPool());
    return pool.art === ART_VERSION ? pool : emptyPool();
  }

  async rememberArtwork(bookId: string, recovered: Scored[]) {
    if (!recovered.length) return;
    await updateJson<Sprites>(this.store, `${this.dir(bookId)}/sprites.json`, emptyPool(), (stored) => {
      // Pieces cut by an older method are scored differently; start again.
      const pool = stored.art === ART_VERSION ? stored : emptyPool();
      pool.pieces ??= {};
      for (const art of recovered) {
        for (const [key, name] of Object.entries(art.sprites)) {
          const score = art.scores[key] ?? 0;
          if (!(key in pool.pieces) || score > pool.pieces[key].score) pool.pieces[key] = { file: name, score };
        }
      }
      return pool;
    });
  }

  /** What the book has taught about its own printing, and which lesson this is. */
  private async bookGlyphs(bookId: string): Promise<[number, string | null]> {
    const info = await readJson<{ generation?: number }>(this.store, `${this.dir(bookId)}/glyphs.json`, {});
    const generation = info.generation ?? 0;
    if (!generation) return [0, null];
    const model = await this.store.read(`${this.dir(bookId)}/glyphs-model.json`);
    return model ? [generation, new TextDecoder().decode(model)] : [0, null];
  }

  async artworkStatus(bookId: string) {
    await this.record(bookId);
    const pool = await this.bookArtwork(bookId);
    const found = PIECES.filter((key) => key in (pool.pieces ?? {}));
    return {
      pieces: found,
      missing: PIECES.filter((key) => !found.includes(key)),
      scanning: this.scans.has(bookId),
      glyphs: (await this.bookGlyphs(bookId))[0],
    };
  }

  /** Read pages in the background to learn how this book prints its pieces. */
  scanArtwork(bookId: string): Promise<void> {
    const running = this.scans.get(bookId);
    if (running) return running;
    const dir = this.dir(bookId);
    const work = (async () => {
      const pool = await this.bookArtwork(bookId);
      const info = await readJson<{ learner?: number; generation?: number; last?: number }>(this.store, `${dir}/glyphs.json`, {});
      const learned = info.learner === GLYPH_VERSION;
      const complete = async () => {
        const pieces = (await this.bookArtwork(bookId)).pieces ?? {};
        return PIECES.every((key) => key in pieces);
      };
      if (learned && (pool.scanned || PIECES.every((key) => key in (pool.pieces ?? {})))) return;
      const count = (await this.record(bookId)).pageCount;
      // Spread samples across the whole book rather than its front matter.
      const order = [...new Set(Array.from({ length: Math.min(SCAN_LIMIT, count) }, (_, step) => Math.floor((((step + 1) * 0.6180339887) % 1) * count)))];
      const sampled: number[] = [];
      let samples = 0;
      for (const index of order) {
        sampled.push(index);
        await this.yieldToReader();
        try {
          samples = await this.processPage(bookId, index, !learned).then((page) => page.samples ?? samples);
        } catch (error) {
          if (error instanceof ApiError) continue;
          throw error;
        }
        if ((await complete()) && (learned || samples >= GLYPH_BOARDS)) break;
      }
      if (!learned) {
        const result = await this.engine.call({ type: "learn", bookId });
        const before = await readJson<{ generation?: number; last?: number }>(this.store, `${dir}/glyphs.json`, {});
        let last = Math.max(before.generation ?? 0, before.last ?? 0);
        let generation = 0;
        if (result.model) {
          generation = last = last + 1;
          await this.store.write(`${dir}/glyphs-model.json`, new TextEncoder().encode(result.model));
        }
        await writeJson(this.store, `${dir}/glyphs.json`, { generation, last, learner: GLYPH_VERSION, boards: result.boards, changed: result.changed });
        if (result.model) {
          // Cutouts gathered so far may be filed under the wrong side.
          await writeJson(this.store, `${dir}/sprites.json`, emptyPool());
          for (const index of sampled) {
            await this.yieldToReader();
            try {
              await this.processPage(bookId, index);
            } catch (error) {
              if (!(error instanceof ApiError)) throw error;
            }
            if (await complete()) break;
          }
        }
      }
      await updateJson<Sprites>(this.store, `${dir}/sprites.json`, emptyPool(), (data) => ({ ...(data.art === ART_VERSION ? data : emptyPool()), scanned: true }));
    })()
      .catch((error) => console.error(`Artwork scan failed for ${bookId}`, error))
      .finally(() => this.scans.delete(bookId));
    this.scans.set(bookId, work);
    return work;
  }

  /** The printed page alone, drawn without waiting for its diagrams to be read. */
  async pageImage(bookId: string, index: number): Promise<string> {
    const record = await this.record(bookId);
    if (!(index >= 0 && index < record.pageCount)) throw new ApiError(404, "Page not found");
    const path = `${this.dir(bookId)}/assets/page-${index}.png`;
    if (await this.store.exists(path)) return path;
    return this.serially(`${bookId}:${index}:image`, async () => {
      if (await this.store.exists(path)) return path;
      await this.ensureOpen(bookId);
      try {
        const drawn = await this.engine.call({ type: "image", bookId, index });
        await this.store.write(path, drawn.image);
      } catch (error) {
        throw new ApiError(400, "This page could not be rendered. Try another page or book.");
      }
      return path;
    });
  }

  /** Recognise one page, or return what was recognised before. */
  async processPage(bookId: string, index: number, collect = false): Promise<PageRecord & { samples?: number }> {
    const record = await this.record(bookId);
    if (!(index >= 0 && index < record.pageCount)) throw new ApiError(404, "Page not found");
    const dir = this.dir(bookId);
    const cachedPath = `${dir}/page-${index}-v${ART_VERSION}.json`;
    return this.serially(`${bookId}:${index}`, async () => {
      const [generation, model] = await this.bookGlyphs(bookId);
      if (!collect) {
        const cached = await readJson<PageRecord | null>(this.store, cachedPath, null);
        // A page read before the book's glyphs were learned is read again.
        if (cached && (cached.glyphs ?? 0) === generation) return cached;
      }
      await this.ensureOpen(bookId);
      let result: PageResult;
      try {
        result = await this.engine.call({ type: "page", bookId, index, glyphs: model, collect });
      } catch (error) {
        if (error instanceof EngineError && !error.known) console.error(error);
        throw new ApiError(400, "This page could not be rendered. Try another page or book.");
      }
      const assets = `${dir}/assets`;
      const imageName = `page-${index}.png`;
      await this.serially(`${bookId}:${index}:image`, async () => {
        if (!(await this.store.exists(`${assets}/${imageName}`))) await this.store.write(`${assets}/${imageName}`, result.image);
      });
      const prefix = this.assetPrefix(bookId);
      const boards: PageBoard[] = [];
      const warnings: string[] = [];
      if (result.failed) warnings.push("Diagrams could not be read on this page. You can still read the page.");
      else {
        const ids = await this.identifyDiagrams(bookId, index, result.boards, result.width, result.height);
        const missed = result.candidateCount - result.boards.length;
        if (missed > 0) {
          warnings.push(
            `${missed} possible diagram${missed !== 1 ? "s" : ""} could not be read confidently and ${missed !== 1 ? "are" : "is"} not playable yet.`,
          );
        }
        const confident: Scored[] = [];
        for (const [k, board] of result.boards.entries()) {
          const id = ids[k];
          const art = result.art[k];
          if (board.unread) {
            const name = `${id}-v${ART_VERSION}${generation ? `g${generation}` : ""}-original.png`;
            await this.store.write(`${assets}/${name}`, art.original);
            boards.push({
              ...board,
              id,
              originalUrl: prefix + name,
              backgroundUrl: prefix + name,
              sprites: {},
              warnings: [
                board.kingless
                  ? "This diagram has no kings, so it cannot be played as printed. Add the kings with Correct position to play it."
                  : "This diagram could not be read. Set the pieces with Correct position to play it.",
              ],
            });
            continue;
          }
          const saved = await this.saveArt(bookId, art, `${id}-v${ART_VERSION}${generation ? `g${generation}` : ""}`);
          if (!board.needsReview) confident.push(saved);
          const boardWarnings = board.turnSource === "unknown" ? ["White is assumed to move; change the turn if the book says otherwise."] : [];
          boardWarnings.push("Castling and en passant are not inferred from a diagram. Board orientation assumes White at the bottom.");
          if (board.needsReview) boardWarnings.push("Some pieces are uncertain. Check the position before playing.");
          boards.push({
            ...board,
            id,
            originalUrl: prefix + saved.originalUrl,
            backgroundUrl: prefix + saved.backgroundUrl,
            sprites: Object.fromEntries(Object.entries(saved.sprites).map(([key, name]) => [key, prefix + name])),
            spriteScores: saved.scores,
            warnings: boardWarnings,
          });
        }
        // All diagrams on a page share a style in most books, so a broken cutout borrows a neighbour's.
        const scored = boards.map((board) => ({ sprites: board.sprites, scores: board.spriteScores ?? {} }));
        for (const [k, board] of boards.entries()) {
          if (board.unread) continue;
          const chosen = chooseSprites(scored[k], scored.filter((_, j) => j !== k));
          board.sprites = chosen.sprites;
          board.spriteScores = chosen.scores;
        }
        // Only confident readings teach the book-wide set of pieces.
        await this.rememberArtwork(bookId, confident);
      }
      await writeJson(this.store, `${dir}/page-${index}-text.json`, result.layer);
      const page: PageRecord = {
        index,
        width: result.width,
        height: result.height,
        imageUrl: prefix + imageName,
        boards,
        warnings,
        text: result.text,
        hasText: Boolean(result.text.trim()),
        textLayer: result.layer.kind,
        glyphs: generation,
      };
      await writeJson(this.store, cachedPath, page);
      // Cutouts from the reading this one replaces are no longer referenced.
      const current = new RegExp(`^p${index}-b\\d+-v${ART_VERSION}${generation ? `g${generation}` : ""}-`);
      const any = new RegExp(`^p${index}-b\\d+-v\\d+(g\\d+)?-`);
      for (const name of await this.store.list(assets)) {
        if (any.test(name) && !current.test(name)) await this.store.remove(`${assets}/${name}`);
      }
      for (let version = 1; version < ART_VERSION; version++) {
        if (await this.store.exists(`${dir}/page-${index}-v${version}.json`)) await this.store.remove(`${dir}/page-${index}-v${version}.json`);
      }
      return { ...page, samples: result.samples };
    });
  }

  private async saveArt(bookId: string, art: ArtResult, prefix: string) {
    const assets = `${this.dir(bookId)}/assets`;
    const originalUrl = `${prefix}-original.png`;
    const backgroundUrl = `${prefix}-background.png`;
    await this.store.write(`${assets}/${originalUrl}`, art.original);
    await this.store.write(`${assets}/${backgroundUrl}`, art.background);
    const sprites: Record<string, string> = {};
    for (const [key, png] of Object.entries(art.sprites)) {
      sprites[key] = `${prefix}-${key}.png`;
      await this.store.write(`${assets}/${sprites[key]}`, png);
    }
    return { originalUrl, backgroundUrl, sprites, scores: art.scores };
  }

  /** Keep diagram IDs attached to locations when recognition is refreshed. */
  private async identifyDiagrams(bookId: string, index: number, boards: BoardResult[], width: number, height: number): Promise<string[]> {
    const path = `${this.dir(bookId)}/page-${index}-diagram-ids.json`;
    type Registry = { locations: Record<string, number[]>; reserved: string[]; legacyConflicts: string[] };
    const registry = await readJson<Registry>(this.store, path, { locations: {}, reserved: [], legacyConflicts: [] });
    const normal = ([x, y, w, h]: number[]) => [x / width, y / height, w / width, h / height];
    const overlap = ([x, y, w, h]: number[], [a, b, c, d]: number[]) => {
      const inter = Math.max(0, Math.min(x + w, a + c) - Math.max(x, a)) * Math.max(0, Math.min(y + h, b + d) - Math.max(y, b));
      return inter / (w * h + c * d - inter);
    };
    const { locations } = registry;
    const reserved = new Set(registry.reserved);
    const rects = boards.map((board) => normal(board.rect));
    const matches = rects.map((rect) => Object.keys(locations).filter((key) => overlap(rect, locations[key]) >= 0.6));
    const counts = Object.fromEntries(Object.keys(locations).map((key) => [key, matches.filter((options) => options.includes(key)).length]));
    const ambiguous = new Set(matches.flatMap((options) => options.filter((key) => options.length !== 1 || counts[key] !== 1)));
    for (const key of ambiguous) delete locations[key];
    let next = Math.max(-1, ...[...reserved].map((key) => Number(key.split("-b").pop()))) + 1;
    const ids = boards.map((_, k) => {
      const options = matches[k];
      const key = options.length === 1 && !ambiguous.has(options[0]) ? options[0] : `p${index}-b${next++}`;
      reserved.add(key);
      locations[key] = rects[k];
      return key;
    });
    registry.reserved = [...reserved].sort();
    await writeJson(this.store, path, registry);
    return ids;
  }

  /** A recognised page with everything remembered about the book applied. */
  async pageView(bookId: string, index: number): Promise<PageRecord> {
    const { samples: _, ...processed } = await this.processPage(bookId, index);
    const page = structuredClone(processed) as PageRecord;
    const prefix = this.assetPrefix(bookId);
    page.imageUrl = `/api/books/${bookId}/pages/${index}/image`;
    const pieces = Object.entries((await this.bookArtwork(bookId)).pieces ?? {});
    const shared: Scored = {
      sprites: Object.fromEntries(pieces.map(([key, entry]) => [key, prefix + entry.file])),
      scores: Object.fromEntries(pieces.map(([key, entry]) => [key, entry.score])),
    };
    return this.applyCorrections(bookId, prefix, page, shared);
  }

  async pageText(bookId: string, index: number): Promise<TextLayer> {
    await this.processPage(bookId, index);
    return readJson<TextLayer>(this.store, `${this.dir(bookId)}/page-${index}-text.json`, { kind: "none", words: [] });
  }

  /** Overlay saved corrections and shared book artwork on a recognised page. */
  private async applyCorrections(bookId: string, prefix: string, page: PageRecord, shared: Scored) {
    const corrections = await readJson<Record<string, Correction>>(this.store, `${this.dir(bookId)}/corrections.json`, {});
    for (const board of page.boards) {
      board.sprites = chooseSprites({ sprites: board.sprites, scores: board.spriteScores ?? {} }, [shared]).sprites;
      delete board.spriteScores;
      const saved = corrections[board.id];
      if (!saved) continue;
      const rows = saved.rows ?? board.rows;
      const orientation = saved.orientation ?? board.orientation;
      const turn = saved.turn ?? board.fen.split(" ")[1];
      board.recognizedFen = board.fen;
      board.fen = positionFen(rows.join("").split(""), orientation, turn);
      board.orientation = orientation;
      if (saved.turn) board.turnSource = "reader" as BoardResult["turnSource"];
      if (saved.rows) {
        Object.assign(board, { rows, corrected: true, needsReview: false, unread: false, uncertain: [] });
        if (saved.art) {
          board.backgroundUrl = prefix + saved.art.backgroundUrl;
          // Recognised cutouts may carry the mistake being corrected, so they are not offered.
          const corrected = { sprites: Object.fromEntries(Object.entries(saved.art.sprites).map(([key, name]) => [key, prefix + name])), scores: saved.art.scores ?? {} };
          // They still stand in for a piece the correction could not cut out.
          board.sprites = { ...board.sprites, ...chooseSprites(corrected, [shared]).sprites };
        }
      } else if (saved.orientation) board.corrected = true;
      board.warnings = (board.warnings ?? []).filter(
        (warning) => !(saved.turn && warning.startsWith("White is assumed")) && !(saved.rows && warning.startsWith("Some pieces are uncertain")),
      );
    }
    return page;
  }

  private pageOf(diagramId: string): number {
    const match = DIAGRAM.exec(diagramId);
    if (!match) throw new ApiError(404, "Diagram not found");
    return Number(match[1]);
  }

  private async recognised(bookId: string, diagramId: string) {
    const page = await this.processPage(bookId, this.pageOf(diagramId));
    const board = page.boards.find((item) => item.id === diagramId);
    if (!board) throw new ApiError(404, "Diagram not found");
    return { page, board };
  }

  private async corrected(bookId: string, diagramId: string) {
    const view = await this.pageView(bookId, this.pageOf(diagramId));
    return view.boards.find((item) => item.id === diagramId)!;
  }

  /** A playable FEN for these squares, or a reader-facing reason it is not. */
  checkedFen(rows: string[], orientation: string, turn: string): string {
    const labels = rows.join("").split("");
    for (const [king, name] of [["K", "white"], ["k", "black"]]) {
      const count = labels.filter((label) => label === king).length;
      if (count !== 1) throw new ApiError(400, `The position needs exactly one ${name} king; it has ${count}.`);
    }
    const fen = positionFen(labels, orientation, turn);
    const placement = fen.split(" ")[0].split("/");
    if (/[Pp]/.test(placement[0]) || /[Pp]/.test(placement[7])) {
      throw new ApiError(400, "A pawn cannot stand on the first or last rank. Check the pieces, or flip the board.");
    }
    if (oppositeCheck(fen)) throw new ApiError(400, "The side that just moved is in check. Change the side to move.");
    if (!isValid(fen)) throw new ApiError(400, "This position is not legal. Check the pieces against the page.");
    return fen;
  }

  async correctDiagram(bookId: string, diagramId: string, body: { rows?: string[] | null; orientation?: "white" | "black" | null; turn?: "w" | "b" | null }) {
    const dir = this.dir(bookId);
    await this.record(bookId);
    const { page, board } = await this.recognised(bookId, diagramId);
    const corrections = await readJson<Record<string, Correction>>(this.store, `${dir}/corrections.json`, {});
    const saved: Correction = { ...(corrections[diagramId] ?? {}) };
    if (body.rows != null) {
      if (body.rows.length !== 8 || !body.rows.every((row) => ROW.test(row))) throw new ApiError(400, "Each row needs eight squares.");
      saved.rows = body.rows;
    }
    if (body.orientation != null) saved.orientation = body.orientation;
    if (body.turn != null) saved.turn = body.turn;
    const rows = saved.rows ?? board.rows;
    const orientation = saved.orientation ?? board.orientation;
    const turn = saved.turn ?? board.fen.split(" ")[1];
    // Squares the reader vouches for must make a playable position.
    if (saved.rows || !board.unread) this.checkedFen(rows, orientation, turn);
    if (body.rows != null) {
      await this.ensureOpen(bookId);
      const art = await this.engine.call({ type: "art", bookId, index: page.index, rect: board.rect, rows: body.rows });
      const token = Math.random().toString(16).slice(2, 8);
      const stored = await this.saveArt(bookId, art, `${diagramId}-c${token}`);
      // A position the reader confirmed is the best source of book artwork.
      await this.rememberArtwork(bookId, [stored]);
      saved.art = { backgroundUrl: stored.backgroundUrl, sprites: stored.sprites, scores: stored.scores };
    }
    saved.updated = now();
    await updateJson<Record<string, Correction>>(this.store, `${dir}/corrections.json`, {}, (data) => ({ ...data, [diagramId]: saved }));
    return this.corrected(bookId, diagramId);
  }

  async restoreDiagram(bookId: string, diagramId: string) {
    await this.recognised(bookId, diagramId);
    await updateJson<Record<string, Correction>>(this.store, `${this.dir(bookId)}/corrections.json`, {}, (data) => {
      const { [diagramId]: _, ...rest } = data;
      return rest;
    });
    return this.corrected(bookId, diagramId);
  }

  async pageAnalysis(bookId: string, index: number) {
    const placements = Object.fromEntries((await this.pageView(bookId, index)).boards.map((board) => [board.id, board.fen.split(" ")[0]]));
    const stored = await readJson<Record<string, Record<string, { rootFen: string }>>>(this.store, `${this.dir(bookId)}/analysis.json`, {});
    // Analysis of a position that has since been corrected no longer applies.
    const analysis: Record<string, Record<string, unknown>> = {};
    for (const [key, trees] of Object.entries(stored)) {
      if (!(key in placements)) continue;
      analysis[key] = Object.fromEntries(Object.entries(trees).filter(([, tree]) => tree.rootFen.split(" ")[0] === placements[key]));
    }
    return { analysis };
  }

  async saveAnalysis(bookId: string, diagramId: string, body: { rootFen: string; nodes: { id: string; parent?: string | null; uci: string }[]; current?: string | null }) {
    await this.recognised(bookId, diagramId);
    const board = await this.corrected(bookId, diagramId);
    let root: Chess;
    try {
      root = new Chess(body.rootFen, { skipValidation: true });
    } catch {
      throw new ApiError(400, "The analysis does not start from a readable position.");
    }
    const [placement, turn, castling, ep] = root.fen().split(" ");
    if (placement !== board.fen.split(" ")[0] || castling !== "-" || ep !== "-") {
      throw new ApiError(409, "This diagram has changed. Reload the page before saving analysis.");
    }
    if (!Array.isArray(body.nodes) || body.nodes.length > 2000) throw new ApiError(400, "This analysis is too long.");
    const nodes = buildAnalysis(root.fen(), body.nodes);
    const current = nodes.some((node) => node.id === body.current) ? body.current : null;
    const tree = { rootFen: root.fen(), nodes, current, updated: now() };
    await updateJson<Record<string, Record<string, unknown>>>(this.store, `${this.dir(bookId)}/analysis.json`, {}, (data) => {
      const trees = { ...(data[diagramId] ?? {}) };
      if (nodes.length) trees[turn] = tree;
      else delete trees[turn];
      if (Object.keys(trees).length) data[diagramId] = trees;
      else delete data[diagramId];
      return data;
    });
    return tree;
  }
}

/** Replay a proposed move tree; every SAN and FEN is derived here. */
export function buildAnalysis(rootFen: string, moves: { id: string; parent?: string | null; uci: string }[]) {
  const given = new Map<string, { id: string; parent?: string | null; uci: string }>();
  for (const move of moves) {
    if (!/^[A-Za-z0-9_-]{1,40}$/.test(String(move.id)) || !/^[a-h][1-8][a-h][1-8][qrbn]?$/.test(String(move.uci))) {
      throw new ApiError(400, "An analysis move is not readable.");
    }
    if (given.has(move.id)) throw new ApiError(400, "Analysis moves need distinct identifiers.");
    given.set(move.id, move);
  }
  const positions = new Map<string, string>();
  const built = new Map<string, { id: string; parent: string | null; uci: string; san: string; fen: string }>();
  const resolve = (key: string, depth = 0): string => {
    const known = positions.get(key);
    if (known) return known;
    const move = given.get(key)!;
    if (depth > 600) throw new ApiError(400, "This line of analysis is too long.");
    let fen: string;
    if (move.parent == null) fen = rootFen;
    else if (!given.has(move.parent) || move.parent === key) throw new ApiError(400, "An analysis move refers to a position that is missing.");
    else fen = resolve(move.parent, depth + 1);
    const board = new Chess(fen, { skipValidation: true });
    let san: string;
    try {
      san = board.move({ from: move.uci.slice(0, 2), to: move.uci.slice(2, 4), promotion: move.uci[4] }).san;
    } catch {
      throw new ApiError(400, "An analysis move is not legal from its position.");
    }
    positions.set(key, board.fen());
    built.set(key, { id: key, parent: move.parent ?? null, uci: move.uci, san, fen: board.fen() });
    return board.fen();
  };
  for (const move of moves) resolve(move.id);
  return moves.map((move) => built.get(move.id)!);
}
