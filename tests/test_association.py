import chess

from server.association import (game_reaches, infer_font_map, ordered_words,
                                passage_tokens, propose_associations,
                                replay_prefix, single_square_repairs)


def words(text, x=10, y=300, block=0, font=""):
    return [[x+i*28, y, x+i*28+26, y+12, token, block, 0, font]
            for i, token in enumerate(text.split())]


def page(text, fen=chess.STARTING_FEN, **diagram):
    return {"page": 3, "width": 800, "height": 1000, "kind": "book",
            "words": words(text), "boards": [{"id": "board", "rect": [10,10,240,240],
                                                "fen": fen, **diagram}]}


def test_replays_real_prefix_with_prose_and_keeps_source_indices():
    source = page("1.e4 a central advance e5 2.Nf3 Nc6 3.Bb5 a6")
    result = propose_associations(source)[0]["candidates"][0]
    assert result["plies"] == 6
    assert result["moves"][1]["word"] == 4
    assert result["skippedProse"] == 3


def test_illegal_move_is_a_hard_stop_not_discarded():
    tokens = passage_tokens(words("1.e4 e5 2.Qh4 Nc6 3.Nf3"), 800)
    result = replay_prefix(tokens, 0, chess.STARTING_FEN)
    assert result["plies"] == 2
    assert result["stop"] == "illegal_or_ambiguous"


def test_redundant_capture_marker_cannot_match_an_empty_destination():
    tokens = passage_tokens(words("1.e4 e5 2.Nf3 Nc6 3.Bxb5"),800)
    result = replay_prefix(tokens,0,chess.STARTING_FEN)
    assert result["plies"] == 4 and result["stop"] == "capture_mismatch"


def test_missing_capture_marker_and_false_check_are_withheld():
    tokens = passage_tokens(words("1.e4 e5 2.Nf3 Nc6 3.Bb5 a6 4.Bc6"),800)
    assert replay_prefix(tokens,0,chess.STARTING_FEN)["plies"] == 6
    assert replay_prefix(passage_tokens(words("1.e4+"),800),0,chess.STARTING_FEN)["stop"] == "check_mismatch"


def test_wrong_turn_and_numbering_jump_stop():
    tokens = passage_tokens(words("1.e4 e5 7.Nf3 Nc6"), 800)
    assert replay_prefix(tokens, 0, chess.STARTING_FEN)["plies"] == 2
    assert replay_prefix(tokens, 0, chess.STARTING_FEN.replace(" w ", " b "))["plies"] == 0


def test_unknown_turn_tries_black_and_printed_ellipsis_supports_it():
    board = chess.Board()
    board.push_san("e4")
    source = page("14...e5 15.Nf3 Nc6 16.Bb5 a6", board.fen().replace(" b ", " w "))
    best = propose_associations(source)[0]["candidates"][0]
    assert best["plies"] == 5
    assert best["startFen"].split()[1] == "b"


def test_untrusted_pages_never_offer_exact_text():
    source = page("1.e4 e5 2.Nf3 Nc6")
    source["kind"] = "ocr"
    assert not propose_associations(source)[0]["candidates"]


def test_variations_do_not_inflate_prefix_length():
    source = page("1.e4 e5 (1...c5 2.Nf3 Nc6) 2.Nf3 Nc6")
    tokens = passage_tokens(source["words"], source["width"])
    assert replay_prefix(tokens, 0, chess.STARTING_FEN)["plies"] == 2


def test_two_columns_read_down_before_crossing():
    source = []
    for y in range(100, 400, 20):
        source += words("one two three", 10, y, y)
        source += words("four five six", 450, y, y+1)
    ordered = ordered_words(source, 800)
    assert [item["word"][4] for item in ordered[:6]] == ["one", "two", "three"]*2
    assert [item["column"] for item in ordered] == [0]*45+[1]*45


def test_font_baseline_differences_do_not_reorder_words_in_a_line():
    source = []
    for y in range(100,400,20):
        source += [[10,y+2,30,y+12,"first",y,0], [35,y,60,y+12,"second",y,0]]
        source += words("other column text",450,y,y+1)
    assert [item["word"][4] for item in ordered_words(source,800)[:4]] == ["first","second"]*2


def test_words_inside_diagrams_are_excluded():
    source = page("1.e4 e5")
    source["words"] += words("Qh4", 20, 20, 2)
    assert all(token["raw"] != "Qh4" for token in passage_tokens(source["words"],800,source["boards"]))


def test_standard_score_reaching_diagram_is_independent_evidence():
    board = chess.Board()
    for move in ("e4", "e5", "Nf3", "Nc6"):
        board.push_san(move)
    tokens = passage_tokens(words("1.e4 e5 2.Nf3 Nc6 3.Bb5 a6"), 800)
    assert game_reaches(tokens, board.fen())[0]["fen"] == board.fen()


def test_distant_solution_reference_is_evidence_not_page_adjacency():
    source = page("Exercise 12")
    source["boards"][0]["reference"] = "12"
    solution = {"page": 80, "width": 800, "kind": "book",
                "words": words("Solution 12 1.e4 e5 2.Nf3 Nc6 3.Bb5 a6")}
    best = propose_associations(source,[solution])[0]["candidates"][0]
    assert "matching_reference" in best["evidence"]
    assert "adjacent_page" not in best["evidence"]


def test_font_mapping_is_scoped_and_split_figurines_join():
    source = words("1.e4 e5 2. § f3 § c6", font="Pieces")
    tokens = passage_tokens(source,800,font_maps={"Pieces":{"§":"N"}})
    reading = replay_prefix(tokens,0,chess.STARTING_FEN)
    assert reading["plies"] == 4
    assert reading["wordIndices"] == [0,1,3,4,5,6]
    assert replay_prefix(passage_tokens(source,800),0,chess.STARTING_FEN)["plies"] == 2


def test_inferred_mapping_requires_independent_support_and_withholds_ties():
    board = chess.Board()
    board.push_san("d4")
    examples = [{"text":"1.e4 e5 2.§f3 §c6", "fen":chess.STARTING_FEN,"diagramId":"first"},
                {"text":"1...d5 2.§f3 §f6 3.e3", "fen":board.fen(),"diagramId":"second"}]
    assert infer_font_map(examples,"§")["maps"] == [{"§":"N"}]
    assert not infer_font_map(examples[:1],"§")["maps"]
    assert not infer_font_map([examples[0],{**examples[0],"diagramId":"duplicate"}],"§")["maps"]
    assert not infer_font_map(examples,"\ufffd")["maps"]


def test_single_square_repair_is_separate_and_reported_as_unclean():
    board = chess.Board()
    board.remove_piece_at(chess.G1)
    tokens = passage_tokens(words("1.e4 e5 2.Nf3 Nc6 3.Bb5 a6"),800)
    assert replay_prefix(tokens,0,board.fen())["plies"] == 2
    repairs = single_square_repairs(tokens,0,board.fen(),squares=["g1"])
    assert repairs[0]["replacement"] == "N"
    assert repairs[0]["plies"] == 6 and not repairs[0]["clean"]


def test_no_result_is_ever_silently_auto_linked():
    result = propose_associations(page("1.e4 e5 2.Nf3 Nc6 3.Bb5 a6 4.Ba4 Nf6"))[0]
    assert result["decision"] == "suggest"


def test_descriptive_notation_and_bare_move_numbers():
    tokens = passage_tokens(words("1 P-K4 P-K4 2 N-KB3 N-QB3 3 B-N5 P-QR3"),800)
    assert replay_prefix(tokens,0,chess.STARTING_FEN)["plies"] == 6
