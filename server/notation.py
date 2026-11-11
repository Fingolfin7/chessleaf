"""Conservative chess-notation reading for book excerpts.

This is a notation parser, not OCR or a prose parser. SAN and figurines are
accepted, together with common English descriptive moves. Descriptive moves
are matched against legal moves in the supplied position; ambiguous readings
are returned to the caller instead of being guessed. Parentheses follow PGN's
recursive-variation convention (a variation replaces the preceding move).
"""

from __future__ import annotations

from dataclasses import dataclass
import re

import chess


_FIGURINES = str.maketrans({
    "♔": "K", "♕": "Q", "♖": "R", "♗": "B", "♘": "N", "♙": "P",
    "♚": "K", "♛": "Q", "♜": "R", "♝": "B", "♞": "N", "♟": "P",
    "–": "-", "—": "-", "−": "-", "×": "x", "✕": "x",
})
_PIECES = {"P": chess.PAWN, "N": chess.KNIGHT, "B": chess.BISHOP,
           "R": chess.ROOK, "Q": chess.QUEEN, "K": chess.KING}
_FILES = {"QR": (0,), "QN": (1,), "QB": (2,), "Q": (3,), "K": (4,),
          "KB": (5,), "KN": (6,), "KR": (7,), "R": (0, 7),
          "N": (1, 6), "B": (2, 5)}
_SQUARE = r"(?:QR|QN|QB|KB|KN|KR|Q|K|R|N|B)[1-8]"
_DESCRIPTIVE = re.compile(
    rf"^(?P<piece>[PNBRQK])(?:/(?P<origin>{_SQUARE}))?"
    rf"(?P<action>[-x])(?P<target>{_SQUARE}|[PNBRQK])"
    rf"(?:=(?P<promotion>[NBRQ]))?$", re.I,
)
# Printed assessments such as "+-", "=" or "±" are not part of a move.
_ASSESSMENT = r"(?:\+/?[-–—−]|[-–—−]/?\+|\+/?=|=/?\+|[±∓⩲⩱∞=])"
_TOKEN = re.compile(
    r"\{[^}]*\}|;[^\n]*|\(|\)|\d+(?:\.(?:\.\.)?|…)|\.\.\.|…|"
    r"1/2-1/2|½-½|1-0|0-1|\*|\$\d+|[^\s(){}]+"
)
_RESULTS = {"1-0", "0-1", "1/2-1/2", "½-½", "*"}


@dataclass
class _Token:
    text: str
    offset: int


class _ReadingError(ValueError):
    def __init__(self, code: str, message: str, candidates: list[str] | None = None):
        super().__init__(message)
        self.code = code
        self.candidates = candidates or []


def _normalize(token: str) -> str:
    token = token.translate(_FIGURINES).replace("\ufe0f", "")
    token = re.sub(r"Kt", "N", token, flags=re.I)
    token = token.replace("0-0-0", "O-O-O").replace("0-0", "O-O")
    # Some figurine fonts also print a pawn symbol before an algebraic move.
    token = re.sub(r"^P(?=[a-h])", "", token)
    token = re.sub(rf"(?<=[1-8O!?+#]){_ASSESSMENT}+$", "", token)
    token = re.sub(r"(?:[!?]+|[+#]+|ch\.?|mate)$", "", token, flags=re.I)
    # Checks sometimes precede editorial punctuation: Qh5+!.
    token = token.rstrip("!?,")
    token = re.sub(r"(?:[+#]+|ch\.?|mate)$", "", token, flags=re.I)
    return token


def _descriptive_squares(value: str, turn: chess.Color) -> set[chess.Square]:
    file_name, rank = value[:-1], int(value[-1])
    absolute_rank = rank - 1 if turn == chess.WHITE else 8 - rank
    return {chess.square(file, absolute_rank) for file in _FILES[file_name.upper()]}


