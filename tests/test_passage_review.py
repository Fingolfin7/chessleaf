"""Branch starts, printed move numbers and the book-text cross-check."""
import chess
import pytest

from server.notation import parse_line
from server.passage_review import ChoiceError, cross_check, numbered_at, review_local, review_model

FEN = "4k3/8/8/8/8/8/4P3/4K3 w - - 0 1"
NUMBERED = "1 e4 Kd7 2 Kd2 Kd6 (1...Ke7 2 Ke2) 3 Kd3"
PLAIN = "1 e4 Kd7 2 Kd2 Kd6 (Ke7 Ke2) 3 Kd3"


def node(key, parent, move, main=True, quote=None):
    return {"id": key, "parentId": parent, "move": move, "quote": quote or move, "isMainline": main}


MAIN = [node("a", None, "e4"), node("b", "a", "Kd7"), node("c", "b", "Kd2"), node("d", "c", "Kd6"), node("e", "d", "Kd3")]


def proposal(transcript, branch):
    return {"transcript": transcript, "nodes": MAIN + branch, "unresolved": []}


def sideline(parent):
    return [node("v1", parent, "Ke7", False), node("v2", "v1", "Ke2")]


def sans(moves):
    return [move["san"] for move in moves]


def variations(tree):
    return [(move["san"], variation) for move in tree["moves"] for variation in move["variations"]]


def test_printed_numbers_are_read_from_the_quote_or_just_before_it():
    assert numbered_at("1...Kd7", "1...Kd7", 0)[0] == (1, True)
    text = "On 1 Kg1? Kd7 then 14. Qd1 and 2...h3"
    assert numbered_at(text, "Kg1", text.index("Kg1"))[0] == (1, False)
    assert numbered_at(text, "Kd7", text.index("Kd7"))[0] is None
    assert numbered_at(text, "Qd1", text.index("Qd1"))[0] == (14, False)
    assert numbered_at(text, "h3", text.index("h3"))[0] == (2, True)
    # A digit that ends a square is not a move number.
    assert numbered_at("Rf4 Kg5", "Kg5", 4)[0] is None
    assert numbered_at("0-0 Kd7", "0-0", 0)[0] is None


def test_withheld_branch_with_one_numbered_fit_is_suggested_not_verified():
    # The model attached Black's alternative to the diagram, where White moves.
    tree = review_model(proposal(NUMBERED, sideline(None)), FEN)
    (after, variation), = variations(tree)
    assert after == "Kd7" and sans(variation["moves"]) == ["Ke7", "Ke2"]
    assert all(move["placement"] == "suggested" for move in variation["moves"])
    branch, = tree["branches"]
    assert branch["status"] == "suggested" and branch["label"] == "1...Ke7"
    assert [(s["key"], s["agrees"], s["current"]) for s in branch["starts"]] == [("m:a", True, True), ("m:c", False, False)]
    # The main line is untouched.
    assert sans(tree["moves"]) == ["e4", "Kd7", "Kd2", "Kd6", "Kd3"]
    assert "placement" not in tree["moves"][1]


def test_withheld_branch_that_fits_several_places_offers_the_choice():
    tree = review_model(proposal(PLAIN, sideline(None)), FEN)
    assert variations(tree) == []
    branch, = tree["branches"]
    assert branch["status"] == "choose"
    assert [s["key"] for s in branch["starts"]] == ["m:a", "m:c"]
    assert not any(s["current"] for s in branch["starts"])
    assert {e["code"] for e in tree["errors"]} == {"illegal_move", "unresolved_parent"}


def test_withheld_branch_that_fits_nowhere_stays_withheld():
    tree = review_model(proposal(PLAIN.replace("Ke2", "Kh5"), [node("v1", None, "Ke7", False), node("v2", "v1", "Kh5")]), FEN)
    branch, = tree["branches"]
    assert branch["status"] == "withheld" and branch["starts"] == []
    assert "cannot be played" in branch["message"]
    assert variations(tree) == []


def test_a_number_that_fits_nowhere_does_not_pick_a_start():
    # "3...Ke7" fits neither position where the moves play.
    tree = review_model(proposal(NUMBERED.replace("1...Ke7", "3...Ke7"), sideline(None)), FEN)
    branch, = tree["branches"]
    assert branch["status"] == "withheld" and len(branch["starts"]) == 2
    assert not any(s["agrees"] for s in branch["starts"])


def test_validated_branch_against_its_printed_number_is_flagged():
    # Legal where the model put it (after 2 Kd2), but printed as Black's first move.
    tree = review_model(proposal(NUMBERED, sideline("c")), FEN)
    branch, = tree["branches"]
    assert branch["status"] == "check" and "Check where this variation starts" in branch["message"]
    assert variations(tree)[0][0] == "Kd6"
    current = next(s for s in branch["starts"] if s["current"])
    assert current["key"] == "m:c" and current["agrees"] is False


