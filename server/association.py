"""Experimental, deterministic diagram/passage candidates; no persistence or routes.

Scores rank evidence, not probabilities. Only a legal *prefix* is returned; it
does not establish the author's main line or the rest of a branching passage.
Coordinates match textlayer.read_layer (x0,y0,x1,y1,text,block,line[,font]).
"""
from __future__ import annotations

from collections import defaultdict
from itertools import permutations
import re

import chess

from .notation import _normalize, _TOKEN, parse_line


_MOVE = re.compile(r"(?:[KQRBN]?[a-h]?[1-8]?x?[a-h][1-8](?:=[QRBN])?|O-O(?:-O)?|[PNBRQK](?:/[A-Z]+[1-8])?[-x](?:[A-Z]+[1-8]|[PNBRQK])(?:=[QRBN])?)$")
_NUMBER = re.compile(r"(\d+)(\.(?:\.\.)?|…)$")
_REFERENCE = re.compile(r"\b(?:diagram|exercise|solution|position|puzzle)\s+(\d+(?:[-.]\d+)?)\b", re.I)


def ordered_words(words: list[list], width: float, diagrams: list[dict] = ()) -> list[dict]:
    """Use a central gutter when present, then read each column top to bottom.

    A possible gutter must have very few crossing words and substantial text
    on both sides. Headers and centered prose can still confuse it. This is a
    two-column heuristic, not general document layout analysis.
    """
    kept = []
    for index, word in enumerate(words):
        x0, y0, x1, y1 = word[:4]
        cx, cy = (x0+x1)/2, (y0+y1)/2
        if any(x <= cx <= x+w and y <= cy <= y+h for x,y,w,h in (d["rect"] for d in diagrams)):
            continue
        kept.append({"index": index, "word": word})
    lines = defaultdict(list)
    for item in kept:
        lines[tuple(item["word"][5:7])].append(item)
    rows = sorted(lines.values(), key=lambda row: (min(i["word"][1] for i in row), min(i["word"][0] for i in row)))
    gutter = None
    best = 0
    # Require substantial text on both sides and few words crossing the gap.
    for fraction in (.5, .46, .54):
        middle = width*fraction
        left = sum(item["word"][2] < middle-width*.015 for item in kept)
        right = sum(item["word"][0] > middle+width*.015 for item in kept)
        cross = sum(item["word"][0] < middle+width*.01 and item["word"][2] > middle-width*.01 for item in kept)
        strength = min(left, right)-cross*12
        if min(left, right) >= 25 and cross <= max(2, len(kept)*.015) and strength > best:
            gutter, best = middle, strength
    result = []
    for row_index, row in enumerate(rows):
        for item in sorted(row, key=lambda item: item["word"][0]):
            item["column"] = int(gutter is not None and (item["word"][0]+item["word"][2])/2 > gutter)
            item["row"] = row_index
            result.append(item)
    if gutter is not None:
        result.sort(key=lambda item: (item["column"], item["row"], item["word"][0]))
    return result


