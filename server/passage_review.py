"""Help the reader check a passage reading against the printed page.

Three things are added to a verified move tree here, all computed locally:

- ``branches``: every variation start, with the other places it could start.
  A model's branch that fails where it was attached is tried at every verified
  position; a unique fit is attached there but marked as a suggestion, never as
  the model's reading. Printed move numbers ("1...Kd7", "14.") must agree with
  a position for it to count, and a variation whose number disagrees with
  where it stands is flagged.
- ``printCheck`` on moves: whether the book's own text layer contains them.
- The reader's choice of where a variation starts, applied by re-deriving the
  whole tree from the stored source. Choices name positions this module
  offered; they never carry moves or positions of their own.
"""
from __future__ import annotations

from collections import Counter, defaultdict
from difflib import SequenceMatcher
import re
import time

import chess

from .line_tree import Proposal, build_tree, parse_local_excerpt, read_proposal, step_move
from .notation import _TOKEN, _normalize, number_agrees, position_label

STEP_FAILURES = ("illegal_move", "unsupported_move", "missing_parent")
# Seconds spent finding other starts for variations that already play.
REVIEW_BUDGET = 2.0
_IN_QUOTE = re.compile(r"\s*([1-9]\d{0,2})(?:\s*(\.\s*\.\s*\.|\.\s*…|…)|\.|(?=\s))")
_BEFORE = re.compile(r"(?:^|[\s(\[{;,:])([1-9]\d{0,2})\s*(\.\s*\.\s*\.|\.\s*…|…|\.)?\s*$")
_SAN = re.compile(r"([KQRBN])?[a-h]?[1-8]?x?([a-h][1-8])(?:=?([QRBN]))?")


class ChoiceError(ValueError):
    """The reader's choice does not name a start this review offered."""


def numbered_at(transcript: str, quote: str, offset: int) -> tuple[tuple[int, bool] | None, int]:
    """The printed move number of the move quoted at ``offset``, if any.

    Returns ((number, Black to move) or None, where the printed move begins).
    """
    match = _IN_QUOTE.match(quote)
    if match and match.end() < len(quote.rstrip()):
        return (int(match.group(1)), bool(match.group(2))), offset
    start = max(0, offset - 24)
    window = ("" if start == 0 else "x") + transcript[start:offset]
    match = _BEFORE.search(window)
    if not match:
        return None, offset
    return (int(match.group(1)), bool(match.group(2) and match.group(2) != ".")), start + match.start(1) - (0 if start == 0 else 1)


def _clean_label(text: str) -> str:
    return re.sub(r"\s+", " ", text).strip()