def test_reader_moves_a_branch_start_and_the_tree_is_rederived():
    tree = review_model(proposal(PLAIN, sideline(None)), FEN, {"m:v1": "m:c"})
    (after, variation), = variations(tree)
    assert after == "Kd6" and [m["placement"] for m in variation["moves"]] == ["chosen", "chosen"]
    board = chess.Board(FEN)
    for san in ["e4", "Kd7", "Kd2", "Ke7", "Ke2"]:
        board.push_san(san)
    assert variation["moves"][-1]["fen"] == board.fen()
    assert tree["branches"][0]["status"] == "chosen"
    left_out = review_model(proposal(NUMBERED, sideline("c")), FEN, {"m:v1": "none"})
    assert variations(left_out) == [] and left_out["branches"][0]["status"] == "omitted"
    assert {e["code"] for e in left_out["errors"]} == {"left_out"}


@pytest.mark.parametrize("choices", [{"m:v1": "m:e"}, {"m:v1": "m:missing"}, {"m:zz": "root"}, {"m:v1": "root"}])
def test_choices_can_only_name_offered_starts(choices):
    # Kd3 is a leaf (a sideline needs a continuation to vary from), the root is
    # White's move, and unknown keys are refused; no choice can add a move.
    with pytest.raises(ChoiceError):
        review_model(proposal(PLAIN, sideline(None)), FEN, choices)


def test_branch_is_not_placed_where_its_first_move_is_already_played():
    # "Kd7 Kd2" as a variation would only repeat the main line after 1 e4.
    tree = review_model(proposal("1 e4 Kd7 2 Kd2 Kd6 (Kd7 Kd2) 3 Kd3",
                                 [node("v1", None, "Kd7", False, "Kd7"), node("v2", "v1", "Kd2")]), FEN)
    assert all(s["key"] != "m:a" for s in tree["branches"][0]["starts"])


def test_local_variation_moves_to_the_position_its_number_names():
    # PGN would make this replace 2 Kd2, where Ke7 Ke2 cannot be played.
    text = "1 e4 Kd7 2 Kd2 (1...Ke7 2 Kf2) Kd6"
    assert parse_line(text, FEN)["moves"][3]["san"] == "Kd6"
    tree = review_local(text, FEN)
    variation = tree["moves"][1]["variations"][0]
    assert sans(variation["moves"]) == ["Ke7", "Kf2"] and variation["placement"] == "suggested"
    assert not tree["errors"]
    branch, = tree["branches"]
    assert branch["status"] == "suggested" and branch["id"] == f"v{text.index('(')}"
    # Without a number, the PGN reading stands and its error is shown.
    plain = review_local("1 e4 Kd7 2 Kd2 (Ke7 Kf2) Kd6", FEN)
    assert plain["errors"] and plain["branches"][0]["status"] == "ok"


def test_local_variation_number_mismatch_is_flagged_and_can_be_moved():
    tree = review_local(NUMBERED, FEN)
    branch, = tree["branches"]
    assert branch["status"] == "check"
    first = next(s for s in branch["starts"] if s["agrees"])
    moved = review_local(NUMBERED, FEN, {branch["id"]: first["key"]})
    assert moved["moves"][1]["variations"][0]["placement"] == "chosen"
    assert moved["branches"][0]["status"] == "chosen"
    left_out = review_local(NUMBERED, FEN, {branch["id"]: "none"})
    assert not any(move["variations"] for move in left_out["moves"])
    assert left_out["branches"][0]["status"] == "omitted" and left_out["branches"][0]["label"] == "Ke7"
    with pytest.raises(ChoiceError):
        review_local(NUMBERED, FEN, {branch["id"]: "o9999"})
    with pytest.raises(ChoiceError):
        review_local(NUMBERED, FEN, {"v1": first["key"]})


def test_local_offsets_point_into_the_text_when_prose_is_skipped():
    text = "After 1 e4 Kd7 the king goes 2 Kd2 Kd6 (but 1...Ke7 2 Ke2 is met the same way) 3 Kd3"
    tree = review_local(text, FEN)
    for move in tree["moves"]:
        assert text[move["offset"]:].startswith(move["token"])
    variation = tree["moves"][3]["variations"][0]
    assert text[int(variation["id"][1:])] == "("
    assert text[variation["moves"][0]["offset"]:].startswith("Ke7")
    assert tree["branches"][0]["status"] == "check"


def test_book_text_confirms_moves_without_changing_them():
    tree = review_model(proposal(NUMBERED, sideline("a")), FEN)
    before = sans(tree["moves"])
    cross_check(tree, "1 e4 Kd7 2 Kd2 Ke6 (1...Ke7 2 Ke2) 3 Kd3")
    assert sans(tree["moves"]) == before
    marks = {move["san"]: move["printCheck"] for move in tree["moves"]}
    assert marks == {"e4": "agrees", "Kd7": "agrees", "Kd2": "agrees", "Kd6": "check", "Kd3": "agrees"}
    assert tree["moves"][1]["variations"][0]["moves"][0]["printCheck"] == "agrees"
    assert tree["crossCheck"] == {"source": "book", "checked": 7, "agrees": 6}


def test_book_text_with_unreadable_piece_letters_is_compared_by_square():
    tree = review_model(proposal(NUMBERED, sideline("a")), FEN)
    # Some fonts lose the piece letters in the text layer.
    cross_check(tree, "1 e4 #d7 2 #d2 #d6 (1...#e7 2 #e2) 3 #d3")
    assert tree["crossCheck"]["agrees"] == 7
