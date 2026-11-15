"""Suggest the one misread square that keeps a passage from playing.

When a passage stops at its first moves, the usual cause is the diagram, not
the passage: a piece read as the wrong colour or type, a missed piece, or the
wrong side to move or board orientation. Small changes to the recognised
position are tried in order of likelihood, and one is suggested only when it
lets clearly more of the passage play and no other change does as well.
Nothing is saved here; the reader confirms a suggestion through the ordinary
correction route. No model is consulted.
"""
from __future__ import annotations

from dataclasses import dataclass
import math
import re
import time
from typing import Callable

import chess

from .line_tree import build_tree, notation_tokens, parse_local_excerpt, read_proposal, step_move
from .notation import _ReadingError, _read_move

_OPTIONS = "KQRBNPkqrbnp1"
_NAMES = {"k": "king", "q": "queen", "r": "rook", "b": "bishop", "n": "knight", "p": "pawn"}
_BUDGET = 3.0


def rows_of(fen: str, orientation: str) -> list[str]:
    """Rows as printed, top row first, "1" for an empty square."""
    rows = [re.sub(r"\d", lambda m: "1" * int(m.group()), row) for row in fen.split()[0].split("/")]
    return [row[::-1] for row in reversed(rows)] if orientation == "black" else rows


def fen_of(rows: list[str], orientation: str, turn: str) -> str:
    board = rows if orientation == "white" else [row[::-1] for row in reversed(rows)]
    placement = "/".join(re.sub(r"1+", lambda m: str(len(m.group())), row) for row in board)
    return f"{placement} {turn} - - 0 1"


def square_name(row: int, column: int, orientation: str) -> str:
    return "abcdefgh"[column] + str(8 - row) if orientation == "white" else "hgfedcba"[column] + str(row + 1)


def describe(piece: str) -> str:
    return f"{'white' if piece.isupper() else 'black'} {_NAMES[piece.lower()]}"


@dataclass
class Passage:
    """What the search needs from a reading: its main line and a full count."""
    mainline: list[Callable[[chess.Board], chess.Move | None]]
    score: Callable[[str], int]
    total: int

    def reach(self, fen: str) -> int:
        board = chess.Board(fen)
        for i, step in enumerate(self.mainline):
            move = step(board)
            if move is None:
                return i
            board.push(move)
        return len(self.mainline)


def model_passage(raw: dict) -> Passage:
    proposal = read_proposal(raw)
    by_parent: dict[str | None, list] = {}
    for node in proposal.nodes:
        by_parent.setdefault(node.parentId, []).append(node)
    line, parent, seen = [], None, set()
    while by_parent.get(parent) and len(line) < 400:
        options = by_parent[parent]
        node = next((item for item in options if item.isMainline), options[0])
        if node.id in seen:
            break
        seen.add(node.id)
        line.append(node)
        parent = node.id

    def step_of(node):
        def step(board):
            move = step_move(board, node.move, node.quote)
            return None if isinstance(move, str) else move
        return step

    def score(fen: str) -> int:
        return len(build_tree(proposal, proposal.nodes, chess.Board(fen))["verified"])
    return Passage([step_of(node) for node in line], score, len(proposal.nodes))


def local_passage(text: str) -> Passage:
    tokens = notation_tokens(text)
    moves = [token for token, _, depth in tokens if depth == 0 and token not in ("(", ")")
             and not re.fullmatch(r"\d+(?:\.(?:\.\.)?|…)?|\.\.\.|…", token)]

    def step_of(token):
        def step(board):
            try:
                return _read_move(board, token)
            except _ReadingError:
                return None
        return step

    def count(moves_list):
        return sum(1 + sum(count(v["moves"]) for v in m["variations"]) for m in moves_list)

    def score(fen: str) -> int:
        return count(parse_local_excerpt(text, fen)["moves"])
    total = sum(1 for token, _, _ in tokens if token not in ("(", ")")
                and not re.fullmatch(r"\d+(?:\.(?:\.\.)?|…)?|\.\.\.|…", token))
    return Passage([step_of(token) for token in moves], score, total)


