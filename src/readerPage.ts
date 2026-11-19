import type { Diagram } from "./Board";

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