def review_model(raw: dict, fen: str, choices: dict[str, str] | None = None) -> dict:
    """Validate a model's proposal, then look again at where its branches start."""
    initial = chess.Board(fen)
    if not initial.is_valid():
        raise ValueError("Check the printed position and whose turn it is before interpreting a passage.")
    proposal = read_proposal(raw)
    choices = dict(choices or {})
    first = build_tree(proposal, proposal.nodes, initial)
    nodes, states, verified = first["nodes"], first["states"], first["verified"]
    children, failures = first["children"], first["failures"]
    transcript = proposal.transcript
    kids = defaultdict(list)
    for node in nodes.values():
        kids[node.parentId].append(node.id)

    def subtree(node_id: str) -> list[str]:
        found, stack = [], [node_id]
        while stack:
            key = stack.pop()
            if key in found:
                continue
            found.append(key)
            stack.extend(kids.get(key, []))
        return found

    # Where each node is printed: verified ones are placed; for the rest take
    # the first unused occurrence of their quote after their parent's.
    used = [(item["offset"], item["offset"] + len(item["quote"])) for item in verified.values()]
    where: dict[str, int] = {key: item["offset"] for key, item in verified.items()}

    def place(key: str) -> int:
        if key in where:
            return where[key]
        node = nodes[key]
        after = where.get(node.parentId, 0) if node.parentId in nodes else 0
        spans = [m.span() for m in re.finditer(re.escape(node.quote), transcript)] or [(0, 0)]
        free = [span for span in spans if all(span[1] <= a or span[0] >= b for a, b in used)]
        span = next((s for s in free if s[0] >= after), free[0] if free else spans[0])
        used.append(span)
        where[key] = span[0]
        return span[0]

    numbers: dict[str, tuple[int, bool] | None] = {}
    printed_from: dict[str, int] = {}
    for key in nodes:
        numbers[key], printed_from[key] = numbered_at(transcript, nodes[key].quote, place(key))

    def before(key: str) -> chess.Board:
        parent = nodes[key].parentId
        return initial if parent is None else states[parent]

    # The book's numbering, from the main line's printed numbers.
    mainline, cursor = [], None
    while children.get(cursor):
        cursor = children[cursor][0]
        mainline.append(cursor)
    offsets = Counter(numbers[key][0] - before(key).fullmove_number for key in mainline
                      if numbers[key] and number_agrees(before(key), numbers[key], None))
    shift = offsets.most_common(1)[0][0] if offsets else None

    def history(key: str | None) -> list[tuple[chess.Board, str]]:
        path = []
        while key is not None and len(path) < 2:
            path.insert(0, (before(key), verified[key]["san"]))
            key = nodes[key].parentId
        return path

    # Branches: withheld where they were attached, or verified alternatives.
    withheld = [key for key, code in failures.items() if code in STEP_FAILURES]
    alternatives = [key for siblings in children.values() for key in siblings[1:]]
    roots = list(dict.fromkeys(withheld + alternatives))
    branch_of = {f"m:{key}": key for key in roots}
    for name in choices:
        if name not in branch_of:
            raise ChoiceError("That variation is not part of this reading.")
    moved = {key for name in choices for key in subtree(branch_of[name])}

    def fits(root: str) -> list[dict]:
        """Every verified position the whole branch replays from."""
        own = set(subtree(root))
        blocked = own | (moved - own)
        options = []
        for parent in [None, *verified]:
            if parent in blocked:
                continue
            board = initial if parent is None else states[parent]
            others = [key for key in children.get(parent, []) if key not in own]
            first_move = step_move(board, nodes[root].move, nodes[root].quote)
            if isinstance(first_move, str):
                continue
            # The same move already played there is a repeat, not a variation.
            if any(verified[key]["uci"] == first_move.uci() for key in others):
                continue
            if not nodes[root].isMainline and not others:
                continue
            if nodes[root].isMainline and any(nodes[key].isMainline for key in others):
                continue
            agreement: list[bool] = []

            def replay(key: str, position: chess.Board) -> bool:
                move = step_move(position, nodes[key].move, nodes[key].quote)
                if isinstance(move, str):
                    return False
                if numbers[key]:
                    agreement.append(number_agrees(position, numbers[key], shift))
                following = position.copy(stack=False)
                following.push(move)
                return all(replay(child, following) for child in kids.get(key, []) if child in own)

            if replay(root, board):
                options.append({"key": "root" if parent is None else f"m:{parent}",
                                "label": position_label(history(parent), shift),
                                "agrees": all(agreement) if agreement else None, "parent": parent})
        labels = Counter(option["label"] for option in options)
        for option in options:
            if labels[option["label"]] > 1:
                option["label"] += " (in a variation)" if option["parent"] not in mainline and option["parent"] is not None else ""
        return options

    entries, overrides, excluded = [], {}, set()
    deadline = time.monotonic() + REVIEW_BUDGET
    for root in roots:
        name = f"m:{root}"
        if root in failures or name in choices or time.monotonic() < deadline:
            options = fits(root)
        else:
            # A long reading: valid variations keep their place without alternatives.
            parent = nodes[root].parentId
            options = [{"key": "root" if parent is None else f"m:{parent}", "label": position_label(history(parent), shift),
                        "agrees": None, "parent": parent}]
        current = nodes[root].parentId
        choice = choices.get(name)
        numbered = any(numbers[key] for key in subtree(root))
        status, message = "ok", ""
        if choice == "none":
            status, message = "omitted", "Left out of the reading. Choose a start to bring it back."
            excluded.update(subtree(root))
        elif choice is not None:
            option = next((item for item in options if item["key"] == choice), None)
            if option is None:
                raise ChoiceError("That start is not one where this variation plays.")
            overrides[root] = option["parent"]
            status, message = "chosen", "You chose where this variation starts."
        elif root in failures:
            pool = [item for item in options if item["agrees"]] if numbered else options
            if len(pool) == 1:
                overrides[root] = pool[0]["parent"]
                status = "suggested"
                message = (f"The model attached this variation where it cannot be played. It plays only "
                           f"{pool[0]['label']}{', where its move numbers fit' if numbered else ''}. Confirm or choose another start.")
            elif len(pool) > 1:
                status, message = "choose", "This variation plays in more than one place. Choose where it starts."
            elif options:
                status, message = "withheld", "It plays only where its printed move number does not fit. Choose a start if the number is a misprint."
            else:
                status, message = "withheld", "It cannot be played from where it was attached or from any other position in this passage."
        elif numbered:
            here = next((item for item in options if item["parent"] == current), None)
            if here is not None and here["agrees"] is False:
                status, message = "check", "Its printed move number does not match where it starts. Check where this variation starts."
        target = overrides.get(root, current if root not in failures else None)
        for option in options:
            option["current"] = status not in ("withheld", "choose", "omitted") and option["parent"] == target
        entries.append({"id": name, "status": status, "message": message,
                        "label": _clean_label(transcript[printed_from[root]:place(root) + len(nodes[root].quote)]) or nodes[root].quote,
                        "offset": printed_from[root],
                        "starts": [{key: value for key, value in option.items() if key != "parent"} for option in options]})

    # Re-derive everything with the new parents; nothing is carried over.
    given, assigned = [], defaultdict(list)
    for root, parent in overrides.items():
        assigned[parent].append(root)
    promoted = set()
    flags = {}
    for parent, moved_roots in assigned.items():
        others = [key for key in children.get(parent, []) if key not in moved_roots and key not in moved]
        if len(others) == 1 and not nodes[others[0]].isMainline:
            promoted.add(others[0])
        for i, root in enumerate(moved_roots):
            flags[root] = not others and i == 0
    for node in proposal.nodes:
        if node.id in excluded:
            continue
        if node.id in overrides:
            node = node.model_copy(update={"parentId": overrides[node.id], "isMainline": flags[node.id]})
        elif node.id in promoted:
            node = node.model_copy(update={"isMainline": True})
        given.append(node)
    final = build_tree(proposal, given, initial)
    tree = final["tree"]
    placement = {}
    for entry in entries:
        if entry["status"] in ("suggested", "chosen"):
            for key in subtree(branch_of[entry["id"]]):
                placement[key] = entry["status"]
    for key in sorted(excluded):
        node = nodes[key]
        tree["errors"].append({"code": "left_out", "message": "Left out of the reading.", "token": node.move,
                               "quote": node.quote, "nodeId": key, "offset": where[key]})

    def annotate(moves: list[dict]):
        for move in moves:
            if move.get("nodeId") in placement:
                move["placement"] = placement[move["nodeId"]]
            for variation in move["variations"]:
                variation["branch"] = f"m:{variation['branch']}"
                annotate(variation["moves"])
    annotate(tree["moves"])
    tree["branches"] = entries
    tree["numbering"] = shift
    return tree


