"""What the reader has told us about a diagram: its position and their analysis.

Recognition is a first reading. A correction replaces it for that diagram
everywhere, including passage linking, and regenerates the movable artwork
from the corrected squares. Analysis is the reader's own move tree; every
position in it is recomputed here from the diagram, never taken on trust.
"""
from __future__ import annotations

from pathlib import Path
import re
import secrets
import time
from typing import Callable, Literal

import chess
import numpy as np
from fastapi import APIRouter, HTTPException
from PIL import Image
from pydantic import BaseModel, Field

from .recognition import position_fen, recover_art
from .store import read_json, update_json

_DIAGRAM = re.compile(r"p(\d{1,5})-b(\d{1,3})")
_ROW = re.compile(r"[1KQRBNPkqrbnp]{8}")
MAX_ANALYSIS_MOVES = 2000


class Correction(BaseModel):
    # Eight rows as printed, top row first, "1" for an empty square.
    rows: list[str] | None = Field(default=None, min_length=8, max_length=8)
    orientation: Literal["white", "black"] | None = None
    turn: Literal["w", "b"] | None = None


class AnalysisMove(BaseModel):
    id: str = Field(min_length=1, max_length=40, pattern=r"^[A-Za-z0-9_-]+$")
    parent: str | None = Field(default=None, max_length=40)
    uci: str = Field(pattern=r"^[a-h][1-8][a-h][1-8][qrbn]?$")


class Analysis(BaseModel):
    rootFen: str = Field(max_length=200)
    nodes: list[AnalysisMove] = Field(max_length=MAX_ANALYSIS_MOVES)
    current: str | None = Field(default=None, max_length=40)


def page_of(diagram_id: str) -> int:
    match = _DIAGRAM.fullmatch(diagram_id)
    if not match:
        raise HTTPException(404, "Diagram not found")
    return int(match.group(1))


def labels_of(rows: list[str]) -> np.ndarray:
    return np.array([list(row) for row in rows])


def checked_fen(rows: list[str], orientation: str, turn: str) -> str:
    """A playable FEN for these squares, or a reader-facing reason it is not."""
    labels = labels_of(rows)
    for king, name in (("K", "white"), ("k", "black")):
        count = int(np.count_nonzero(labels == king))
        if count != 1:
            raise HTTPException(400, f"The position needs exactly one {name} king; it has {count}.")
    fen = position_fen(labels, orientation, turn)
    board = chess.Board(fen)
    status = board.status()
    if status & (chess.STATUS_PAWNS_ON_BACKRANK):
        raise HTTPException(400, "A pawn cannot stand on the first or last rank. Check the pieces, or flip the board.")
    if status & chess.STATUS_OPPOSITE_CHECK:
        raise HTTPException(400, "The side that just moved is in check. Change the side to move.")
    if status != chess.STATUS_VALID:
        raise HTTPException(400, "This position is not legal. Check the pieces against the page.")
    return fen


def apply_corrections(directory: Path, prefix: str, page: dict, shared: dict[str, str]) -> dict:
    """Overlay saved corrections and shared book artwork on a recognised page."""
    corrections = read_json(directory / "corrections.json", {})
    for board in page["boards"]:
        board["sprites"] = {**shared, **board["sprites"]}
        saved = corrections.get(board["id"])
        if not saved:
            continue
        rows = saved.get("rows") or board["rows"]
        orientation = saved.get("orientation") or board["orientation"]
        turn = saved.get("turn") or board["fen"].split()[1]
        board["recognizedFen"] = board["fen"]
        board["fen"] = position_fen(labels_of(rows), orientation, turn)
        board["orientation"] = orientation
        if saved.get("turn"):
            board["turnSource"] = "reader"
        if saved.get("rows"):
            board.update(rows=rows, corrected=True, needsReview=False, unread=False, uncertain=[])
            art = saved.get("art")
            if art:
                board["backgroundUrl"] = prefix + art["backgroundUrl"]
                # Recognised cutouts may carry the mistake being corrected.
                board["sprites"] = {**board["sprites"], **shared,
                                    **{key: prefix + name for key, name in art["sprites"].items()}}
        elif saved.get("orientation"):
            board["corrected"] = True
        board["warnings"] = [warning for warning in board.get("warnings", [])
                             if not (saved.get("turn") and warning.startswith("White is assumed"))
                             and not (saved.get("rows") and warning.startswith("Some pieces are uncertain"))]
    return page


def build_analysis(root_fen: str, moves: list[AnalysisMove]) -> list[dict]:
    """Replay a proposed move tree; every SAN and FEN is derived here."""
    try:
        root = chess.Board(root_fen)
    except ValueError:
        raise HTTPException(400, "The analysis does not start from a readable position.") from None
    given = {}
    for move in moves:
        if move.id in given:
            raise HTTPException(400, "Analysis moves need distinct identifiers.")
        given[move.id] = move
    positions: dict[str, chess.Board] = {}
    built: dict[str, dict] = {}

    def resolve(key: str, depth: int = 0) -> chess.Board:
        if key in positions:
            return positions[key]
        move = given[key]
        if depth > 600:
            raise HTTPException(400, "This line of analysis is too long.")
        if move.parent is None:
            board = root.copy(stack=False)
        elif move.parent not in given or move.parent == key:
            raise HTTPException(400, "An analysis move refers to a position that is missing.")
        else:
            board = resolve(move.parent, depth + 1).copy(stack=False)
        step = chess.Move.from_uci(move.uci)
        if step not in board.legal_moves:
            raise HTTPException(400, "An analysis move is not legal from its position.")
        san = board.san(step)
        board.push(step)
        positions[key] = board
        built[key] = {"id": key, "parent": move.parent, "uci": move.uci, "san": san, "fen": board.fen()}
        return board

    for move in moves:
        resolve(move.id)
    return [built[move.id] for move in moves]