def passage_tokens(words: list[list], width: float, diagrams: list[dict] = (), font_maps: dict | None = None) -> list[dict]:
    """Keep source word indices through normalization; never discard illegal moves."""
    result = []
    for item in ordered_words(words, width, diagrams):
        word = item["word"]
        text = word[4]
        mapping = (font_maps or {}).get(word[7] if len(word)>7 else "", {})
        text = text.translate(str.maketrans(mapping))
        # Known ChessBase code points are already mapped by read_layer; accept
        # them here as well for callers providing their own positioned words.
        text = text.translate(str.maketrans(dict(zip("\ue024\ue025\ue026\ue027\ue028", "KQRBN"))))
        for match in _TOKEN.finditer(text):
            raw = match.group()
            normalized = _normalize(raw.rstrip(".;:").replace("†", "+").replace("‡", "#"))
            number = _NUMBER.fullmatch(raw)
            kind = "number" if number else "move" if _MOVE.fullmatch(normalized) else "boundary" if raw in ("(", ")", "1-0", "0-1", "1/2-1/2", "½-½") else "prose"
            if kind == "prose" and re.search(r"[¡-ÿ\ufffd\ue000-\uf8ff]", raw) and re.search(r"[1-8]", raw):
                kind = "damaged"
            result.append({"raw": raw, "normalized": normalized, "kind": kind,
                           "number": int(number[1]) if number else None,
                           "side": "b" if number and number[2] in ("...", "…") else "w",
                           "word": item["index"], "wordIndices": [item["index"]],
                           "rect": word[:4], "column": item["column"]})
    # A separated figurine followed by a destination is common in font spans.
    joined = []
    for token in result:
        if joined and joined[-1]["raw"] in "KQRBN" and len(joined[-1]["raw"]) == 1 and token["kind"] == "move":
            previous = joined.pop()
            token = {**token, "raw": previous["raw"]+token["raw"], "normalized": previous["raw"]+token["normalized"],
                     "word": previous["word"], "wordIndices": previous["wordIndices"]+token["wordIndices"]}
        elif joined and re.fullmatch(r"[¡-ÿ\ufffd\ue000-\uf8ff]", joined[-1]["raw"]) and token["kind"] == "move":
            previous = joined.pop()
            token = {**token, "kind": "damaged", "raw": previous["raw"]+token["raw"], "word": previous["word"],
                     "wordIndices": previous["wordIndices"]+token["wordIndices"]}
        joined.append(token)
    for index, token in enumerate(joined[:-1]):
        if token["raw"].isdigit() and joined[index+1]["kind"] == "move":
            token.update(kind="number", number=int(token["raw"]), side="w")
        if token["kind"] == "number" and joined[index+1]["raw"] in ("...", "…"):
            token["side"] = "b"
    bounded = []
    previous = None
    columns = max((token["column"] for token in joined), default=0)
    for token in joined:
        if previous and previous["column"] == token["column"]:
            for diagram in diagrams:
                x,y,w,h = diagram["rect"]
                column = int(columns > 0 and x+w/2 > width/2)
                if column == token["column"] and previous["rect"][1] < y and token["rect"][1] >= y+h:
                    bounded.append({**token, "kind": "boundary", "raw": "[diagram]"})
                    break
        bounded.append(token)
        previous = token
    return bounded


def replay_prefix(tokens: list[dict], start: int, fen: str, *, max_plies: int = 24) -> dict:
    """Replay without crossing illegal tokens, variations, or numbering jumps.

    Ordinary prose may intervene (up to forty tokens). Its semantics are not
    understood. Every returned move is resolved by the existing notation parser.
    Move count means half-moves, never full move pairs or summed branches.
    """
    board = chess.Board(fen)
    moves = []
    skipped = 0
    gap = 0
    stop = "end"
    used = []
    number_offset = None
    for token in tokens[start:start+400]:
        kind = token["kind"]
        if kind == "damaged":
            stop = "damaged_notation"
            break
        if kind == "boundary":
            stop = "branch_or_result"
            break
        if kind == "number":
            if not moves:
                number_offset = token["number"]-board.fullmove_number
            if token["number"] != board.fullmove_number+(number_offset or 0) or token["side"] != ("w" if board.turn else "b"):
                stop = "numbering_jump"
                break
        elif kind == "move":
            parsed = parse_line(token["normalized"], board.fen())
            if parsed["errors"] or len(parsed["moves"]) != 1:
                stop = "illegal_or_ambiguous"
                break
            move = parsed["moves"][0]
            resolved = chess.Move.from_uci(move["uci"])
            # python-chess SAN parsing permits a redundant/missing 'x'. In
            # association that can match a later capture before its victim has
            # arrived. The printed capture and explicit check must be faithful.
            if ("x" in token["normalized"]) != board.is_capture(resolved):
                stop = "capture_mismatch"
                break
            if re.search(r"[+#†‡][!?]*$",token["raw"]) and not board.gives_check(resolved):
                stop = "check_mismatch"
                break
            moves.append({**move, "word": token["word"], "wordIndices": token["wordIndices"], "printed": token["raw"]})
            used.extend(token["wordIndices"])
            board.push(resolved)
            gap = 0
            if len(moves) >= max_plies:
                stop = "limit"
                break
        else:
            skipped += 1
            gap += 1
            if gap > 40:
                stop = "prose_gap"
                break
    return {"moves": moves, "plies": len(moves), "skippedProse": skipped,
            "stop": stop, "wordIndices": sorted(set(used)), "endFen": board.fen()}


def _turns(diagram: dict) -> list[str]:
    if diagram.get("turnSource") in ("check", "user", "printed"):
        return [diagram["fen"].split()[1]]
    return ["w", "b"]