def review_local(text: str, fen: str, choices: dict[str, str] | None = None) -> dict:
    """Read printed text locally and describe where each variation starts."""
    choices = dict(choices or {})
    starts: dict[int, int | None] = {}
    for name, key in choices.items():
        if not re.fullmatch(r"v\d+", name) or not (key == "none" or re.fullmatch(r"o\d+", key)):
            raise ChoiceError("That variation start is not part of this reading.")
        starts[int(name[1:])] = None if key == "none" else int(key[1:])
    tree = parse_local_excerpt(text, fen, starts, explore=True)
    entries = []

    def collect(moves: list[dict]):
        for move in moves:
            for variation in move["variations"]:
                first = variation["moves"][0] if variation["moves"] else None
                status, message = "ok", ""
                if variation.get("placement") == "suggested":
                    status = "suggested"
                    message = "Its printed move number places it earlier than the bracket does, and it plays only there. Confirm or choose another start."
                elif variation.get("placement") == "chosen":
                    status, message = "chosen", "You chose where this variation starts."
                elif variation.get("startCheck"):
                    status, message = "check", "Its printed move number does not match where it starts. Check where this variation starts."
                entries.append({"id": variation["id"], "status": status, "message": message,
                                "label": first["token"] if first else "", "offset": int(variation["id"][1:]),
                                "starts": variation.get("starts", [])})
                variation["branch"] = variation["id"]
                if variation.get("placement"):
                    for item in variation["moves"]:
                        item["placement"] = variation["placement"]
                collect(variation["moves"])
    collect(tree["moves"])
    for item in tree.pop("omitted", []):
        entries.append({"id": item["id"], "status": "omitted", "message": "Left out of the reading. Choose a start to bring it back.",
                        "label": item["token"], "offset": item["offset"],
                        "starts": [{**option, "current": False} for option in item.get("starts", [])]})
    for name, key in choices.items():
        entry = next((item for item in entries if item["id"] == name), None)
        if entry is None or (key != "none" and entry["status"] != "chosen"):
            raise ChoiceError("That start is not one where this variation plays.")
    entries.sort(key=lambda item: item["offset"])
    tree["branches"] = entries
    return tree


