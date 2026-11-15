"""Validate a model's proposed reading against source quotes and chess rules.

Models supply parent references and move tokens only. Every resulting position,
SAN label, and branch point is derived here; supplied FENs are never accepted.
"""
from __future__ import annotations

from collections import defaultdict
import re
from typing import Callable
import chess
from pydantic import BaseModel, ConfigDict, Field, ValidationError

from .notation import parse_line, _normalize


class ProposedMove(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    id: str = Field(min_length=1, max_length=80)
    parentId: str | None
    move: str = Field(min_length=1, max_length=48)
    quote: str = Field(min_length=1, max_length=2000)
    isMainline: bool


class Unresolved(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    quote: str = Field(max_length=2000)
    reason: str = Field(max_length=1000)


class Proposal(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    transcript: str = Field(max_length=20000)
    nodes: list[ProposedMove] = Field(max_length=400)
    unresolved: list[Unresolved] = Field(max_length=100)


def read_proposal(raw: dict) -> Proposal:
    try:
        return Proposal.model_validate(raw)
    except ValidationError as exc:
        raise ValueError("The model did not return a usable move-tree structure.") from exc


def step_move(board: chess.Board, move_text: str, quote: str) -> chess.Move | str:
    """The move a node makes from ``board``, or the error code withholding it."""
    try:
        if re.fullmatch(r"[a-h][1-8][a-h][1-8][qrbn]?", move_text):
            move = chess.Move.from_uci(move_text)
        else:
            reading = parse_line(move_text, board.fen())
            if reading["errors"] or len(reading["moves"]) != 1:
                raise ValueError("Unresolved move token")
            move = chess.Move.from_uci(reading["moves"][0]["uci"])
        if move not in board.legal_moves:
            raise ValueError("Illegal move")
    except ValueError:
        return "illegal_move"
    # A legal continuation is not evidence that the author printed it.
    # Require the quote to read as this exact move from this parent.
    quoted = parse_line(quote.strip(), board.fen())
    quoted_moves = quoted["moves"]
    if quoted["errors"] or len(quoted_moves) != 1 or quoted_moves[0]["uci"] != move.uci():
        return "unsupported_move"
    return move


_STEP_MESSAGES = {
    "illegal_move": "This move is not legal from its proposed parent position.",
    "unsupported_move": "The quoted fragment does not establish this exact move. Select the printed move token without surrounding prose.",
}


def validate_model_tree(raw: dict, fen: str) -> dict:
    initial = chess.Board(fen)
    if not initial.is_valid():
        raise ValueError("Check the printed position and whose turn it is before interpreting a passage.")
    proposal = read_proposal(raw)
    return build_tree(proposal, proposal.nodes, initial)["tree"]


def build_tree(proposal: Proposal, given: list[ProposedMove], initial: chess.Board) -> dict:
    """Replay ``given`` (the proposal's nodes, possibly re-parented) from ``initial``.

    Returns the reader-facing ``tree`` and the working state behind it, so a
    review can see which positions were verified and which nodes failed.
    """
    errors = []
    nodes = {}
    duplicates = set()
    for node in given:
        if node.id in nodes:
            duplicates.add(node.id)
        nodes[node.id] = node
    failures = {}
    def error(node, code, message):
        failures.setdefault(node.id, code)
        errors.append({"code": code, "message": message, "token": node.move,
                       "quote": node.quote, "nodeId": node.id,
                       "offset": max(0, proposal.transcript.find(node.quote))})
    states: dict[str, chess.Board | None] = {}
    verified = {}
    used_spans = []
    visiting = set()
    def resolve(node_id, depth=0):
        if node_id in states:
            return states[node_id]
        node = nodes[node_id]
        if node_id in visiting or depth > 120:
            error(node, "cyclic_branch", "This branch has a cycle or is too deep.")
            states[node_id] = None
            return None
        if node_id in duplicates:
            error(node, "duplicate_id", "Move identifiers must be unique.")
            states[node_id] = None
            return None
        if node.quote not in proposal.transcript:
            error(node, "unsupported_source", "This move's quoted source was not found in the transcription.")
            states[node_id] = None
            return None
        visiting.add(node_id)
        if node.parentId is None:
            board = initial.copy(stack=False)
        elif node.parentId not in nodes:
            error(node, "missing_parent", "The starting position for this branch is missing.")
            board = None
        else:
            previous = resolve(node.parentId, depth + 1)
            board = previous.copy(stack=False) if previous is not None else None
        visiting.discard(node_id)
        if board is None:
            error(node, "unresolved_parent", "The preceding position could not be verified.")
            states[node_id] = None
            return None
        move = step_move(board, node.move, node.quote)
        if isinstance(move, str):
            error(node, move, _STEP_MESSAGES[move])
            states[node_id] = None
            return None
        san = board.san(move)
        occurrences = [m.span() for m in re.finditer(re.escape(node.quote), proposal.transcript)]
        source_span = next((span for span in occurrences if all(span[1] <= old[0] or span[0] >= old[1] for old in used_spans)), None)
        if source_span is None:
            error(node, "reused_source", "This printed move occurrence was already used by another node.")
            states[node_id] = None
            return None
        used_spans.append(source_span)
        board.push(move)
        states[node_id] = board
        verified[node_id] = {"token": node.move, "quote": node.quote,
            "offset": source_span[0], "san": san, "nodeId": node.id,
            "uci": move.uci(), "fen": board.fen(), "variations": []}
        return board
    for node_id in nodes:
        resolve(node_id)
    children = defaultdict(list)
    for node in given:
        if node.id in verified and node.id not in children[node.parentId]:
            children[node.parentId].append(node.id)
    for parent, siblings in children.items():
        preferred = [key for key in siblings if nodes[key].isMainline]
        if len(siblings) > 1 and len(preferred) != 1:
            for key in siblings:
                error(nodes[key], "branch_order", "The main continuation is ambiguous; review the alternatives.")
            # Keep the verified prefix, but do not label an arbitrary sibling
            # as the author's principal continuation.
            siblings.clear()
        siblings.sort(key=lambda key: not nodes[key].isMainline)
    def line_from(node_id):
        path = []
        while node_id is not None:
            item = dict(verified[node_id])
            item["variations"] = []
            siblings = children[nodes[node_id].parentId]
            if siblings and siblings[0] == node_id:
                parent = nodes[node_id].parentId
                start = states[parent].fen() if parent else initial.fen()
                item["variations"] = [{"startFen": start, "branch": alt, "moves": line_from(alt)} for alt in siblings[1:]]
            path.append(item)
            following = children[node_id]
            node_id = following[0] if following else None
        return path
    for item in proposal.unresolved:
        errors.append({"code": "source_ambiguous", "message": item.reason, "quote": item.quote,
                       "token": "", "offset": max(0, proposal.transcript.find(item.quote))})
    roots = children[None]
    tree = {"startFen": initial.fen(), "moves": line_from(roots[0]) if roots else [],
            "errors": errors, "transcript": proposal.transcript}
    return {"tree": tree, "nodes": nodes, "states": states, "verified": verified,
            "children": children, "failures": failures}


_MOVE_SHAPE = re.compile(r"(?:[KQRBN][a-h1-8]?x?[a-h][1-8](?:=[QRBN])?|[a-h](?:x[a-h])?[1-8](?:=[QRBN])?|O-O(?:-O)?|[PNBRQK](?:/[A-Z]+[1-8])?[-x](?:[A-Z]+[1-8]|[PNBRQK])(?:=[QRBN])?)")


def notation_tokens(text: str) -> list[tuple[str, int, int]]:
    """Move-number, bracket and move-shaped tokens with offsets and bracket depth."""
    found, depth = [], 0
    for match in re.finditer(r"\(|\)|\d+(?:\.(?:\.\.)?|…)|\d+(?![^\s()])|\.\.\.|…|[^\s()]+", text):
        token = match.group()
        normalized = _normalize(token.rstrip(".;:"))
        if token == "(":
            found.append((token, match.start(), depth))
            depth += 1
        elif token == ")":
            depth = max(0, depth - 1)
            found.append((token, match.start(), depth))
        elif re.fullmatch(r"\d+(?:\.(?:\.\.)?|…)?|\.\.\.|…", token):
            found.append((token, match.start(), depth))
        elif _MOVE_SHAPE.fullmatch(normalized):
            found.append((normalized, match.start(), depth))
    return found


def _moved(tree: dict, place: Callable[[int], int]) -> dict:
    """Report a reading of a filtered string at the offsets of the original text."""
    def line(moves):
        for move in moves:
            move["offset"] = place(move["offset"])
            for variation in move["variations"]:
                variation["id"] = f"v{place(int(variation['id'][1:]))}"
                for option in variation.get("starts", []):
                    option["key"] = f"o{place(int(option['key'][1:]))}"
                line(variation["moves"])
    line(tree["moves"])
    for item in tree["errors"]:
        item["offset"] = place(item["offset"])
    for item in tree.get("omitted", []):
        item["offset"] = place(item["offset"])
        item["id"] = f"v{item['offset']}"
        for option in item.get("starts", []):
            option["key"] = f"o{place(int(option['key'][1:]))}"
    return tree


def parse_local_excerpt(text: str, fen: str, starts: dict[int, int | None] | None = None,
                        explore: bool = False) -> dict:
    """Keep the strict parser authoritative; skip ordinary prose conservatively.

    A move-looking but illegal token is preserved so the parser stops rather
    than silently crossing a missing or misread move. Branches retain PGN's
    alternate-move convention, corrected only by printed move numbers; prose
    jump points require review. Offsets always refer to ``text``; ``starts``
    and ``explore`` are passed to ``parse_line`` in those terms.
    """
    direct = parse_line(text, fen, starts, explore)
    if not direct["errors"]:
        return {**direct, "transcript": text}
    selected = notation_tokens(text)
    if not selected:
        return {**direct, "transcript": text}
    joined, original = "", {}
    for token, offset, _ in selected:
        if joined:
            joined += " "
        original[len(joined)] = offset
        joined += token
    original[len(joined)] = len(text)
    inner = {offset: position for position, offset in original.items()}
    inner_starts = {inner[key]: (None if value is None else inner.get(value, -1))
                    for key, value in (starts or {}).items() if key in inner}
    result = parse_line(joined, fen, inner_starts, explore)

    def count(moves):
        return sum(1 + sum(count(variation["moves"]) for variation in move["variations"]) for move in moves)
    # Skipping prose is only worth it when it reads further than stopping at it.
    if count(result["moves"]) <= count(direct["moves"]):
        return {**direct, "transcript": text}
    return {**_moved(result, lambda offset: original.get(offset, offset)), "transcript": text}
