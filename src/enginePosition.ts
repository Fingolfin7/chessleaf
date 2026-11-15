import { Chess } from "chess.js";

export const unplayablePosition =
  "This position isn't playable, so it can't be analysed. Correct the position first.";

/** Recognition can produce syntactically valid FENs that engines cannot safely use. */
export function enginePosition(fen: string): { message?: string } {
  try {
    const game = new Chess(fen);
    const pieces = game
      .board()
      .flat()
      .filter((piece) => piece !== null);
    for (const color of ["w", "b"] as const) {
      const own = pieces.filter((piece) => piece.color === color);
      const pawns = own.filter((piece) => piece.type === "p").length;
      if (own.length > 16 || pawns > 8) return { message: unplayablePosition };
      const promoted = (["q", "r", "b", "n"] as const).reduce(
        (total, type) =>
          total +
          Math.max(
            0,
            own.filter((piece) => piece.type === type).length -
              (type === "q" ? 1 : 2),
          ),
        0,
      );
      if (promoted > 8 - pawns) return { message: unplayablePosition };
      const king = own.find((piece) => piece.type === "k")!;
      if (color !== game.turn() && game.isAttacked(king.square, game.turn()))
        return { message: unplayablePosition };
      if (
        color === game.turn() &&
        game.attackers(king.square, color === "w" ? "b" : "w").length > 2
      )
        return { message: unplayablePosition };
    }
    if (game.isCheckmate())
      return {
        message: `Checkmate. ${game.turn() === "w" ? "Black" : "White"} wins.`,
      };
    if (game.isStalemate()) return { message: "Stalemate. Draw." };
    if (game.isInsufficientMaterial())
      return { message: "Draw by insufficient material." };
    if (game.isDrawByFiftyMoves())
      return { message: "Draw by the fifty-move rule." };
    return {};
  } catch {
    return { message: unplayablePosition };
  }
}