def move_key(text: str, squares_only: bool = False) -> str | None:
    """What two readings of one printed move must share: piece and square."""
    for token in _TOKEN.findall(text):
        normal = _normalize(token)
        if normal in ("O-O", "O-O-O"):
            return None if squares_only else normal
        if squares_only:
            # Piece letters may be lost in print or text; the square survives.
            squares = re.findall(r"[a-h][1-8]", normal) if len(normal) <= 7 else []
            if squares:
                return squares[-1]
            continue
        match = _SAN.fullmatch(normal)
        if match:
            return (match.group(1) or "P") + match.group(2) + (match.group(3) or "")
    return None


def flatten(moves: list[dict]) -> list[dict]:
    found = []
    for move in moves:
        found.append(move)
        for variation in move["variations"]:
            found.extend(flatten(variation["moves"]))
    return found


def cross_check(tree: dict, reference: str) -> None:
    """Mark moves the book's own text does not confirm, in printed order.

    The comparison never removes or changes a move; an unconfirmed move is
    only marked to be checked against the print.
    """
    moves = sorted(flatten(tree["moves"]), key=lambda move: move["offset"])
    best = None
    for squares_only in (False, True):
        ours = [(move, move_key(move.get("quote") or move["token"], squares_only)) for move in moves]
        ours = [(move, key) for move, key in ours if key]
        theirs = [key for key in (move_key(token, squares_only) for token in _TOKEN.findall(reference)) if key]
        if not ours:
            return
        matcher = SequenceMatcher(None, [key for _, key in ours], theirs, autojunk=False)
        matched = {block.a + i for block in matcher.get_matching_blocks() for i in range(block.size)}
        if best is None or len(matched) > len(best[1]):
            best = (ours, matched)
    ours, matched = best
    for i, (move, _) in enumerate(ours):
        move["printCheck"] = "agrees" if i in matched else "check"
    tree["crossCheck"] = {"source": "book", "checked": len(ours), "agrees": len(matched)}


def proposal_of(raw: dict) -> Proposal:
    return read_proposal(raw)
