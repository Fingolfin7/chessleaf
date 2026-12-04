import type { Diagram } from "./Board";

export type LibraryBook = {
  id: string;
  title: string;
  pageCount: number;
  format?: string;
  initialPage?: number;
};

export type ReaderPage = {
  width: number;
  height: number;
  imageUrl: string;
  boards: (Diagram & {
    needsReview?: boolean;
    turnSource?: string;
    warnings?: string[];
  })[];
  warnings?: string[];
  glyphs?: number;
};
