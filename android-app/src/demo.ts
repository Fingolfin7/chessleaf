import { Image } from "react-native";
import type { ReaderPage } from "../../src/readerPage";
import type { Book } from "./api";
import type { BoardVariation } from "./Board";

export const demoBook: Book = {
  id: "chessleaf-studies",
  title: "Chessleaf Studies",
  pageCount: 2,
};

const sources = [
  {
    page: require("./assets/study-page-1.png"),
    diagram: require("./assets/study-diagram-1.png"),
    fen: "8/4k3/8/4K3/4P3/8/8/8 w - - 0 1",
  },
  {
    page: require("./assets/study-page-2.png"),
    diagram: require("./assets/study-diagram-2.png"),
    fen: "8/4k3/8/5N2/8/8/6p1/5K2 w - - 0 1",
  },
];

const uri = (source: number) => Image.resolveAssetSource(source).uri;

export function demoPage(index: number): ReaderPage {
  const source = sources[index];
  return {
    width: 720,
    height: 960,
    imageUrl: uri(source.page),
    boards: [
      {
        id: `study-${index + 1}`,
        rect: [104, 230, 512, 512],
        fen: source.fen,
        originalUrl: uri(source.diagram),
        backgroundUrl: uri(require("./assets/study-grid.png")),
        sprites: {
          wK: uri(require("./assets/study-wk.png")),
          bK: uri(require("./assets/study-bk.png")),
          wP: uri(require("./assets/study-wp.png")),
          bP: uri(require("./assets/study-bp.png")),
          wN: uri(require("./assets/study-wn.png")),
        },
      },
    ],
  };
}

export const demoVariations: BoardVariation[][] = [
  [
    { id: "main", label: "1. Kd5 Kd7 2. e5", moves: ["e5d5", "e7d7", "e4e5"] },
    { id: "side", label: "1. Kf5", moves: ["e5f5"] },
  ],
  [
    { id: "main", label: "1. Kxg2", moves: ["f1g2"] },
    { id: "side", label: "1. Kf2", moves: ["f1f2"] },
  ],
];