def _changes(rows: list[str], orientation: str, turn: str, uncertain: list[str]):
    """Single changes in order of likelihood: (tier, kind, details)."""
    cells = [(r, c) for r in range(8) for c in range(8)]
    doubtful = [(r, c) for r, c in cells if square_name(r, c, orientation) in uncertain]
    for r, c in doubtful:
        for piece in _OPTIONS:
            if piece != rows[r][c]:
                yield 1, "square", (r, c, piece)
    for r, c in cells:
        if rows[r][c] != "1":
            yield 2, "colour", (r, c, rows[r][c].swapcase())
    yield 3, "turn", "b" if turn == "w" else "w"
    yield 3, "orientation", "black" if orientation == "white" else "white"
    for r, c in cells:
        for piece in _OPTIONS:
            if piece != rows[r][c]:
                yield 4, "square", (r, c, piece)


def _message(kind: str, details, rows: list[str], orientation: str) -> tuple[str, str | None]:
    if kind == "turn":
        return f"This passage plays if {'Black' if details == 'b' else 'White'} moves first.", None
    if kind == "orientation":
        return f"This passage plays if the diagram has {'Black' if details == 'black' else 'White'} at the bottom.", None
    r, c, piece = details
    square, was = square_name(r, c, orientation), rows[r][c]
    if kind == "colour":
        return (f"This passage plays if the {_NAMES[was.lower()]} on {square} is "
                f"{'White' if piece.isupper() else 'Black'}’s, not {'Black' if piece.isupper() else 'White'}’s."), square
    if was == "1":
        return f"This passage plays if there is a {describe(piece)} on {square}; it was read as empty.", square
    if piece == "1":
        return f"This passage plays if {square} is empty; it was read as a {describe(was)}.", square
    return f"This passage plays if the piece on {square} is a {describe(piece)}, not a {describe(was)}.", square


def suggest_repairs(fen: str, diagram: dict, passage: Passage, budget: float = _BUDGET) -> dict | None:
    """A correction that lets clearly more of the passage play, or the tied ones.

    Returns None when the passage already plays, or when no single change
    is a clear improvement.
    """
    start = chess.Board(fen)
    turn = "w" if start.turn == chess.WHITE else "b"
    orientation = diagram.get("orientation") or "white"
    rows = diagram.get("rows") if len(diagram.get("rows") or []) == 8 else None
    if rows is None or fen_of(rows, orientation, turn).split()[0] != start.board_fen():
        rows = rows_of(start.fen(), orientation)
    reach = passage.reach(start.fen())
    if not passage.mainline or reach >= len(passage.mainline):
        return None
    baseline = passage.score(start.fen())
    deadline = time.monotonic() + budget
    found: dict[str, dict] = {}
    complete_tier = None
    for tier, kind, details in _changes(rows, orientation, turn, diagram.get("uncertain") or []):
        if complete_tier is not None and tier > complete_tier and tier == 4:
            break
        if time.monotonic() > deadline:
            break
        new_rows, new_orientation, new_turn = rows, orientation, turn
        if kind == "turn":
            new_turn = details
        elif kind == "orientation":
            new_orientation = details
        else:
            r, c, piece = details
            new_rows = [row if i != r else row[:c] + piece + row[c + 1:] for i, row in enumerate(rows)]
        candidate = fen_of(new_rows, new_orientation, new_turn)
        key = candidate.split()[0] + " " + new_turn
        if key in found or chess.Board(candidate).status() != chess.STATUS_VALID:
            continue
        if passage.reach(candidate) <= reach:
            continue
        score = passage.score(candidate)
        message, square = _message(kind, details, rows, orientation)
        found[key] = {"kind": kind, "tier": tier, "moves": score, "message": message, "square": square,
                      "rows": new_rows, "orientation": new_orientation, "turn": new_turn}
        if score >= passage.total:
            complete_tier = tier if complete_tier is None else min(complete_tier, tier)
    if not found:
        return None
    best = max(item["moves"] for item in found.values())
    # A move or two can play by luck; ask for most of the passage.
    if best - baseline < max(2, math.ceil(passage.total * .2)) or best * 2 < passage.total:
        return None
    leaders = [item for item in found.values() if item["moves"] == best]
    first_tier = min(item["tier"] for item in leaders)
    leaders = [item for item in leaders if item["tier"] == first_tier]
    options = [{key: value for key, value in item.items() if key != "tier"} for item in leaders[:4]]
    return {"status": "suggest" if len(leaders) == 1 else "tie", "verified": baseline,
            "total": passage.total, "options": options}