def create_diagram_router(book_directory: Callable, process_page: Callable, page_view: Callable,
                          remember_artwork: Callable) -> APIRouter:
    router = APIRouter(prefix="/api/books/{book_id}", tags=["Diagrams"])

    def recognised(book_id: str, diagram_id: str) -> tuple[dict, dict]:
        page = process_page(book_id, page_of(diagram_id))
        board = next((item for item in page["boards"] if item["id"] == diagram_id), None)
        if board is None:
            raise HTTPException(404, "Diagram not found")
        return page, board

    def corrected(book_id: str, diagram_id: str) -> dict:
        view = page_view(book_id, page_of(diagram_id))
        return next(item for item in view["boards"] if item["id"] == diagram_id)

    @router.put("/diagrams/{diagram_id}")
    def correct_diagram(book_id: str, diagram_id: str, body: Correction):
        directory = book_directory(book_id)
        page, board = recognised(book_id, diagram_id)
        saved = dict(read_json(directory / "corrections.json", {}).get(diagram_id, {}))
        if body.rows is not None:
            if not all(_ROW.fullmatch(row) for row in body.rows):
                raise HTTPException(400, "Each row needs eight squares.")
            saved["rows"] = body.rows
        if body.orientation is not None:
            saved["orientation"] = body.orientation
        if body.turn is not None:
            saved["turn"] = body.turn
        rows = saved.get("rows") or board["rows"]
        orientation = saved.get("orientation") or board["orientation"]
        turn = saved.get("turn") or board["fen"].split()[1]
        # An unreadable diagram may have its turn noted before it is corrected,
        # but squares the reader vouches for must make a playable position.
        if "rows" in saved or not board.get("unread"):
            checked_fen(rows, orientation, turn)
        if body.rows is not None:
            try:
                with Image.open(directory / "assets" / f"page-{page['index']}.png") as image:
                    rgb = np.array(image.convert("RGB"))
            except OSError:
                raise HTTPException(400, "The page image is unavailable. Reload the page and try again.") from None
            art = recover_art(rgb, {"rect": board["rect"], "labels": labels_of(body.rows)},
                              directory / "assets", f"{diagram_id}-c{secrets.token_hex(3)}")
            # A position the reader confirmed is the best source of book artwork.
            remember_artwork(directory, [art])
            from .cloud import persist_file
            for name in {art["backgroundUrl"], art["originalUrl"], *art["sprites"].values()}:
                persist_file(directory / "assets" / name)
            saved["art"] = {"backgroundUrl": art["backgroundUrl"], "sprites": art["sprites"]}
        saved["updated"] = time.time()
        update_json(directory / "corrections.json", {}, lambda data: {**data, diagram_id: saved})
        return corrected(book_id, diagram_id)

    @router.delete("/diagrams/{diagram_id}")
    def restore_diagram(book_id: str, diagram_id: str):
        directory = book_directory(book_id)
        recognised(book_id, diagram_id)
        update_json(directory / "corrections.json", {},
                    lambda data: {key: value for key, value in data.items() if key != diagram_id})
        return corrected(book_id, diagram_id)

    @router.get("/analysis")
    def page_analysis(book_id: str, page: int):
        directory = book_directory(book_id)
        placements = {board["id"]: board["fen"].split()[0] for board in page_view(book_id, page)["boards"]}
        stored = read_json(directory / "analysis.json", {})
        # Analysis of a position that has since been corrected no longer applies.
        return {"analysis": {key: {turn: tree for turn, tree in trees.items()
                                   if tree["rootFen"].split()[0] == placements[key]}
                             for key, trees in stored.items() if key in placements}}

    @router.put("/analysis/{diagram_id}")
    def save_analysis(book_id: str, diagram_id: str, body: Analysis):
        directory = book_directory(book_id)
        recognised(book_id, diagram_id)
        board = corrected(book_id, diagram_id)
        try:
            root = chess.Board(body.rootFen)
        except ValueError:
            raise HTTPException(400, "The analysis does not start from a readable position.") from None
        if root.board_fen() != board["fen"].split()[0] or root.castling_rights or root.ep_square is not None:
            raise HTTPException(409, "This diagram has changed. Reload the page before saving analysis.")
        nodes = build_analysis(root.fen(), body.nodes)
        current = body.current if any(node["id"] == body.current for node in nodes) else None
        turn = "w" if root.turn == chess.WHITE else "b"
        tree = {"rootFen": root.fen(), "nodes": nodes, "current": current, "updated": time.time()}

        def change(data):
            trees = dict(data.get(diagram_id, {}))
            if nodes:
                trees[turn] = tree
            else:
                trees.pop(turn, None)
            if trees:
                data[diagram_id] = trees
            else:
                data.pop(diagram_id, None)
            return data
        update_json(directory / "analysis.json", {}, change)
        return tree

    return router