def _reference(diagram, words):
    if diagram.get("reference"):
        return str(diagram["reference"])
    x,y,w,h = diagram["rect"]
    padding = max(120, h*.5)
    nearby = " ".join(word[4] for word in words if x-w*.3 <= (word[0]+word[2])/2 <= x+w*1.3
                      and (y-padding <= (word[1]+word[3])/2 <= y or y+h <= (word[1]+word[3])/2 <= y+h+padding))
    found = _REFERENCE.search(nearby)
    if found:
        return found[1]
    if re.search(r"(?:white|black)\s+to\s+(?:move|play)", nearby, re.I):
        numbers = re.findall(r"(?:^|\s)(\d{1,4})\.(?:\s|$)", nearby)
        if len(set(numbers)) == 1:
            return numbers[0]
    return None


def game_reaches(tokens: list[dict], target_fen: str) -> list[dict]:
    """Find a score from the standard initial position reaching this placement.

    This evidence is independent of the diagram's assumed turn/history. A
    score obstructed by a sideline is withheld rather than reconstructed.
    """
    target = chess.Board(target_fen).board_fen()
    found = []
    for index, token in enumerate(tokens):
        if token["kind"] != "number" or token["number"] != 1 or token["side"] != "w":
            continue
        parsed = replay_prefix(tokens, index, chess.STARTING_FEN, max_plies=160)
        for move in parsed["moves"]:
            if chess.Board(move["fen"]).board_fen() == target:
                found.append({"word": move["word"], "fen": move["fen"]})
    return found


def propose_associations(page: dict, neighbours: list[dict] = (), *, font_maps: dict | None = None,
                         min_plies: int = 2, limit: int = 5) -> list[dict]:
    """Return ranked alternatives per diagram, on trustworthy pages only.

    Neighbours may include distant, explicitly selected solution pages. They
    are not assumed adjacent: page distance and matching references are scored.
    No untrusted text is promoted into exact book text. Single-square repair
    is a separate diagnostic function and can never become a clean candidate.
    """
    diagrams = page.get("boards", [])
    sources = [p for p in [page, *neighbours] if p.get("kind", p.get("textLayer")) == "book"]
    prepared = [(source, passage_tokens(source["words"], source["width"], source.get("boards", []), font_maps)) for source in sources]
    results = []
    for diagram in diagrams:
        candidates = []
        reference = _reference(diagram, page.get("words", []))
        for source, tokens in prepared:
            reaches = game_reaches(tokens, diagram["fen"])
            for index, token in enumerate(tokens):
                if token["kind"] not in ("move", "number"):
                    continue
                if token["kind"] == "move" and index and tokens[index-1]["kind"] == "number":
                    continue
                context = " ".join(t["raw"] for t in tokens[max(0,index-16):index])
                references = [match[1] for match in _REFERENCE.finditer(context)]
                references += re.findall(r"\b(\d{1,4})\.\s+[A-Z][a-z]{2,}", context)
                ref_match = bool(reference and reference in references)
                marker = re.search(r"\b(white|black)\s+to\s+(?:move|play)\b", context, re.I)
                for turn in _turns(diagram):
                    if token["kind"] == "number" and token["side"] != turn:
                        continue
                    if marker and turn != ("w" if marker[1].lower() == "white" else "b"):
                        continue
                    initial = chess.Board(diagram["fen"])
                    initial.turn = turn == "w"
                    if not initial.is_valid():
                        continue
                    parsed = replay_prefix(tokens, index, initial.fen())
                    if parsed["plies"] < min_plies:
                        continue
                    x,y,w,h = diagram["rect"]
                    sx,sy,ex,ey = token["rect"]
                    same_page = source["page"] == page["page"]
                    same_column = x-w*.4 <= (sx+ex)/2 <= x+w*1.4
                    below = same_page and same_column and sy >= y+h-8
                    distance = max(0, sy-y-h) if below else 0
                    preceding = same_page and same_column and ey <= y
                    evidence = [f"legal_prefix:{parsed['plies']}", f"turn:{turn}"]
                    layout = max(0, 18-distance/60) if below else 4 if preceding else 0
                    if below: evidence.append("following_in_column")
                    earlier = any(t["kind"] in ("move", "number", "damaged") and t["column"] == token["column"]
                                  and t["rect"][1] >= y+h-8 for t in tokens[:index])
                    immediate = below and not earlier
                    if immediate:
                        evidence.append("first_move_run_after_diagram")
                        layout = max(20,30-distance/100)
                    if preceding: evidence.append("preceding_in_column")
                    page_gap = abs(source["page"]-page["page"])
                    if not same_page and page_gap == 1:
                        layout = 8
                        evidence.append("adjacent_page")
                    if ref_match: evidence.append("matching_reference")
                    reached = any(r["word"] < token["word"] for r in reaches)
                    if reached: evidence.append("score_reaches_diagram")
                    if diagram.get("needsReview"): evidence.append("recognition_needs_review")
                    score = min(100, min(48, parsed["plies"]*8)+layout+20*ref_match+18*reached-min(12, parsed["skippedProse"]/8))
                    candidates.append({**parsed, "sourcePage": source["page"], "startWord": token["word"],
                                       "startToken": index, "startFen": initial.fen(), "score": round(score,2),
                                       "evidence": evidence, "clean": True})
        # Alternatives beginning inside the same replayed prefix are not
        # independent evidence or competing links. Keep the strongest prefix.
        candidates.sort(key=lambda c: (-c["score"], -c["plies"], c["sourcePage"], c["startWord"]))
        unique = []
        for candidate in candidates:
            if any(candidate["sourcePage"] == old["sourcePage"] and
                   set(candidate["wordIndices"]) & set(old["wordIndices"]) and
                   candidate["moves"][0]["uci"] == old["moves"][0]["uci"] for old in unique):
                continue
            unique.append(candidate)
        best = unique[0] if unique else None
        margin = round(best["score"]-unique[1]["score"],2) if len(unique)>1 else best["score"] if best else 0
        suggest = bool(best and best["score"] >= 70 and best["plies"] >= 6 and margin >= 12
                       and ("first_move_run_after_diagram" in best["evidence"] or "matching_reference" in best["evidence"])
                       and not diagram.get("needsReview") and not diagram.get("unread"))
        results.append({"diagramId": diagram.get("id"), "candidates": unique[:limit],
                        "margin": margin, "decision": "suggest" if suggest else "nothing",
                        "reference": reference})
    return results


