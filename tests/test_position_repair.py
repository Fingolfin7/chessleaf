"""Suggested corrections when a passage does not fit its diagram."""
import chess

from server.position_repair import fen_of, local_passage, model_passage, rows_of, suggest_repairs

KP = "4k3/8/8/8/8/8/4P3/4K3 w - - 0 1"
CHECKS = "1 Qh5+ Kd8 2 Qh8+ Kc7"


def diagram(fen, uncertain=(), orientation="white"):
    return {"rows": rows_of(fen, orientation), "orientation": orientation, "uncertain": list(uncertain)}


def test_rows_and_fen_round_trip_in_both_orientations():
    for orientation in ("white", "black"):
        assert fen_of(rows_of(KP, orientation), orientation, "w") == KP


def test_a_piece_read_as_the_wrong_colour_is_found():
    # The white queen on d1 was read as Black's.
    misread = "4k3/8/8/8/8/8/8/3qK3 w - - 0 1"
    repair = suggest_repairs(misread, diagram(misread), local_passage(CHECKS))
    assert repair["status"] == "suggest" and repair["verified"] == 0
    option, = repair["options"]
    assert option["kind"] == "colour" and option["square"] == "d1" and option["moves"] == 4
    assert option["message"] == "This passage plays if the queen on d1 is White’s, not Black’s."
    assert fen_of(option["rows"], option["orientation"], option["turn"]) == "4k3/8/8/8/8/8/8/3QK3 w - - 0 1"


def test_an_uncertain_square_is_tried_first():
    # A knight on f3 read as a bishop, with that square flagged as hard to read.
    misread = "4k3/8/8/8/8/5B2/8/4K3 w - - 0 1"
    passage = local_passage("1 Ng5 Kd7 2 Nf7 Ke6")
    option, = suggest_repairs(misread, diagram(misread, ["f3"]), passage)["options"]
    assert option["kind"] == "square" and option["square"] == "f3"
    assert option["message"] == "This passage plays if the piece on f3 is a white knight, not a white bishop."


def test_side_to_move_and_orientation_are_tried():
    turn = suggest_repairs(KP, diagram(KP), local_passage("1...Kd7 2 e4 Kd6 3 Kd2"))
    assert turn["options"][0]["kind"] == "turn" and turn["options"][0]["turn"] == "b"
    assert turn["options"][0]["message"] == "This passage plays if Black moves first."
    # The book prints Black at the bottom; recognition assumed White.
    printed = rows_of(KP, "black")
    seen = fen_of(printed, "white", "w")
    flipped = suggest_repairs(seen, {"rows": printed, "orientation": "white", "uncertain": []},
                              local_passage("1 e4 Kd7 2 Kd2 Kd6 3 Kd3"))
    option, = flipped["options"]
    assert option["kind"] == "orientation" and option["rows"] == printed and option["orientation"] == "black"


def test_a_wrong_passage_gets_no_suggestion():
    # Two missing queens would be needed; one change cannot explain it.
    assert suggest_repairs(KP, diagram(KP), local_passage("1 Qh5 Qh4 2 Qxf7 Qxf2")) is None
    # A passage that already plays needs nothing.
    assert suggest_repairs(KP, diagram(KP), local_passage("1 e4 Kd7")) is None


def test_one_lucky_move_is_not_a_clear_improvement():
    # A queen somewhere lets two of the eight moves play, no more.
    text = "1 Qh5 Kd7 2 Qa4 Qa5 3 Qb3 Qb6 4 Qc2 Qc7"
    assert suggest_repairs(KP, diagram(KP), local_passage(text)) is None


def test_equally_good_changes_are_reported_as_a_tie():
    bare = "4k3/8/8/8/8/8/8/4K3 w - - 0 1"
    repair = suggest_repairs(bare, diagram(bare, ["d1", "f3"]), local_passage(CHECKS))
    assert repair["status"] == "tie"
    assert sorted(option["square"] for option in repair["options"]) == ["d1", "f3"]


def test_illegal_corrections_are_never_offered():
    # A queen on e2 would give check with White to move; it is not suggested.
    bare = "4k3/8/8/8/8/8/8/4K3 w - - 0 1"
    repair = suggest_repairs(bare, diagram(bare, ["e2"]), local_passage(CHECKS))
    for option in (repair or {"options": []})["options"]:
        board = chess.Board(fen_of(option["rows"], option["orientation"], option["turn"]))
        assert board.status() == chess.STATUS_VALID
        assert option["square"] != "e2"


def test_model_readings_are_repaired_from_their_own_moves():
    misread = "4k3/8/8/8/8/8/8/3qK3 w - - 0 1"
    nodes = [{"id": str(i), "parentId": str(i - 1) if i else None, "move": move, "quote": move, "isMainline": True}
             for i, move in enumerate(["Qh5+", "Kd8", "Qh8+", "Kc7"])]
    raw = {"transcript": CHECKS, "nodes": nodes, "unresolved": []}
    option, = suggest_repairs(misread, diagram(misread), model_passage(raw))["options"]
    assert option["kind"] == "colour" and option["moves"] == 4
