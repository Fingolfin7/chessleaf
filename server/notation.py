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


_NUMBER = re.compile(r"([1-9]\d{0,2})(\.\.\.|…|\.)?")
_AUTO = object()


def printed_number(token: str, following: str | None = None) -> tuple[int, bool] | None:
    """A move-number token as (number, Black to move), e.g. "14." or "3...".

    ``following`` is the next token; "1. ... Kd7" numbers a Black move.
    """
    match = _NUMBER.fullmatch(token)
    if not match:
        return None
    black = match.group(2) in ("...", "…") or following in ("...", "…")
    return int(match.group(1)), black


def number_agrees(board: chess.Board, hint: tuple[int, bool], shift: int | None) -> bool:
    """Whether a printed move number fits the side and move about to be played.

    ``shift`` turns the position's own move counter into the book's numbering;
    without one, only the side to move can be checked.
    """
    number, black = hint
    if black != (board.turn == chess.BLACK):
        return False
    return shift is None or number == board.fullmove_number + shift


def position_label(history: list[tuple[chess.Board, str]], shift: int | None) -> str:
    """Name a position by the last one or two moves that reached it."""
    if not history:
        return "from the diagram"
    parts = []
    for i, (before, san) in enumerate(history[-2:]):
        number = before.fullmove_number + (shift or 0)
        if before.turn == chess.WHITE:
            parts.append(f"{number} {san}")
        else:
            parts.append(f"{number}…{san}" if i == 0 else san)
    return "after " + " ".join(parts)