def single_square_repairs(tokens: list[dict], start: int, fen: str, *, squares: list[str] | None = None,
                          min_plies: int = 6, limit: int = 5) -> list[dict]:
    """Diagnostic only: test one replacement/removal, never silently edit a board.

    Supplying recognition's uncertain squares bounds the search. With None,
    every square is tried, including missing pieces. Multiple comparisons make
    this much weaker evidence than a clean replay; expose every tested count.
    """
    original = chess.Board(fen)
    if replay_prefix(tokens,start,fen)["plies"] >= min_plies:
        return []
    found = []
    tested = 0
    for name in squares if squares is not None else chess.SQUARE_NAMES:
        square = chess.parse_square(name)
        for symbol in ".PNBRQKpnbrqk":
            piece = None if symbol == "." else chess.Piece.from_symbol(symbol)
            if original.piece_at(square) == piece:
                continue
            board = original.copy(stack=False)
            board.set_piece_at(square, piece)
            if not board.is_valid():
                continue
            tested += 1
            parsed = replay_prefix(tokens, start, board.fen())
            if parsed["plies"] >= min_plies:
                found.append({**parsed, "square": name, "replacement": symbol,
                              "repairedFen": board.fen(), "clean": False})
    found.sort(key=lambda item: -item["plies"])
    return [{**item, "testedPositions": tested, "matchingPositions": len(found),
             "truncated": len(found)>limit} for item in found[:limit]]


def infer_font_map(examples: list[dict], symbols: str, *, min_support: int = 2, min_plies: int = 4) -> dict:
    """Infer a bijective figurine map from independently grounded calibration.

    Each example supplies text, fen and diagramId. Report all tied best maps;
    callers must withhold ambiguous mappings and evaluate on held-out diagrams.
    Replacement characters cannot be decoded. Maps apply to a font, not a book
    globally: normal Latin-1 prose must never be translated indiscriminately.
    """
    if not 1 <= len(symbols) <= 5 or len(set(symbols)) != len(symbols) or "\ufffd" in symbols:
        return {"maps": [], "support": 0}
    scores = []
    for pieces in permutations("KQRBN", len(symbols)):
        mapping = dict(zip(symbols, pieces))
        support = set()
        positions = set()
        plies = 0
        for example in examples:
            text = example["text"].translate(str.maketrans(mapping))
            reading = parse_line(text, example["fen"])
            count = len(reading["moves"])
            if count >= min_plies:
                support.add(example["diagramId"])
                positions.add(" ".join(example["fen"].split()[:2]))
                plies += count
        scores.append((min(len(support),len(positions)), plies, mapping))
    best = max((support, plies) for support, plies, _ in scores)
    return {"maps": [mapping for support, plies, mapping in scores if (support,plies) == best] if best[0] >= min_support else [],
            "support": best[0], "plies": best[1], "testedMaps": len(scores)}
