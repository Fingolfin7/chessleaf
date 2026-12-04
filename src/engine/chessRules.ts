/**
 * The two position checks recognition needs, with python-chess's meaning:
 * whether the side to move is in check, and ``Board.is_valid()`` for a
 * diagram position (no castling rights, no en passant square).
 */

type Grid = string[]; // 64 entries, index = rank * 8 + file (a1 = 0), "" when empty

function parse(fen: string): { grid: Grid; turn: "w" | "b" } {
  const [placement, turn] = fen.split(" ");
  const grid: Grid = new Array(64).fill("");
  placement.split("/").forEach((row, index) => {
    const rank = 7 - index;
    let file = 0;
    for (const char of row) {
      if (/\d/.test(char)) file += Number(char);
      else grid[rank * 8 + file++] = char;
    }
  });
  return { grid, turn: turn === "b" ? "b" : "w" };
}

const white = (piece: string) => piece !== "" && piece === piece.toUpperCase();

/** Squares holding pieces of ``byWhite`` that attack ``square``, given occupancy. */
function attackers(grid: Grid, square: number, byWhite: boolean): number[] {
  const found: number[] = [];
  const rank = square >> 3;
  const file = square & 7;
  const own = (s: number) => grid[s] !== "" && white(grid[s]) === byWhite;
  const is = (s: number, kinds: string) => own(s) && kinds.includes(grid[s].toUpperCase());
  const at = (r: number, f: number) => (r >= 0 && r < 8 && f >= 0 && f < 8 ? r * 8 + f : -1);
  // Pawns attack diagonally forward from their own side.
  const pawnRank = byWhite ? rank - 1 : rank + 1;
  for (const df of [-1, 1]) {
    const s = at(pawnRank, file + df);
    if (s >= 0 && is(s, "P")) found.push(s);
  }
  for (const [dr, df] of [[1, 2], [2, 1], [-1, 2], [-2, 1], [1, -2], [2, -1], [-1, -2], [-2, -1]]) {
    const s = at(rank + dr, file + df);
    if (s >= 0 && is(s, "N")) found.push(s);
  }
  for (const [dr, df] of [[1, 1], [1, 0], [1, -1], [0, 1], [0, -1], [-1, 1], [-1, 0], [-1, -1]]) {
    const s = at(rank + dr, file + df);
    if (s >= 0 && is(s, "K")) found.push(s);
  }
  const slide = (directions: number[][], kinds: string) => {
    for (const [dr, df] of directions) {
      let r = rank + dr;
      let f = file + df;
      while (r >= 0 && r < 8 && f >= 0 && f < 8) {
        const s = r * 8 + f;
        if (grid[s] !== "") {
          if (is(s, kinds)) found.push(s);
          break;
        }
        r += dr;
        f += df;
      }
    }
  };
  slide([[1, 0], [-1, 0], [0, 1], [0, -1]], "RQ");
  slide([[1, 1], [1, -1], [-1, 1], [-1, -1]], "BQ");
  return found;
}

function kingSquares(grid: Grid, ofWhite: boolean): number[] {
  const king = ofWhite ? "K" : "k";
  return grid.flatMap((piece, square) => (piece === king ? [square] : []));
}

function checkers(grid: Grid, kingWhite: boolean): number[] {
  const all = new Set<number>();
  for (const king of kingSquares(grid, kingWhite)) for (const s of attackers(grid, king, !kingWhite)) all.add(s);
  return [...all].sort((a, b) => a - b);
}

/** python-chess ``Board(fen).is_check()``. */
export function isCheck(fen: string): boolean {
  const { grid, turn } = parse(fen);
  return checkers(grid, turn === "w").length > 0;
}

/** Whether squares ``a``, ``b`` and ``c`` lie on one rank, file or diagonal line. */
function onRay(a: number, b: number, c: number): boolean {
  const [ar, af, br, bf, cr, cf] = [a >> 3, a & 7, b >> 3, b & 7, c >> 3, c & 7];
  if (ar === br) return cr === ar;
  if (af === bf) return cf === af;
  if (ar - af === br - bf) return cr - cf === ar - af;
  if (ar + af === br + bf) return cr + cf === ar + af;
  return false;
}

/** python-chess STATUS_OPPOSITE_CHECK: the side that just moved is in check. */
export function oppositeCheck(fen: string): boolean {
  const { grid, turn } = parse(fen);
  return checkers(grid, turn !== "w").length > 0;
}

/** python-chess ``Board(fen).is_valid()`` for a position without castling or en passant. */
export function isValid(fen: string): boolean {
  const { grid, turn } = parse(fen);
  const pieces = grid.filter((p) => p !== "");
  if (pieces.length === 0) return false;
  const whiteKings = kingSquares(grid, true);
  const blackKings = kingSquares(grid, false);
  if (!whiteKings.length || !blackKings.length) return false;
  if (whiteKings.length + blackKings.length > 2) return false;
  if (pieces.filter(white).length > 16 || pieces.filter((p) => !white(p)).length > 16) return false;
  if (grid.filter((p) => p === "P").length > 8 || grid.filter((p) => p === "p").length > 8) return false;
  for (let file = 0; file < 8; file++) {
    if ("Pp".includes(grid[file] || "x") || "Pp".includes(grid[56 + file] || "x")) return false;
  }
  const toMove = turn === "w";
  // The side that just moved cannot have left its own king in check.
  if (checkers(grid, !toMove).length) return false;
  const giving = checkers(grid, toMove);
  if (giving.length > 2) return false;
  if (giving.length === 2) {
    const ours = kingSquares(grid, toMove);
    if (ours.some((king) => onRay(giving[0], giving[1], king))) return false;
  }
  return true;
}
