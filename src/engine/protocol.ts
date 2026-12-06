/** Messages between the reader and the engine worker. */
import type { TextLayer } from "./text";
import type { Rect } from "./recognition";

export type BoardResult = {
  rect: Rect;
  rows: string[];
  fen: string;
  confidence: number;
  meanConfidence: number;
  orientation: "white" | "black";
  turnSource: "check" | "unknown";
  needsReview: boolean;
  uncertain: string[];
  unread?: boolean;
  /** Unread only because the diagram has no kings; its pieces were read. */
  kingless?: boolean;
};

/** Cutouts at least this whole are trusted as they are; their scores run from here to 1. */
export const WHOLE_CUTOUT = 0.6;

export type ArtResult = {
  original: Uint8Array;
  background: Uint8Array;
  sprites: Record<string, Uint8Array>;
  scores: Record<string, number>;
};

export type PageResult = {
  width: number;
  height: number;
  /** The printed page as PNG. */
  image: Uint8Array;
  candidateCount: number;
  boards: BoardResult[];
  /** Artwork for each of ``boards`` in order; an unread board has only its original. */
  art: ArtResult[];
  /** Recognition failed; the page itself is still readable. */
  failed: boolean;
  text: string;
  layer: TextLayer;
  /** Diagrams kept so far for learning this book's glyphs. */
  samples: number;
};

export type Request =
  | { type: "open"; bookId: string; bytes: Uint8Array; name: string }
  | { type: "close"; bookId: string }
  | { type: "image"; bookId: string; index: number }
  | { type: "page"; bookId: string; index: number; glyphs: string | null; collect: boolean }
  | { type: "learn"; bookId: string }
  | { type: "art"; bookId: string; index: number; rect: Rect; rows: string[] };

export type Responses = {
  open: { pageCount: number; title: string; format: string };
  close: null;
  image: { width: number; height: number; image: Uint8Array };
  page: PageResult;
  learn: { model: string | null; boards: number; changed: number };
  art: ArtResult;
};