def parse_line(text: str, fen: str = chess.STARTING_FEN, starts: dict[int, int | None] | None = None,
               explore: bool = False) -> dict:
    """Read a move excerpt into a JSON-serializable tree.

    ``moves`` is the principal line. Each move contains its source ``token``,
    character ``offset``, ``san``, ``uci``, resulting ``fen`` and ``variations``.
    Variation objects have their own ``startFen`` and ``moves``. ``errors`` is
    a flat list with token offsets and optional candidate UCIs. Parsing stops
    within a branch at its first error; other sibling branches remain readable.

    Move numbers, comments, NAGs and game results are not read as moves.
    Parentheses mean alternate continuations, not descriptive origin or
    promotion qualifiers. A variation replaces the move before it, as in PGN,
    unless its printed move number names one earlier position and it reads
    only from there; that variation is marked ``placement: "suggested"``, and
    one that reads where it stands against its number gets ``startCheck``.
    Variations carry an ``id`` (``v`` and the offset of their parenthesis).
    ``starts`` maps a parenthesis offset to the offset of the move the reader
    says the variation replaces, or to ``None`` to leave it out. ``explore``
    lists for each variation the moves of its line it could replace instead.
    Descriptive source disambiguation may use ``N/KB3-K5``; promotions use
    ``P-K8=Q``. Missing move-history data must be supplied in the starting FEN.
    """
    try:
        initial = chess.Board(fen)
    except ValueError as exc:
        return {"startFen": fen, "moves": [], "errors": [{"code": "invalid_fen", "message": str(exc), "offset": 0, "token": ""}]}
    tokens = [_Token(m.group(), m.start()) for m in _TOKEN.finditer(text)]
    errors: list[dict] = []
    omitted: list[dict] = []
    # The book's move numbers relative to the position's own counter, once known.
    shift: int | None = None
    trials = 0

    def error(token: _Token, code: str, message: str, candidates: list[str] | None = None):
        item = {"code": code, "message": message, "token": token.text, "offset": token.offset}
        if candidates:
            item["candidates"] = candidates
        errors.append(item)

    def hint_at(index: int) -> tuple[int, bool] | None:
        while index < len(tokens) and tokens[index].text.startswith(("{", ";", "$")):
            index += 1
        if index >= len(tokens):
            return None
        following = tokens[index + 1].text if index + 1 < len(tokens) else None
        return printed_number(tokens[index].text, following)

    def branch(index: int, board: chess.Board, nested: bool = False,
               history: list[tuple[chess.Board, str]] | None = None) -> tuple[list[dict], int]:
        nonlocal shift
        history = history or []
        moves: list[dict] = []
        befores: list[chess.Board] = []
        failed = False
        depth_to_skip = 0
        pending: tuple[int, bool] | None = None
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
                number = printed_number(raw, tokens[index].text if index < len(tokens) else None)
                if number:
                    pending = number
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
                pending = None
                if not moves:
                    error(current, "orphan_variation", "A variation must follow the move it replaces.")
                    failed = True
                    continue
                index = variation(current, index, moves, befores, history)
                continue
            try:
                move = _read_move(board, raw)
            except _ReadingError as exc:
                error(current, exc.code, str(exc), exc.candidates)
                failed = True
                continue
            if pending and not nested and shift is None and number_agrees(board, pending, None):
                shift = pending[0] - board.fullmove_number
            pending = None
            befores.append(board.copy(stack=False))
            san = board.san(move)
            board.push(move)
            moves.append({"token": raw, "offset": current.offset, "san": san,
                          "uci": move.uci(), "fen": board.fen(), "variations": []})
        if nested:
            error(_Token("(", len(text)), "unclosed_variation", "Variation is missing a closing parenthesis.")
        return moves, index

    def variation(paren: _Token, index: int, moves: list[dict], befores: list[chess.Board],
                  history: list[tuple[chess.Board, str]]) -> int:
        """Read one parenthesised variation and attach it where it starts."""
        nonlocal trials
        hint = hint_at(index)

        def lead(j: int) -> list[tuple[chess.Board, str]]:
            return history + [(befores[i], moves[i]["san"]) for i in range(j)]

        def attempt(j: int) -> tuple[list[dict], int, bool]:
            count = len(errors)
            line, end = branch(index, befores[j].copy(stack=False), True, lead(j))
            return line, end, len(errors) == count

        default = len(moves) - 1
        choice = starts.get(paren.offset, _AUTO) if starts else _AUTO
        chosen = next((j for j, move in enumerate(moves) if move["offset"] == choice), None) \
            if choice is not _AUTO and choice is not None else None
        target, placement, check = default, None, False
        if chosen is not None:
            target, placement = chosen, "chosen"
            line, end, _ = attempt(chosen)
        else:
            kept = list(errors)
            line, end, clean = attempt(default)
            if choice is None:
                # Left out by the reader: read past it and keep nothing from it.
                errors[:] = kept
            elif hint and not number_agrees(befores[default], hint, shift):
                if clean:
                    check = True
                else:
                    # It fails where PGN puts it; try the one position its number names.
                    numbered = [j for j in range(len(moves)) if j != default and number_agrees(befores[j], hint, shift)]
                    if len(numbered) == 1:
                        failed_errors = list(errors)
                        errors[:] = kept
                        retry, retry_end, retry_clean = attempt(numbered[0])
                        if retry_clean:
                            target, placement, line, end = numbered[0], "suggested", retry, retry_end
                        else:
                            errors[:] = failed_errors
        item: dict = {"startFen": befores[target].fen(), "moves": line, "id": f"v{paren.offset}"}
        if placement:
            item["placement"] = placement
        if check:
            item["startCheck"] = True
        if explore and trials == 0:
            options = []
            for j in range(len(moves)):
                kept = list(errors)
                trials += 1
                try:
                    _, _, clean = attempt(j)
                finally:
                    trials -= 1
                    errors[:] = kept
                if clean:
                    options.append({"key": f"o{moves[j]['offset']}", "label": position_label(lead(j), shift),
                                    "agrees": number_agrees(befores[j], hint, shift) if hint else None,
                                    "current": choice is not None and j == target})
            item["starts"] = options
        if choice is None:
            first = next((token.text for token in tokens[index:] if token.text not in ("(", ")")
                          and not printed_number(token.text) and token.text not in ("...", "…")), "")
            omitted.append({"id": item["id"], "offset": paren.offset, "token": first,
                            **({"starts": item["starts"]} if "starts" in item else {})})
        else:
            moves[target]["variations"].append(item)
        return end

    moves, _ = branch(0, initial.copy(stack=False))
    result = {"startFen": initial.fen(), "moves": moves, "errors": errors}
    if omitted:
        result["omitted"] = omitted
    if explore:
        result["numbering"] = shift
    return result