def _read_move(board: chess.Board, raw: str) -> chess.Move:
    token = _normalize(raw)
    try:
        move = board.parse_san(token)
        if move == chess.Move.null():
            raise _ReadingError("unsupported", "Null moves are not legal book moves.")
        return move
    except chess.AmbiguousMoveError as exc:
        raise _ReadingError("ambiguous", str(exc)) from exc
    except (chess.InvalidMoveError, chess.IllegalMoveError):
        pass

    match = _DESCRIPTIVE.fullmatch(token)
    if not match:
        # A recognizable SAN-shaped move may be illegal in the supplied position.
        san_shaped = re.fullmatch(r"[KQRBN]?[a-h]?[1-8]?x?[a-h][1-8](?:=[QRBN])?|O-O(?:-O)?", token)
        raise _ReadingError(
            "illegal" if san_shaped else "unrecognized",
            "No legal move matches this position." if san_shaped else "Unrecognized notation; select moves without surrounding prose.",
        )

    piece_type = _PIECES[match["piece"].upper()]
    target = match["target"].upper()
    action = match["action"].lower()
    if len(target) == 1 and action != "x":
        raise _ReadingError("unrecognized", "A descriptive non-capture needs a destination square.")
    destination = _descriptive_squares(target, board.turn) if len(target) > 1 else None
    origin = _descriptive_squares(match["origin"], board.turn) if match["origin"] else None
    promotion = _PIECES[match["promotion"].upper()] if match["promotion"] else None
    candidates = []
    for move in board.legal_moves:
        if board.piece_type_at(move.from_square) != piece_type:
            continue
        if origin is not None and move.from_square not in origin:
            continue
        if destination is not None and move.to_square not in destination:
            continue
        if (action == "x") != board.is_capture(move):
            continue
        if destination is None:
            captured = chess.PAWN if board.is_en_passant(move) else board.piece_type_at(move.to_square)
            if captured != _PIECES[target]:
                continue
        if move.promotion != promotion:
            continue
        candidates.append(move)
    if len(candidates) == 1:
        return candidates[0]
    if not candidates:
        raise _ReadingError("illegal", "No legal move matches this descriptive reading.")
    raise _ReadingError(
        "ambiguous", "More than one legal move matches; supply the missing destination or origin.",
        [move.uci() for move in candidates],
    )


def parse_line(text: str, fen: str = chess.STARTING_FEN) -> dict:
    """Read a move excerpt into a JSON-serializable tree.

    ``moves`` is the principal line. Each move contains its source ``token``,
    character ``offset``, ``san``, ``uci``, resulting ``fen`` and ``variations``.
    Variation objects have their own ``startFen`` and ``moves``. ``errors`` is
    a flat list with token offsets and optional candidate UCIs. Parsing stops
    within a branch at its first error; other sibling branches remain readable.

    Move numbers, comments, NAGs and game results are ignored. Parentheses mean
    alternate continuations, not descriptive origin or promotion qualifiers.
    Descriptive source disambiguation may use ``N/KB3-K5``; promotions use
    ``P-K8=Q``. Missing move-history data must be supplied in the starting FEN.
    """
    try:
        initial = chess.Board(fen)
    except ValueError as exc:
        return {"startFen": fen, "moves": [], "errors": [{"code": "invalid_fen", "message": str(exc), "offset": 0, "token": ""}]}
    tokens = [_Token(m.group(), m.start()) for m in _TOKEN.finditer(text)]
    errors: list[dict] = []

    def error(token: _Token, code: str, message: str, candidates: list[str] | None = None):
        item = {"code": code, "message": message, "token": token.text, "offset": token.offset}
        if candidates:
            item["candidates"] = candidates
        errors.append(item)

    def branch(index: int, board: chess.Board, nested: bool = False) -> tuple[list[dict], int]:
        moves: list[dict] = []
        previous_position: chess.Board | None = None
        failed = False
        depth_to_skip = 0
        while index < len(tokens):
            current = tokens[index]
            raw = current.text
            index += 1
            if failed:
                if raw == "(":
                    depth_to_skip += 1
                elif raw == ")":
                    if depth_to_skip:
                        depth_to_skip -= 1
                    elif nested:
                        return moves, index
                    else:
                        error(current, "unexpected_close", "Closing parenthesis has no matching variation.")
                continue
            if raw.startswith(("{", ";", "$")) or re.fullmatch(rf"\d+(?:\.(?:\.\.)?|…)?|\.\.\.|…|[!?]+|{_ASSESSMENT}+|e\.?p\.?", raw, flags=re.I):
                continue
            if raw.translate(_FIGURINES) in _RESULTS:
                # A result terminates this branch; later text is not moves.
                failed = True
                continue
            if raw == ")":
                if nested:
                    return moves, index
                error(current, "unexpected_close", "Closing parenthesis has no matching variation.")
                failed = True
                continue
            if raw == "(":
                if previous_position is None or not moves:
                    error(current, "orphan_variation", "A variation must follow the move it replaces.")
                    failed = True
                    continue
                variation_board = previous_position.copy(stack=False)
                alternate, index = branch(index, variation_board, nested=True)
                moves[-1]["variations"].append({"startFen": previous_position.fen(), "moves": alternate})
                continue
            try:
                move = _read_move(board, raw)
            except _ReadingError as exc:
                error(current, exc.code, str(exc), exc.candidates)
                failed = True
                continue
            previous_position = board.copy(stack=False)
            san = board.san(move)
            board.push(move)
            moves.append({"token": raw, "offset": current.offset, "san": san,
                          "uci": move.uci(), "fen": board.fen(), "variations": []})
        if nested:
            error(_Token("(", len(text)), "unclosed_variation", "Variation is missing a closing parenthesis.")
        return moves, index

    moves, _ = branch(0, initial.copy(stack=False))
    return {"startFen": initial.fen(), "moves": moves, "errors": errors}
